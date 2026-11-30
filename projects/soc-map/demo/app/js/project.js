/* ═══════════════════════════════════════════════════════════════
 *  SOC-MAP v13 — 관리자: 공사 프로젝트 · 도면 정합 · 현장 인원 실시간 모니터링
 *
 *  프로젝트 = GPS 원점이 정해진 공사 현장. 서버에 등록하면 참여 코드(QR)로 휴대폰이 합류한다.
 *  관리자 키는 이 브라우저(localStorage)에만 보관하고 서버에는 해시만 있다.
 *  v14: 휴대폰 앱 2종 — 근로자 앱(/worker, 참여 코드 QR) · 관리감독자 앱(/supervisor, 관리자 키 QR)
 *       대피 장소·목적지(places), 근로자 앱 정책(policy), 정식 인증서 주소(터널) QR
 * ═══════════════════════════════════════════════════════════════ */
'use strict';

/** v14.7 안드로이드 앱(APK) 받는 고정 주소 — 개인 홈페이지(GitHub Pages). 홈페이지 sync-demo.ps1 이 app/download.html·APK 를 복사 */
const APP_HOME_URL = 'https://kimhoring.github.io/projects/soc-map/app/';
const APP_GO_URL = 'https://kimhoring.github.io/projects/soc-map/go/';   // v14.10 고정 초대 주소: 켜져 있는 서버로 넘겨 준다 (app/go.html)

const PRJ = {
  ws: null, connected: false, info: null,
  clients: new Map(), events: [], survey: [],
  sync: false, publishTimer: null, lastPlanSrc: undefined, siteVersion: 0, joinCode: null, gpsJoin: true,
  sims: [], audio: null, focusId: null, places: [], policy: {}, joinApp: 'worker',
};

/** v14.14 휴대폰 반영(동기화) 기억 — 현장마다 { v: 이 PC 가 마지막으로 보낸·받은 배치 버전, off: 사용자가 직접 끔 } */
const SyncMemo = {
  all() { try { return JSON.parse(localStorage.getItem('socmap.v14.sync') || '{}'); } catch (e) { return {}; } },
  get(pid) { return (pid && this.all()[pid]) || {}; },
  set(pid, patch) { if (!pid) return; try { const a = this.all(); a[pid] = { ...(a[pid] || {}), ...patch }; localStorage.setItem('socmap.v14.sync', JSON.stringify(a)); } catch (e) { /* noop */ } },
};
const KeyStore = {
  all() { try { return JSON.parse(localStorage.getItem('socmap.v13.keys') || '{}'); } catch (e) { return {}; } },
  get(pid) { return this.all()[pid] || null; },
  set(pid, key) { try { const a = this.all(); a[pid] = key; localStorage.setItem('socmap.v13.keys', JSON.stringify(a)); } catch (e) { /* noop */ } },
};
const managerKey = () => (S.project.id ? KeyStore.get(S.project.id) : null);
const wsUrl = (path) => BACKEND_URL.replace(/^http/, 'ws') + path;
const ago = (ts) => { const s = Math.max(0, Math.round(Date.now() / 1000 - ts)); return s < 60 ? `${s}초 전` : s < 3600 ? `${Math.floor(s / 60)}분 전` : `${Math.floor(s / 3600)}시간 전`; };

async function api(path, { method = 'GET', body, manager = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (manager && managerKey()) headers['X-Manager-Key'] = managerKey();
  const res = await fetch(BACKEND_URL + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.blob();
  if (!res.ok) throw new Error((data && data.detail) || `HTTP ${res.status}`);
  return data;
}

// ═══════════════════════════════════════════════
//  프로젝트 생성 · 위치 지정 · 열기
// ═══════════════════════════════════════════════

let _prjModalMode = 'new';
function openProjectModal(mode) {
  _prjModalMode = mode;
  const isNew = mode === 'new';
  $('prjModalTitle').textContent = isNew ? '🏗️ 새 공사 프로젝트' : '📍 현장 위치 지정';
  $('prjNameRow').hidden = !isNew;
  $('prjKeepRow').hidden = !isNew;
  $('prjNameInput').value = isNew ? '' : S.project.name;
  $('prjKeep').checked = isNew && (S.markers.length > 0 || S.contours.length > 0 || !!S.bgImage);
  const o = S.project.origin;
  $('prjLocInput').value = o ? `${o.lat.toFixed(7)}, ${o.lon.toFixed(7)}` : '';
  $('prjAddrResults').innerHTML = '';
  $('prjMsg').textContent = S.project.id && !isNew ? '서버에 등록된 프로젝트의 위치는 바꿀 수 없습니다. 새 프로젝트를 만드세요.' : '';
  $('prjCreateBtn').textContent = isNew ? (S.backendOnline ? '서버에 프로젝트 만들기' : '로컬 프로젝트 만들기') : '위치 저장';
  $('prjCreateBtn').disabled = !!(S.project.id && !isNew);
  openModal('projectModal');
}

$('prjNewBtn').addEventListener('click', () => openProjectModal('new'));
$('emptyNewPrjBtn').addEventListener('click', () => openProjectModal('new'));
$('prjLocBtn').addEventListener('click', () => openProjectModal('locate'));
$('prjAddrBtn').addEventListener('click', async () => {
  const q = $('prjAddrInput').value.trim();
  if (!q) return;
  $('prjAddrResults').innerHTML = '<div class="hint">검색 중…</div>';
  try {
    let list = [];
    if (VWORLD.key) { try { list = await vworldSearch(q); } catch (e) { /* 아래 OSM 검색으로 */ } }   // 한국 주소는 브이월드가 정확
    if (!list.length) list = await geocodeAddress(q);
    $('prjAddrResults').innerHTML = list.length ? list.map((r, i) => `<button class="addr-item" data-i="${i}">${esc(r.name)}${r.kind ? ` <span class="label-sm">${esc(r.kind)}</span>` : ''}</button>`).join('') : '<div class="hint">결과가 없습니다. 도로명 주소나 지명을 바꿔 보세요.</div>';
    $('prjAddrResults').onclick = (e) => {
      const b = e.target.closest('[data-i]'); if (!b) return;
      const r = list[+b.dataset.i];
      $('prjLocInput').value = `${r.lat.toFixed(7)}, ${r.lon.toFixed(7)}`;
      $('prjAddrResults').innerHTML = `<div class="hint">✅ ${esc(r.name)}</div>`;
    };
  } catch (e) { $('prjAddrResults').innerHTML = `<div class="hint warn">${esc(e.message)} (인터넷 연결 필요)</div>`; }
});
$('prjHereBtn').addEventListener('click', () => {
  if (!navigator.geolocation) { $('prjMsg').textContent = '이 기기는 위치 기능을 지원하지 않습니다.'; return; }
  $('prjMsg').textContent = '현재 위치 확인 중…';
  navigator.geolocation.getCurrentPosition(p => {
    $('prjLocInput').value = `${p.coords.latitude.toFixed(7)}, ${p.coords.longitude.toFixed(7)}`;
    $('prjMsg').textContent = `정확도 ±${Math.round(p.coords.accuracy)}m (PC는 와이파이 기반이라 수십~수백 m 오차가 있을 수 있습니다)`;
  }, e => { $('prjMsg').textContent = '현재 위치를 가져오지 못했습니다: ' + e.message; }, { enableHighAccuracy: true, timeout: 15000 });
});
$('prjMapBtn').addEventListener('click', () => {
  if (!getFrame()) { $('prjMsg').textContent = '지도 선택은 위치가 한 번 정해진 뒤에 쓸 수 있습니다. 먼저 주소 검색이나 좌표로 대략의 위치를 정하세요.'; return; }
  closeModal('projectModal');
  pickOnMap('현장 원점으로 쓸 지점을 지도에서 클릭하세요', ip => {
    const ll = getFrame().toLatLon(ip.x, ip.y);
    $('prjLocInput').value = `${ll.lat.toFixed(7)}, ${ll.lon.toFixed(7)}`;
    openModal('projectModal');
  });
});

$('prjCreateBtn').addEventListener('click', async () => {
  const ll = parseLatLon($('prjLocInput').value);
  if (!ll) { $('prjMsg').textContent = '현장 위치를 위도, 경도로 지정하세요 (주소 검색 / 현재 위치 / 직접 입력).'; return; }
  if (_prjModalMode === 'locate') {
    reoriginLayout(ll);
    S.project.origin = ll;
    closeModal('projectModal');
    changed(); fitView(); updateAttribution(); renderProject();
    toast('현장 위치를 지정했습니다. 배경 지도가 표시됩니다.', 'success');
    return;
  }
  const name = $('prjNameInput').value.trim() || '새 현장';
  const keep = $('prjKeep').checked;
  const id = S.backendOnline ? await registerServerProject(name, ll) : null;
  stopSims();
  if (keep) {
    reoriginLayout(ll);
    S.project = { id, name, origin: ll };
    changed(); History.init();
  } else {
    await loadDocument({ units: 'm', project: { id, name, origin: ll } }, null);
  }
  closeModal('projectModal');
  fitView(); updateAttribution(); monReconnect(); renderProject();
  if (id) { PRJ.sync = true; publishSite(true); }
});

/** 서버에 프로젝트를 등록하고 관리자 키를 저장한다 → 프로젝트 id (실패하면 null) */
async function registerServerProject(name, ll) {
  try {
    const r = await api('/api/projects', { method: 'POST', body: { name, lat: ll.lat, lon: ll.lon }, manager: false });
    KeyStore.set(r.project.id, r.manager_key); PRJ.joinCode = r.project.join_code; PRJ.gpsJoin = r.project.gps_join !== false;
    toast(`서버에 프로젝트를 만들었습니다.\n참여 코드: ${r.project.join_code}\n관리자 키는 이 브라우저에 저장됩니다. 다른 PC에서 관리하려면 「프로젝트 정보」에서 키를 확인하세요.`, 'success', { duration: 9000 });
    return r.project.id;
  } catch (e) { toast('서버 프로젝트 생성 실패: ' + e.message + '\n로컬 프로젝트로 만듭니다.', 'warn'); return null; }
}

/** 원점이 바뀌어도 실제 위치가 유지되도록 배치 전체를 평행 이동 (현장 규모에서 접평면 회전 차이는 무시 가능) */
function reoriginLayout(newOrigin) {
  const old = S.project.origin;
  if (!old) return;
  const d = new LocalFrame(newOrigin.lat, newOrigin.lon).toLocal(old.lat, old.lon);
  if (Math.hypot(d.x, d.y) < 1e-6) return;
  transformLayout(p => ({ x: p.x + d.x, y: p.y + d.y }), 0, true);
}

/** 배치 요소 전체에 좌표 변환 적용. rot: 장비 방향 회전(라디안), withPlan: 도면도 함께 */
function transformLayout(fn, rot = 0, withPlan = false) {
  const flat = (a) => { for (let i = 0; i + 1 < a.length; i += 2) { const q = fn({ x: a[i], y: a[i + 1] }); a[i] = +q.x.toFixed(3); a[i + 1] = +q.y.toFixed(3); } };
  for (const m of S.markers) { const q = fn(m); m.x = +q.x.toFixed(3); m.y = +q.y.toFixed(3); if (m.isEquipment) m.heading = (m.heading || 0) + rot; }
  for (const n of S.nodes) { const q = fn({ x: n.cx, y: n.cy }); n.cx = q.x; n.cy = q.y; }
  S.contours = S.contours.map(c => c.map(pt => { const a = Array.isArray(pt[0]) ? pt[0] : pt, q = fn({ x: +a[0], y: +a[1] }); return [[+q.x.toFixed(3), +q.y.toFixed(3)]]; }));
  S.fences.forEach(l => flat(l.points)); flat(S.siteBoundary);
  S.siteEnvironment.envZones.forEach(z => { flat(z.polygon); delete z._bbox; });
  if (S.route) { S.route.points = S.route.points.map(fn); S.route.result = null; }
  if (withPlan && S.plan.transform) {
    const [a, b, c, d, e, f] = S.plan.transform, o = fn({ x: c, y: f });
    S.plan.transform = [a, b, o.x, d, e, o.y];   // 평행 이동만 반영
  }
}

// ── 서버 프로젝트 열기 ──
$('prjOpenBtn').addEventListener('click', async () => {
  if (!S.backendOnline) await checkBackend();
  if (!S.backendOnline) { toast('서버가 꺼져 있습니다. SOC-MAP_노트북_실행.bat 으로 서버를 켜세요.', 'error'); return; }
  try {
    const list = await api('/api/projects', { manager: false });
    $('prjList').innerHTML = list.length ? list.map(p => `
      <button class="prj-item" data-pid="${esc(p.id)}">
        <b>${esc(p.name)}</b> ${KeyStore.get(p.id) ? '<span class="badge" style="background:rgba(16,185,129,.2);color:#6ee7b7">관리 권한</span>' : ''}
        <span class="label-sm">${p.origin.lat.toFixed(5)}, ${p.origin.lon.toFixed(5)} · 접속 ${p.online}명 · ${new Date(p.created_at * 1000).toLocaleDateString('ko-KR')}</span>
      </button>`).join('') : '<div class="hint">서버에 프로젝트가 없습니다. 「새 프로젝트」로 만드세요.</div>';
    openModal('openModal');
  } catch (e) { toast('프로젝트 목록을 가져오지 못했습니다: ' + e.message, 'error'); }
});
$('prjList').addEventListener('click', async e => {
  const b = e.target.closest('[data-pid]'); if (!b) return;
  const pid = b.dataset.pid;
  let key = KeyStore.get(pid);
  if (!key) {
    key = prompt('이 프로젝트의 관리자 키를 입력하세요 (프로젝트를 만든 PC의 「프로젝트 정보」에서 확인)');
    if (!key) return;
    KeyStore.set(pid, key.trim());
  }
  closeModal('openModal');
  await openServerProject(pid);
});

async function openServerProject(pid) {
  setLoading('프로젝트를 불러오는 중…');
  try {
    const prev = S.project.id;
    S.project.id = pid;   // managerKey() 가 이 id 로 키를 찾도록
    let meta;
    try { meta = await api(`/api/projects/${pid}`); } catch (e) { S.project.id = prev; throw e; }
    let site = null, planSrc = null;
    try { site = await api(`/api/projects/${pid}/site`); } catch (e) { /* 아직 공유 전 */ }
    if (site && site.planVersion) {
      try { planSrc = await blobToDataURL(await api(`/api/projects/${pid}/plan?v=${site.planVersion}`)); } catch (e) { /* 도면 없음 */ }
    }
    stopSims();
    const doc = site ? { ...site.doc, units: 'm' } : { units: 'm' };
    doc.project = { id: pid, name: meta.name, origin: meta.origin };
    if (site && site.doc && site.doc.plan && planSrc && site.phonePlan) {
      // 서버에는 축소한 도면만 있으므로 정합 기준점의 도면 px 좌표도 같은 비율로 맞춘다
      const kx = site.phonePlan.width / (site.doc.plan.width || site.phonePlan.width), ky = site.phonePlan.height / (site.doc.plan.height || site.phonePlan.height);
      const dc = site.doc.plan.dimCheck, sc = (p) => ({ x: p.x * kx, y: p.y * ky });
      doc.plan = { ...site.doc.plan, ...site.phonePlan, refs: (site.doc.plan.refs || []).map(r => ({ ...r, px: sc(r.px) })),
        knownMpp: site.doc.plan.knownMpp ? site.doc.plan.knownMpp / kx : undefined, dimCheck: dc ? { ...dc, pa: sc(dc.pa), pb: sc(dc.pb) } : undefined };
    }
    await loadDocument(doc, planSrc);
    PRJ.joinCode = meta.join_code; PRJ.gpsJoin = meta.gps_join !== false; PRJ.sync = true; PRJ.lastPlanSrc = S.bgImageSrc;
    SyncMemo.set(pid, { v: site ? site.version : 0, off: false });
    monReconnect(); renderProject(); updateAttribution();
    toast(`「${meta.name}」 프로젝트를 열었습니다.`, 'success');
  } catch (e) {
    toast('프로젝트를 열 수 없습니다: ' + e.message, 'error');
  } finally { setLoading(null); }
}
const blobToDataURL = (blob) => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(blob); });

$('prjInfoBtn').addEventListener('click', () => {
  const key = managerKey();
  const o = S.project.origin;
  $('prjInfoBody').innerHTML = `
    <div class="row"><span>프로젝트</span><b>${esc(S.project.name)}</b></div>
    <div class="row"><span>원점</span><span>${o ? `${o.lat.toFixed(7)}, ${o.lon.toFixed(7)}` : '미지정'}</span></div>
    <div class="row"><span>서버 ID</span><span>${S.project.id || '로컬 전용'}</span></div>
    ${PRJ.joinCode ? `<div class="row"><span>참여 코드</span><b style="font-size:18px;letter-spacing:.15em">${PRJ.joinCode}</b></div>` : ''}
    ${key ? `<div><div class="label-sm">관리자 키 (다른 PC에서 이 프로젝트를 관리할 때 필요 — 외부에 공유하지 마세요)</div><input class="input" readonly value="${esc(key)}" onclick="this.select()"></div>` : ''}
    ${S.project.id && key ? `<label class="row" style="cursor:pointer"><span>📍 GPS 위치로 합류 허용<br><small style="color:var(--muted)">현장 근처(배치 범위에서 50 m + 위치 오차) 휴대폰이 참여 코드 없이 현장을 찾아 합류</small></span><input type="checkbox" id="prjGpsJoin" ${PRJ.gpsJoin ? 'checked' : ''}></label>` : ''}
    ${S.project.id && key ? `<div class="label-sm" style="margin-top:6px">근로자 앱 정책 — 근로자는 바꿀 수 없습니다</div>
    <label class="row" style="cursor:pointer"><span>🔒 경보음·진동 잠금<br><small style="color:var(--muted)">근로자가 경보 소리·진동을 끌 수 없음</small></span><input type="checkbox" data-policy="alarm_locked" ${PRJ.policy.alarm_locked !== false ? 'checked' : ''}></label>
    <label class="row" style="cursor:pointer"><span>🎓 시연 모드 허용<br><small style="color:var(--muted)">GPS 대신 지도를 눌러 위치를 정하는 교육·발표용</small></span><input type="checkbox" data-policy="allow_sim" ${PRJ.policy.allow_sim ? 'checked' : ''}></label>
    <label class="row" style="cursor:pointer"><span>📡 기준점 보정 사용<br><small style="color:var(--muted)">기준점에 둔 관리감독자 휴대폰이 잰 GPS 오차를 근로자 휴대폰이 빼서 씀 (기준 휴대폰이 켜져 있을 때만)</small></span><input type="checkbox" data-policy="ref_corr" ${PRJ.policy.ref_corr !== false ? 'checked' : ''}></label>` : ''}
    ${S.project.id && key ? '<button class="btn" id="prjNewCode">참여 코드 새로 발급 (기존 코드 무효화)</button>' : ''}`;
  openModal('prjInfoModal');
  const gj = $('prjGpsJoin');
  if (gj) gj.onchange = async () => {
    try {
      const m = await api(`/api/projects/${S.project.id}`, { method: 'PATCH', body: { gps_join: gj.checked } });
      PRJ.gpsJoin = m.gps_join !== false;
      toast(PRJ.gpsJoin ? 'GPS 위치로 합류를 허용했습니다.' : 'GPS 합류를 껐습니다. 참여 코드로만 들어올 수 있습니다.', 'success');
    } catch (e) { gj.checked = PRJ.gpsJoin; toast('설정을 바꾸지 못했습니다: ' + e.message, 'error'); }
  };
  $('prjInfoBody').querySelectorAll('[data-policy]').forEach(cb => {
    cb.onchange = async () => {
      try { const m = await api(`/api/projects/${S.project.id}`, { method: 'PATCH', body: { policy: { [cb.dataset.policy]: cb.checked } } }); PRJ.policy = m.policy || PRJ.policy; toast('근로자 앱에 바로 적용했습니다.', 'success'); }
      catch (e) { cb.checked = !cb.checked; toast('설정을 바꾸지 못했습니다: ' + e.message, 'error'); }
    };
  });
  const nc = $('prjNewCode');
  if (nc) nc.onclick = async () => {
    if (!confirm('참여 코드를 새로 발급할까요? 이미 접속한 인원은 유지되지만 기존 QR로는 새로 들어올 수 없습니다.')) return;
    const m = await api(`/api/projects/${S.project.id}`, { method: 'PATCH', body: { new_code: true } });
    PRJ.joinCode = m.join_code; closeModal('prjInfoModal'); renderProject(); toast('새 참여 코드: ' + m.join_code, 'success');
  };
});

// ═══════════════════════════════════════════════
//  현장 배치 공유 (휴대폰이 받아가는 데이터)
// ═══════════════════════════════════════════════

/** 2026-11-24 가볍게: 현장 경계가 있으면 휴대폰에는 경계 + 60 m 안 건물만 보낸다 (주변 실제 건물 수백 동을 다 보내지 않음).
 *  건물 번호가 바뀌므로 buildingData(이름·층수·현관 출입 불가)도 같은 번호로 다시 매김 */
const PHONE_BLDG_M = 60;
function trimForPhones(doc) {
  if (!hasSiteBoundary()) return doc;
  const polys = getContourPolys(), keep = [];
  polys.forEach((p, i) => { if (p.length >= 6) { const c = polygonCentroid(p); if (siteContains(S.siteBoundary, null, c.x, c.y, PHONE_BLDG_M)) keep.push(i); } });
  if (keep.length === polys.length) return doc;
  const bd = {};
  keep.forEach((i, j) => { if (doc.buildingData && doc.buildingData[i]) bd[j] = doc.buildingData[i]; });
  return { ...doc, contours: keep.map(i => doc.contours[i]), buildingData: bd };
}

function sitePayload(includePlan) {
  const doc = trimForPhones(JSON.parse(serializeDoc()));
  const site = { doc, extent: docExtent(), planImage: 'keep' };
  if (includePlan) {
    if (S.bgImage && S.plan.transform) {
      // 휴대폰용으로 긴 변 2400px 이하로 축소하고, 그에 맞게 변환 행렬도 보정
      const W = S.plan.width, H = S.plan.height, k = Math.min(1, 2400 / Math.max(W, H));
      const c = document.createElement('canvas'); c.width = Math.round(W * k); c.height = Math.round(H * k);
      c.getContext('2d').drawImage(S.bgImage, 0, 0, c.width, c.height);
      site.planImage = c.toDataURL('image/jpeg', 0.8);
      // 축소 이미지 px x' = x·kx  →  X = (a/kx)·x' + (b/ky)·y' + c
      const [a, b, cc, d, e, f] = S.plan.transform, kx = c.width / W, ky = c.height / H;
      site.phonePlan = { width: c.width, height: c.height, transform: [a / kx, b / ky, cc, d / kx, e / ky, f] };
    } else site.planImage = null;
  } else if (PRJ.lastPhonePlan) site.phonePlan = PRJ.lastPhonePlan;
  return site;
}

async function publishSite(force = false) {
  clearTimeout(PRJ.publishTimer); PRJ.publishTimer = null;
  if (!PRJ.sync || !S.project.id || !managerKey() || !S.backendOnline) return;
  const planChanged = force || PRJ.lastPlanSrc !== S.bgImageSrc || PRJ.lastPlanT !== JSON.stringify(S.plan.transform);
  try {
    const payload = sitePayload(planChanged);
    const r = await api(`/api/projects/${S.project.id}/site`, { method: 'POST', body: payload });
    if (planChanged) { PRJ.lastPlanSrc = S.bgImageSrc; PRJ.lastPlanT = JSON.stringify(S.plan.transform); PRJ.lastPhonePlan = payload.phonePlan; }
    PRJ.siteVersion = r.version;
    SyncMemo.set(S.project.id, { v: r.version });
    renderProject();
  } catch (e) { toast('현장 배치 공유 실패: ' + e.message, 'error'); }
}
function schedulePublish() {
  if (!PRJ.sync || !S.project.id) return;
  clearTimeout(PRJ.publishTimer);
  PRJ.publishTimer = setTimeout(publishSite, 700);
}

const _prevDocReplaced = onDocReplaced;
onDocReplaced = () => { _prevDocReplaced(); renderProject(); };
const _prevDocChanged = onDocChanged;
onDocChanged = (opts) => { _prevDocChanged(opts); schedulePublish(); warnNoSync(); if (S.mode === 'align') renderModeUI(); };

/**
 * v14.14 이전 작업이 자동 복원된 뒤(노트북 서버를 다시 켰을 때)에도 휴대폰에 실시간 반영.
 * 전에는 「새 프로젝트」·「서버 프로젝트 열기」 때만 동기화가 켜져서, 다시 켠 뒤 추가한 장비가 휴대폰에 가지 않았다.
 *  - 사용자가 직접 끈 현장은 그대로 둔다
 *  - 이 PC 가 마지막으로 본 버전보다 서버가 새것이면(다른 PC 가 그 뒤에 바꿈) 덮어쓰지 않고 묻는다
 */
async function autoSync() {
  const pid = S.project.id, memo = SyncMemo.get(pid);
  if (!pid || !managerKey() || memo.off || PRJ.sync) return;
  let srv = null;
  try { srv = await api(`/api/projects/${pid}/site`); } catch (e) { /* 아직 공유 전 */ }
  if (pid !== S.project.id || PRJ.sync) return;
  if (srv && memo.v && srv.version > memo.v) {
    toast(`다른 PC가 이 현장 배치를 바꿨습니다(서버 v${srv.version}, 이 PC v${memo.v}). 덮어쓰지 않도록 휴대폰 반영을 멈췄습니다.`, 'warn',
      { duration: 20000, action: { label: '서버 배치 불러오기', fn: () => openServerProject(pid) } });
    renderProject();
    return;
  }
  PRJ.sync = true;
  await publishSite(true);
  if (PRJ.siteVersion) toast('📱 휴대폰과 실시간 연동 중 — 장비·위험 구역을 바꾸면 바로 반영됩니다.', 'success');
}
/** 휴대폰 반영이 꺼진 채로 배치를 바꾸면 한 번 알린다 */
function warnNoSync() {
  if (PRJ.sync || !S.project.id || !PRJ.connected || !managerKey() || PRJ.warnedNoSync) return;
  PRJ.warnedNoSync = true;
  toast('휴대폰 반영(실시간 동기화)이 꺼져 있어 이 변경은 휴대폰에 가지 않습니다.', 'warn',
    { duration: 12000, action: { label: '켜기', fn: () => { const t = $('syncToggle'); t.checked = true; t.dispatchEvent(new Event('change')); } } });
}

$('syncToggle').addEventListener('change', async e => {
  if (e.target.checked) {
    if (!S.project.id) { e.target.checked = false; toast('서버 프로젝트에서만 동기화할 수 있습니다. 「새 프로젝트」를 서버에 만들거나 「서버 프로젝트」를 여세요.', 'warn'); return; }
    PRJ.sync = true; SyncMemo.set(S.project.id, { off: false }); monBeep(660, 0.05); await publishSite(true);
  } else { PRJ.sync = false; SyncMemo.set(S.project.id, { off: true }); }
  renderProject();
});

// ═══════════════════════════════════════════════
//  실시간 연결
// ═══════════════════════════════════════════════

function monReconnect() {
  if (PRJ.ws) { PRJ.ws.onclose = null; try { PRJ.ws.close(); } catch (e) { /* noop */ } }
  PRJ.ws = null; PRJ.connected = false;
  PRJ.clients = new Map(); PRJ.events = []; PRJ.survey = []; PRJ.places = []; S.live = {}; invalidateRisk();
  monConnect();
}
function monConnect() {
  if (PRJ.ws && PRJ.ws.readyState <= 1) return;
  if (!S.backendOnline || !S.project.id || !managerKey()) { renderProject(); renderMonitor(); return; }
  const ws = new WebSocket(wsUrl(`/ws/p/${S.project.id}/manager?key=${encodeURIComponent(managerKey())}`));
  PRJ.ws = ws;
  let opened = false;
  ws.onopen = async () => {
    opened = true;
    PRJ.connected = true;
    try { PRJ.info = await api('/api/server/info', { manager: false }); } catch (e) { PRJ.info = null; }
    try { const m = await api(`/api/projects/${S.project.id}`); PRJ.joinCode = m.join_code; PRJ.gpsJoin = m.gps_join !== false; PRJ.policy = m.policy || {}; } catch (e) { /* noop */ }
    if (PRJ.sync) publishSite(true); else autoSync();
    renderProject(); renderMonitor();
  };
  ws.onmessage = (e) => onServerMessage(JSON.parse(e.data));
  ws.onclose = (e) => {
    PRJ.connected = false; renderProject(); renderMonitor();
    // 핸드셰이크 단계에서 거부되면(프로젝트 삭제·키 오류) 브라우저에는 1006 으로 보인다
    if (e.code === 4403 || (!opened && S.backendOnline)) onProjectRejected();
  };
  ws.onerror = () => ws.close();
}
setInterval(() => { if (!PRJ.connected) monConnect(); }, 5000);

/** 서버가 연결을 거부: 프로젝트가 삭제됐거나 관리자 키가 틀림 */
async function onProjectRejected() {
  const pid = S.project.id;
  try {
    const r = await fetch(`${BACKEND_URL}/api/projects/${pid}`, { headers: { 'X-Manager-Key': managerKey() || '' } });
    if (r.status === 404) {
      S.project.id = null; PRJ.sync = false; PRJ.joinCode = null;
      changed({ risk: false }); renderProject(); renderMonitor();
      toast('서버에서 이 프로젝트를 찾을 수 없어 로컬 프로젝트로 전환했습니다.\n휴대폰 연동이 필요하면 프로젝트 메뉴의 「새 프로젝트」로 다시 등록하세요 (현재 배치 유지 가능).', 'warn', { duration: 9000 });
      return;
    }
    if (r.ok) return;   // 일시적 연결 실패 — 5초 뒤 자동 재시도
  } catch (err) { return; /* 서버 꺼짐 */ }
  toast('관리자 키가 맞지 않아 실시간 연결이 거부되었습니다. 프로젝트 정보에서 키를 확인하세요.', 'error');
}

function onServerMessage(msg) {
  switch (msg.type) {
    case 'snapshot':
      PRJ.clients = new Map(msg.clients.map(c => [c.id, c]));
      PRJ.events = msg.events.slice().reverse();
      PRJ.survey = msg.survey || [];
      PRJ.places = msg.places || []; PRJ.policy = msg.policy || PRJ.policy;
      PRJ.evac = msg.evac || null; PRJ.corr = msg.corr || null;
      PRJ.clients.forEach(updateLive);
      if (msg.weather) wxFromServer(msg.weather);
      break;
    case 'client': PRJ.clients.set(msg.client.id, msg.client); updateLive(msg.client); break;
    case 'left': PRJ.clients.delete(msg.id); break;
    case 'weather': wxFromServer(msg.weather); break;
    case 'event':
      PRJ.events.unshift(msg.event); PRJ.events = PRJ.events.slice(0, 150);
      onMonitorEvent(msg.event);
      break;
    case 'ack': for (const ev of PRJ.events) if (ev.id === msg.event_id) ev.acked = true; updateAlertState(); break;
    case 'survey': PRJ.survey = msg.survey; if (S.mode === 'align') renderModeUI(); break;
    case 'places': PRJ.places = msg.places || []; break;
    case 'policy': PRJ.policy = msg.policy || PRJ.policy; break;
    case 'evac': PRJ.evac = msg.evac || null; break;
    case 'corr': PRJ.corr = msg.corr || null; break;
  }
  renderMonitor(); requestRender();
}

/** 운전원 휴대폰 위치 → 연결된 장비의 실시간 위치 */
function updateLive(c) {
  if (c.role !== 'operator' || !c.equipment || c.x == null) return;
  if (!S.markers.some(m => m.id === c.equipment)) return;
  const prev = S.live[c.equipment], online = c.online !== false;
  // 같은 장비에 연결된 다른 운전원이 접속 중이면, 끊긴 쪽 정보로 덮어쓰지 않는다
  if (prev && prev.cid !== c.id && prev.online && !online) return;
  // 2026-11-25 운전원이 내려 걸으면(도보) 장비는 마지막으로 탔던 자리(eq_x, eq_y — 서버가 기억)에 정지, 운전원은 근로자로 표시
  const P = equipPoseOf(c, S.markers.find(mm => mm.id === c.equipment));
  S.live[c.equipment] = { cid: c.id, x: P.x, y: P.y, heading: P.heading, ts: c.last_seen, at: performance.now(), online, by: c.name,
    opState: OP_STATES[c.op_state] ? c.op_state : undefined, v: P.v, workAt: P.workAt };
  invalidateRisk();
}

function monSend(obj) {
  if (PRJ.ws && PRJ.ws.readyState === 1) { PRJ.ws.send(JSON.stringify(obj)); return true; }
  toast('현장 서버에 연결되어 있지 않습니다.', 'error');
  return false;
}

// ═══════════════════════════════════════════════
//  경보
// ═══════════════════════════════════════════════

function monBeep(freq, dur, when = 0) {
  try {
    PRJ.audio = PRJ.audio || new (window.AudioContext || window.webkitAudioContext)();
    const a = PRJ.audio, t = a.currentTime + when, o = a.createOscillator(), g = a.createGain();
    o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur);
  } catch (e) { /* noop */ }
}

/** 부드러운 사인파 (앱 알림음 크기) */
function monTone(freq, dur, when = 0, vol = 0.12) {
  try {
    PRJ.audio = PRJ.audio || new (window.AudioContext || window.webkitAudioContext)();
    const a = PRJ.audio, t = a.currentTime + when, o = a.createOscillator(), g = a.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
  } catch (e) { /* noop */ }
}
/** SOS 사이렌 약 2.8초: 700↔1050 Hz 로 오르내리는 사인파, 너무 크지 않게 */
function monSiren() {
  try {
    PRJ.audio = PRJ.audio || new (window.AudioContext || window.webkitAudioContext)();
    const a = PRJ.audio, t = a.currentTime, o = a.createOscillator(), g = a.createGain();
    o.type = 'sine';
    for (let i = 0; i < 4; i++) { o.frequency.setValueAtTime(700, t + i * 0.7); o.frequency.linearRampToValueAtTime(1050, t + i * 0.7 + 0.35); o.frequency.linearRampToValueAtTime(700, t + i * 0.7 + 0.7); }
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.12); g.gain.setValueAtTime(0.16, t + 2.6); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.8);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + 2.85);
  } catch (e) { /* noop */ }
}
const unackedSos = () => PRJ.events.filter(e => e.kind === 'sos' && !e.acked);
function desktopNotify(title, body, tag, sticky) {
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  try { new Notification(title, { body, tag, requireInteraction: sticky }); } catch (e) { /* noop */ }
}

/** 알림 단계: SOS = 위치 설명 + 사이렌(작게, 확인 전까지 20초마다), 그 밖의 긴급 = 알림음 + 알림, 접근 경고 = 소리 없는 알림 */
function onMonitorEvent(ev) {
  const locate = ev.x != null ? { label: '위치 보기', fn: () => centerOn(ev.x, ev.y, fitScale() * 3) } : null;
  if (ev.kind === 'sos') {
    monSiren();
    toast(ev.text, 'error', { duration: 20000, action: locate });
    desktopNotify(`🆘 긴급 호출 — ${ev.name || '근로자'}`, ev.location ? `📍 ${ev.location}` : ev.text, ev.id, true);
    if (ev.x != null) centerOn(ev.x, ev.y, fitScale() * 2);
  } else if (ev.severity === 'critical') {
    monTone(988, 0.16); monTone(1319, 0.24, 0.14);
    toast(ev.text, 'error', { duration: 8000, action: locate });
    desktopNotify('SOC-MAP 안전 알림', ev.text, ev.id, false);
  } else if (ev.severity === 'warning') {
    toast(ev.text, 'warn', { duration: 5000 });
  }
  updateAlertState();
}
setInterval(() => { if (unackedSos().length) monSiren(); }, 20000);   // 확인할 때까지 다시 알림
function updateAlertState() {
  const n = PRJ.events.filter(e => e.severity === 'critical' && !e.acked).length, sos = unackedSos().length;
  stage.classList.toggle('alerting', sos > 0);   // 붉은 테두리는 SOS 만
  $('bellCount').hidden = !n; $('bellCount').textContent = n;
  $('alertBell').classList.toggle('ringing', sos > 0);
}
function ackAll() {
  for (const ev of PRJ.events) if (ev.severity === 'critical' && !ev.acked) { monSend({ type: 'ack', event_id: ev.id }); ev.acked = true; }
  updateAlertState(); renderMonitor();
}

// ═══════════════════════════════════════════════
//  사이드바 렌더
// ═══════════════════════════════════════════════

function serverBase(https) {
  const info = PRJ.info;
  if (info && info.public_url && info.tunnel_ready !== false) return info.public_url;   // 터널 등 정식 인증서 주소 (v14.12 실제로 응답할 때만)
  const ip = (info && info.lan && info.lan[0]) || new URL(BACKEND_URL).hostname;
  if (https && info && info.https_port) return `https://${ip}:${info.https_port}`;
  return `http://${ip}:${(info && info.http_port) || new URL(BACKEND_URL).port || 8000}`;
}

function renderProject() {
  const P = S.project, o = P.origin;
  $('prjName').textContent = P.name || '새 현장';
  $('prjLoc').innerHTML = o ? `${o.lat.toFixed(5)}, ${o.lon.toFixed(5)}` : '<span style="color:var(--warn)">위치 미지정</span>';
  $('joinEmpty').hidden = !!(P.id && PRJ.connected && PRJ.joinCode);
  const ready = S.backendOnline && !P.id;
  $('joinEmptyText').textContent = !S.backendOnline ? '서버가 꺼져 있습니다. SOC-MAP_노트북_실행.bat 으로 켜 주세요.'
    : P.id ? '서버에 연결하는 중…' : o ? '버튼을 누르면 이 현장에 휴대폰을 연결할 수 있습니다.' : '현장 위치를 정하면 휴대폰을 연결할 수 있습니다.';
  $('joinStartBtn').hidden = !ready;
  $('joinStartBtn').textContent = o ? '📡 휴대폰 연결 시작' : '📍 현장 위치 정하기';
  $('prjBadge').textContent = P.id ? '서버' : '로컬';
  $('prjBadge').className = 'badge ' + (P.id ? 'badge-ok' : 'badge-muted');
  $('prjLocBtn').hidden = !!P.id;
  $('syncToggle').checked = PRJ.sync && !!P.id;
  $('syncRow').hidden = !P.id;
  $('prjStatus').innerHTML = !P.id ? (S.backendOnline ? '로컬 프로젝트입니다. 휴대폰 연동은 「새 프로젝트」로 서버에 등록하세요.' : '서버 꺼짐 · 로컬 작업')
    : !managerKey() ? '<span style="color:var(--warn)">관리자 키 없음 — 보기 전용</span>'
    : !PRJ.connected ? '서버 연결 중…'
    : `실시간 연결됨 · 배치 v${PRJ.siteVersion || '-'}${PRJ.sync ? ' · 📱 휴대폰에 바로 반영' : ' · <span style="color:var(--warn)">휴대폰 반영 꺼짐</span>'}`;

  const card = $('joinCard');
  $('joinSeg').hidden = !(P.id && PRJ.connected && PRJ.joinCode);
  if (!P.id || !PRJ.connected || !PRJ.joinCode) { card.hidden = true; $('joinCopyBtn').hidden = true; $('joinSteps').hidden = true; $('joinNote').textContent = ''; return; }
  card.hidden = false;
  const hasHttps = PRJ.info && PRJ.info.https_port, pub = PRJ.info && PRJ.info.public_url && PRJ.info.tunnel_ready !== false;
  const opening = PRJ.info && PRJ.info.public_url && PRJ.info.tunnel_ready === false;   // 터널 주소는 나왔지만 아직 응답 없음
  const board = pub && PRJ.info.directory === 'ok', boardFailed = pub && PRJ.info.directory === 'failed';
  const sup = PRJ.joinApp === 'supervisor', dl = PRJ.joinApp === 'download', key = managerKey();
  const url = dl ? `${serverBase(true)}/worker.apk`   // v14.11 찍으면 바로 앱 파일 (홈페이지 안내 페이지는 노트북이 꺼져 있을 때만)
    : sup ? `${serverBase(true)}/supervisor#p=${encodeURIComponent(S.project.id)}&k=${encodeURIComponent(key || '')}` : joinLink();
  const local = /^(localhost|127\.)/.test(new URL(url).hostname);
  $('joinCodeLabel').textContent = dl ? '안드로이드 앱 파일 바로 받기' : sup ? '로그인 QR' : '현장 참여 코드';
  $('joinCode').textContent = dl ? '앱 받기' : sup ? '관리감독자' : PRJ.joinCode;
  $('joinCode').style.letterSpacing = sup || dl ? '0' : '';
  $('joinCode').style.fontSize = sup || dl ? '26px' : '';   // v14.15 QR 이 커져 글자 칸이 좁아짐 — 「관리감독자」가 두 줄로 넘어가지 않게
  $('joinUrl').innerHTML = sup ? '<span class="hint">⚠️ 이 QR에는 관리자 키가 들어 있습니다. 관리감독자에게만 보여 주세요.</span>' : `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`;
  $('joinSteps').hidden = sup || dl;
  $('joinCopyBtn').hidden = sup || local;   // 관리감독자 QR 에는 관리자 키가 들어 있어 메시지로 보내지 않는다
  $('joinCopyBtn').dataset.label = dl ? '📋 앱 설치 메시지 복사' : '📋 초대 메시지 복사';
  if (!$('joinCopyBtn').textContent.startsWith('✅')) $('joinCopyBtn').textContent = $('joinCopyBtn').dataset.label;
  $('joinNote').innerHTML = dl ? `📲 휴대폰 카메라로 찍으면 <b>바로 앱 파일이 내려받아집니다</b> → 알림에서 열기 → 설치. 카톡에는 「앱 설치 메시지 복사」로 <b>링크</b>를 보내세요(카톡은 앱 파일 자체는 보내지 못합니다).<br>🔄 <b>이미 앱이 있는 휴대폰은 다시 받지 않아도 됩니다</b> — 앱이 켜질 때 스스로 업데이트합니다(더보기 → 「🔄 앱 업데이트 확인」).<br>🦺 관리감독자 앱: <a href="${esc(serverBase(true))}/supervisor.apk" target="_blank" rel="noopener">${esc(serverBase(true))}/supervisor.apk</a><br><span class="hint">노트북이 꺼져 있을 때는 홈페이지 <a href="${esc(APP_HOME_URL)}" target="_blank" rel="noopener">앱 받기 페이지</a>. 설치할 때 안드로이드가 「출처를 알 수 없는 앱」·Play 프로텍트 확인을 한 번씩 묻습니다(앱스토어를 거치지 않는 앱이라서).</span>`
    : (local ? '⚠️ 서버가 이 PC에서만 열려 있습니다. 휴대폰 연동은 <b>SOC-MAP_노트북_실행.bat</b>으로 서버를 켜세요.'
    : opening ? '⏳ 인터넷 주소를 여는 중입니다(보통 1분 안팎). 지금 QR은 같은 와이파이에서만 됩니다 — 준비되면 저절로 바뀝니다.'
    : boardFailed ? '⚠️ 주소 안내판을 고치지 못했습니다. 지금은 접속되지만 노트북을 다시 켜면 휴대폰이 따라오지 못합니다. 노트북에서 <b>gh auth status</b>로 GitHub 로그인을 확인하세요.'
    : board && !sup && fixedLink() ? '✅ <b>이 QR·초대 링크는 바뀌지 않습니다.</b> 출력해서 현장에 붙여 두어도 됩니다. 노트북을 다시 켜도 앱은 저절로 다시 연결됩니다.'
    : board ? '✅ 노트북을 다시 켜도 앱은 저절로 다시 연결됩니다. 새 휴대폰은 앱에서 참여 코드만 넣으면 됩니다.'
    : pub ? '✅ 어디서나 접속되는 주소입니다. 노트북을 다시 켜면 주소가 바뀌니 그때는 QR·초대 링크를 새로 보내 주세요. 참여 코드와 휴대폰에 저장된 이름은 그대로입니다.'
    : hasHttps ? '같은 와이파이에서 QR을 찍으세요. 처음에 “안전하지 않음” 경고가 나오면 <b>고급 → 계속</b>(자체 인증서). 인터넷 주소를 만드는 중이면 몇 초 뒤 QR이 저절로 바뀝니다.'
    : '⚠️ HTTPS 가 꺼져 있어 휴대폰 GPS가 막힙니다. <b>SOC-MAP_노트북_실행.bat</b>으로 서버를 켜세요(시연 모드는 가능).')
    + (sup ? '<br>관리감독자 앱: 실시간 인원 위치 · 위험 진입 알림 · 대피 지시 · 근로자 앱 정책' : '')
    + '<br>🔍 <b>QR을 누르면 크게 보입니다</b> — 휴대폰이 잘 못 읽으면 크게 띄워 15~30 cm 거리에서 찍으세요.';
  const qr = $('qrBox'), level = sup ? 'L' : 'M';   // 관리감독자 QR 은 화면 전용(복사·출력 안 함) → 낮은 복원 단계로 칸 수를 줄인다(45 → 37칸)
  if (qr.dataset.url !== url || qr.dataset.dpr !== String(window.devicePixelRatio)) {
    qr.dataset.url = url; qr.dataset.level = level; qr.dataset.dpr = String(window.devicePixelRatio);
    drawQR(qr, url, 196, level);
  }
}

/**
 * v14.15 또렷한 QR. 전에는 qrcodejs 그림(128px)을 그대로 썼는데, 관리자 키가 든 관리감독자 주소(약 110자)는 칸이 45개라
 * 칸 하나가 3px 도 안 되고 화면 배율(125 % 등)로 늘어나 뿌옇게 보였다. 둘레 흰 여백(조용한 구역)도 없어 휴대폰이 잘 못 읽었다.
 * → 칸 수를 받아 화면 실제 픽셀의 정수 배로 다시 그리고 4칸 흰 여백을 둔다. 반환: 실제로 그린 { cells, k } (시험용)
 */
function drawQR(el, text, cssPx, level = 'M') {
  el.innerHTML = '';
  if (!window.QRCode) { el.innerHTML = '<span class="hint">QR 표시에는 인터넷이 필요합니다</span>'; return null; }
  const tmp = document.createElement('div');
  const q = new QRCode(tmp, { text, width: 64, height: 64, correctLevel: QRCode.CorrectLevel[level] });
  const m = q._oQRCode;
  if (!m || typeof m.getModuleCount !== 'function') { el.appendChild(tmp); return null; }   // 라이브러리가 바뀌면 그 그림 그대로
  const n = m.getModuleCount(), quiet = 4, cells = n + quiet * 2;
  const dpr = Math.max(1, window.devicePixelRatio || 1), k = Math.max(2, Math.floor(cssPx * dpr / cells));
  const c = document.createElement('canvas');
  c.width = c.height = cells * k;
  c.style.width = c.style.height = `${cells * k / dpr}px`;
  c.style.imageRendering = 'pixelated';
  c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'QR 코드 (누르면 크게)');
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (m.isDark(r, col)) g.fillRect((col + quiet) * k, (r + quiet) * k, k, k);
  el.appendChild(c);
  return { cells, k, n };
}

/** v14.15 QR 을 누르면 화면 가득 크게 — 노트북 화면을 휴대폰으로 찍을 때 훨씬 잘 읽힌다 */
function showBigQR(url, level) {
  if (!url) return;
  const ov = document.createElement('div');
  ov.className = 'qr-big'; ov.id = 'qrBig';
  ov.innerHTML = '<div class="qr-big-box"></div><p>휴대폰 앱의 「QR 찍기」로 비추세요 · 15~30 cm 거리<br><small>누르거나 Esc 를 누르면 닫힙니다</small></p>';
  document.body.appendChild(ov);
  drawQR(ov.querySelector('.qr-big-box'), url, Math.min(innerWidth, innerHeight) * 0.72, level || 'M');
  const close = () => { ov.remove(); removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  ov.addEventListener('click', close);
  addEventListener('keydown', onKey);
}
$('qrBox').addEventListener('click', () => { const q = $('qrBox'); if (q.querySelector('canvas,img')) showBigQR(q.dataset.url, q.dataset.level); });

// v14.9 초대 메시지: 카카오톡 단체방에 붙여 넣으면 QR 없이 들어온다
function inviteText() {
  if (PRJ.joinApp === 'download') return `[SOC-MAP] 앱 설치 (안드로이드)\n링크를 누르면 앱 파일이 바로 내려받아집니다 → 열기 → 설치\n👷 근로자: ${serverBase(true)}/worker.apk\n🦺 관리감독자: ${serverBase(true)}/supervisor.apk`;
  const board = PRJ.info && PRJ.info.directory === 'ok', code = PRJ.joinCode;
  return [`[SOC-MAP] ${S.project.name || '현장'} 합류 안내`,
    `① 안드로이드 앱 설치(처음 한 번만, 누르면 바로 내려받기): ${serverBase(true)}/worker.apk`,
    board ? `② 앱을 열고 참여 코드 ${code} 입력 → 이름 → 합류` : `② 아래 링크를 누르고 이름만 넣으면 합류 (참여 코드 ${code})`,
    board ? `앱 없이 바로 쓰기(아이폰 등): ${joinLink()}` : joinLink()].join('\n');
}
/** 안내판이 동작하고 고정 초대 페이지가 홈페이지에 올라가 있으면 바뀌지 않는 주소를 쓴다 */
function fixedLink() { return !!(PRJ.goReady && PRJ.info && PRJ.info.public_url && PRJ.info.tunnel_ready !== false && PRJ.info.directory === 'ok'); }
function joinLink() { return fixedLink() ? `${APP_GO_URL}?c=${PRJ.joinCode}` : `${serverBase(true)}/j/${PRJ.joinCode}`; }
async function checkGoPage() {
  if (PRJ.goReady) return;
  try { PRJ.goReady = (await fetch(APP_GO_URL + 'directory.js', { method: 'HEAD', cache: 'no-store' })).ok; } catch (e) { PRJ.goReady = false; }
  renderProject();
}
$('joinCopyBtn').addEventListener('click', async () => {
  const btn = $('joinCopyBtn'), text = inviteText();
  try { await navigator.clipboard.writeText(text); }
  catch (e) {   // http 로 연 화면 등
    const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  btn.textContent = '✅ 복사했습니다 — 카카오톡에 붙여 넣으세요';   // 알림 줄은 이 창 뒤에 가려진다
  setTimeout(() => { btn.textContent = btn.dataset.label || '📋 초대 메시지 복사'; }, 2500);
});

// 프로젝트를 따로 찾아가 만들지 않아도 이 창에서 바로 시작
$('joinStartBtn').addEventListener('click', async () => {
  const P = S.project;
  if (!P.origin) { closeModal('joinModal'); openProjectModal('new'); return; }
  const id = await registerServerProject(P.name || '새 현장', P.origin);
  if (!id) return;
  S.project = { ...P, id, name: P.name || '새 현장' };
  changed(); monReconnect(); renderProject();
  PRJ.sync = true; publishSite(true);
});

// 터널 주소는 서버가 켜지고 몇 초 뒤에 나온다 → 이 창이 열려 있는 동안 QR 을 저절로 바꾼다
let _infoTimer = null;
async function refreshServerInfo() {
  try { PRJ.info = await api('/api/server/info', { manager: false }); renderProject(); } catch (e) { /* 서버 꺼짐 */ }
}
function watchServerInfo() {
  clearInterval(_infoTimer);
  refreshServerInfo();
  checkGoPage();
  _infoTimer = setInterval(() => {
    if ($('joinModal').hidden) clearInterval(_infoTimer);
    else if (!(PRJ.info && PRJ.info.public_url && PRJ.info.tunnel_ready !== false && PRJ.info.directory)) refreshServerInfo();
  }, 3000);
}

function renderMonitor() {
  const list = [...PRJ.clients.values()].sort((a, b) =>
    (b.online !== false) - (a.online !== false) || LEVELS[b.level || 'safe'].rank - LEVELS[a.level || 'safe'].rank || String(a.name).localeCompare(b.name));
  const online = list.filter(c => c.online !== false);
  const danger = online.filter(c => c.level === 'danger').length;
  const ops = online.filter(isDriving).length;   // 장비에서 내린 운전원은 작업자로 셈
  const warn = online.filter(c => c.level === 'warning').length;
  $('monStatus').innerHTML = !S.project.id ? '<div class="alert info">서버 프로젝트를 열면 현장 앱으로 합류한 인원이 여기에 표시됩니다.</div>'
    : !PRJ.connected ? '<div class="alert warn">현장 서버에 연결하는 중입니다…</div>'
    : `<div class="kpis"><div><b>${online.length - ops}</b><span>작업자</span></div><div><b>${ops}</b><span>운전 장비</span></div>
       <div class="${warn ? 'kpi-warn' : ''}"><b>${warn}</b><span>접근 경고</span></div><div class="${danger ? 'kpi-danger' : ''}"><b>${danger}</b><span>위험 진입</span></div></div>`
      + evacHTML() + corrHTML();
  const badge = $('monBadge');
  badge.textContent = danger ? danger : online.length ? online.length : '';
  badge.className = 'rail-badge' + (danger ? ' danger' : '');
  badge.hidden = !badge.textContent;

  $('workerList').innerHTML = list.length ? list.map(c => {
    const lv = LEVELS[c.level || 'safe'], off = c.online === false;
    const eqName = c.role === 'operator' ? (S.markers.find(m => m.id === c.equipment) || {}).label || '장비 미지정' : '';
    const drive = isDriving(c), walkOp = c.role === 'operator' && !drive;
    const detail = off ? `신호 끊김 · ${ago(c.last_seen)}`
      : drive
        ? `🚜 ${eqName}${OP_STATES[c.op_state] ? ` · ${OP_STATES[c.op_state].icon} ${OP_STATES[c.op_state].label}` : ''}${(c.intrusions || []).length ? ` · <b style="color:#fca5a5">반경 내 ${(c.intrusions || []).length}명</b>` : ''}${c.speed ? ` · ${(c.speed * 3.6).toFixed(1)}km/h` : ''}`
        : `${walkOp ? `🚶 하차 · 도보 (${esc(eqName)} 정지) · ` : ''}${c.inside_site === false ? '현장 밖' : lv.label}${c.floor != null ? ` · 🏢 ${floorText(c.floor)}` : ''}${c.nearest_m != null && c.level !== 'danger' ? ` · 위험구역 ${c.nearest_m}m` : ''}`;
    const acc = c.sigma != null ? ` · ±${c.sigma.toFixed(1)}m` : c.acc ? ` · ±${Math.round(c.acc)}m` : '';
    return `<div class="worker-item ${off ? 'off' : ''} lv-${c.level || 'safe'}" style="--c:${off ? '#64748b' : drive ? '#f59e0b' : lv.color}" data-wid="${esc(c.id)}">
      <span class="wdot"></span>
      <div class="flex1" style="min-width:0"><b>${drive ? '🚜' : walkOp ? '🚶' : '👷'} ${esc(c.name)}</b>${c.sim ? ' <span class="label-sm">가상</span>' : ''}<div class="label-sm wdetail">${detail}${off ? '' : acc}</div></div>
      <button class="icon-btn" data-wact="focus" title="지도에서 보기">📍</button>
      <button class="icon-btn" data-wact="msg" title="메시지" ${off ? 'disabled' : ''}>💬</button>
    </div>`;
  }).join('') : '<div class="hint">접속한 인원이 없습니다. 휴대폰으로 QR을 찍어 합류하세요.</div>';

  const unacked = PRJ.events.filter(e => e.severity === 'critical' && !e.acked).length;
  $('ackAllBtn').hidden = !unacked; $('ackAllBtn').textContent = `긴급 ${unacked}건 확인`;
  $('eventList').innerHTML = PRJ.events.slice(0, 40).map(ev => `
    <div class="event-item sev-${ev.severity} ${ev.acked ? 'acked' : ''}" data-ev="${esc(ev.id)}">
      <span class="label-sm">${new Date(ev.ts * 1000).toLocaleTimeString('ko-KR', { hour12: false })}</span>
      <span class="flex1">${esc(ev.text)}</span>
      ${ev.severity === 'critical' && !ev.acked ? '<button class="btn btn-xs" data-evack>확인</button>' : ''}
    </div>`).join('') || '<div class="hint">이벤트 없음</div>';
  $('simWorkersBtn').textContent = PRJ.sims.length ? `🧪 가상 인원 종료 (${PRJ.sims.length})` : '🧪 가상 인원 투입';
  $('simIntrudeBtn').hidden = !PRJ.sims.some(sm => sm.role === 'worker');
  const PK = { assembly: ['🟢', '대피 장소', '#10b981'], dest: ['📍', '목적지', '#8b5cf6'], ref: ['📡', '기준점', '#38bdf8'] };
  $('placeList').innerHTML = PRJ.places.length ? PRJ.places.map(pl => { const k = PK[pl.kind] || PK.dest; return `<div class="list-item" style="--c:${k[2]}" data-place="${esc(pl.id)}">
      <span>${k[0]} ${esc(pl.name)} <span class="label-sm">${k[1]}</span></span>
      <button class="icon-btn" data-place-del title="삭제">✕</button></div>`; }).join('')
    : `<div class="hint">${S.project.id ? '등록된 장소가 없습니다.' : '서버 프로젝트에서 쓸 수 있습니다.'}</div>`;
}
$('placeAddBtn').addEventListener('click', () => {
  if (!S.project.id || !managerKey() || !PRJ.connected) { toast('대피 장소는 서버 프로젝트에 연결된 상태에서 추가할 수 있습니다.', 'warn'); return; }
  pickOnMap('대피 장소(집결지)·목적지로 쓸 지점을 지도에서 클릭하세요', async ip => {
    const name = prompt('장소 이름 (예: 정문 집결지)\n목적지(대피 장소가 아님)는 이름 앞에 # · 기준점(위치 보정용, 위치를 정확히 아는 점)은 이름 앞에 @ 를 붙이세요.', '');
    if (name === null) return;
    const t = name.trim(), kind = t.startsWith('#') ? 'dest' : t.startsWith('@') ? 'ref' : 'assembly';
    try { await api(`/api/projects/${S.project.id}/places`, { method: 'POST', body: { kind, name: t.replace(/^[#@]\s*/, ''), x: ip.x, y: ip.y } }); toast(kind === 'ref' ? '기준점을 추가했습니다. 관리감독자 앱 → 더보기 → 「기준점 보정」에서 이 점에 휴대폰을 두고 켜세요.' : '장소를 추가했습니다. 근로자·관리감독자 앱에 바로 표시됩니다.', 'success'); }
    catch (e) { toast('장소를 추가하지 못했습니다: ' + e.message, 'error'); }
  });
});
$('placeList').addEventListener('click', async e => {
  const item = e.target.closest('[data-place]'); if (!item) return;
  const pl = PRJ.places.find(x => x.id === item.dataset.place); if (!pl) return;
  if (e.target.closest('[data-place-del]')) {
    if (!confirm(`「${pl.name}」을(를) 지울까요?`)) return;
    try { await api(`/api/projects/${S.project.id}/places/${pl.id}`, { method: 'DELETE' }); } catch (err) { toast(err.message, 'error'); }
  } else centerOn(pl.x, pl.y, fitScale() * 2.5);
});
document.querySelectorAll('input[name="joinApp"]').forEach(r => r.addEventListener('change', () => { PRJ.joinApp = r.value; renderProject(); }));
setInterval(() => { if (PRJ.clients.size) renderMonitor(); }, 5000);

$('workerList').addEventListener('click', e => {
  const item = e.target.closest('[data-wid]'); if (!item) return;
  const c = PRJ.clients.get(item.dataset.wid); if (!c) return;
  if (e.target.closest('[data-wact]')?.dataset.wact === 'msg') {
    const text = prompt(`${c.name}에게 보낼 메시지`, c.role === 'operator' ? '장비 작업을 일시 중지하세요.' : '위험 구역에서 즉시 벗어나세요.');
    if (text && text.trim()) monSend({ type: 'message', to: c.id, text: text.trim(), level: 'info' });
  } else if (c.x != null) { PRJ.focusId = c.id; centerOn(c.x, c.y, fitScale() * 3); }
});
$('eventList').addEventListener('click', e => {
  const item = e.target.closest('[data-ev]'); if (!item) return;
  const ev = PRJ.events.find(x => x.id === item.dataset.ev); if (!ev) return;
  if (e.target.closest('[data-evack]')) { monSend({ type: 'ack', event_id: ev.id }); ev.acked = true; updateAlertState(); renderMonitor(); }
  else if (ev.x != null) centerOn(ev.x, ev.y, fitScale() * 3);
});
$('ackAllBtn').addEventListener('click', ackAll);
$('broadcastBtn').addEventListener('click', () => openModal('broadcastModal'));
document.querySelectorAll('[data-broadcast]').forEach(b => b.addEventListener('click', () => {
  const level = b.dataset.broadcast;
  const text = level === 'evacuate' ? '🚨 즉시 작업을 중지하고 지정된 대피 장소로 이동하세요.' : $('broadcastText').value.trim();
  if (!text) { toast('보낼 내용을 입력하세요.', 'warn'); return; }
  if (monSend({ type: 'message', to: 'all', text, level })) { closeModal('broadcastModal'); toast('전체 인원에게 전송했습니다.', 'success'); }
}));

// ═══════════════════════════════════════════════
//  지도 레이어 (render2d 에서 호출)
// ═══════════════════════════════════════════════

function drawMonitorLayer(ctx, s) {
  const px = (n) => n / s, F = getFrame();
  // 도면 정합 기준점: 도면 위 위치 → 실제 위치 (잔차 선)
  const T = planTransform();
  if (T && (S.mode === 'align' || S.plan.refs.length)) {
    S.plan.refs.forEach((r, i) => {
      const a = T.apply(r.px), show = S.mode === 'align';
      if (F && show) {
        const b = F.toLocal(r.lat, r.lon);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = '#f0abfc'; ctx.lineWidth = px(2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(b.x - px(6), b.y); ctx.lineTo(b.x + px(6), b.y); ctx.moveTo(b.x, b.y - px(6)); ctx.lineTo(b.x, b.y + px(6)); ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(a.x, a.y, px(show ? 9 : 6), 0, Math.PI * 2);
      ctx.fillStyle = r.check ? '#0891b2' : '#a855f7'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = px(2); ctx.stroke();
      label(String(i + 1), a.x, a.y, px(show ? 10 : 8), '#fff');
    });
  }
  // 현장 측량점
  if (F && S.mode === 'align') for (const sp of PRJ.survey) {
    const p = F.toLocal(sp.lat, sp.lon);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#22d3ee'; ctx.fillRect(-px(5), -px(5), px(10), px(10)); ctx.restore();
    label(`${sp.name} ±${sp.estError.toFixed(1)}m`, p.x, p.y + px(16), px(10.5), '#a5f3fc');
  }
  // 대피 장소 · 목적지
  for (const pl of PRJ.places) {
    const evac = pl.kind === 'assembly';
    ctx.beginPath(); ctx.arc(pl.x, pl.y, px(12), 0, Math.PI * 2);
    ctx.fillStyle = evac ? '#059669' : '#7c3aed'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = px(2.5); ctx.stroke();
    label(evac ? '대피' : '📍', pl.x, pl.y, px(evac ? 9.5 : 11), '#fff');
    label(pl.name, pl.x, pl.y + px(20), px(11), evac ? '#6ee7b7' : '#ddd6fe');
  }
  // 치수 확인 선 (측정 중이면 노랑, 정합 화면에서는 저장된 치수를 초록으로)
  const dl = S.dimLine && S.dimLine.a ? S.dimLine : (S.mode === 'align' && S.plan.dimCheck && T ? { a: T.apply(S.plan.dimCheck.pa), b: T.apply(S.plan.dimCheck.pb), real: S.plan.dimCheck.real } : null);
  if (dl) {
    const col = dl.real ? '#4ade80' : '#fde047';
    ctx.beginPath(); ctx.arc(dl.a.x, dl.a.y, px(4), 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
    if (dl.b) {
      ctx.beginPath(); ctx.moveTo(dl.a.x, dl.a.y); ctx.lineTo(dl.b.x, dl.b.y); ctx.strokeStyle = col; ctx.lineWidth = px(2.5); ctx.stroke();
      ctx.beginPath(); ctx.arc(dl.b.x, dl.b.y, px(4), 0, Math.PI * 2); ctx.fill();
      label(dl.real ? `치수 ${dl.real} m` : `${Math.hypot(dl.b.x - dl.a.x, dl.b.y - dl.a.y).toFixed(2)} m`, (dl.a.x + dl.b.x) / 2, (dl.a.y + dl.b.y) / 2 - px(12), px(11), col);
    }
  }
  // 그림자 높이 측정 선
  if (S.shadow && S.shadow.a) {
    const a = S.shadow.a, b = S.shadow.b;
    ctx.beginPath(); ctx.arc(a.x, a.y, px(5), 0, Math.PI * 2); ctx.fillStyle = '#fde047'; ctx.fill();
    if (b) {
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = '#fde047'; ctx.lineWidth = px(3); ctx.setLineDash([px(6), px(4)]); ctx.stroke(); ctx.setLineDash([]);
      label(`그림자 ${Math.hypot(b.x - a.x, b.y - a.y).toFixed(1)} m`, (a.x + b.x) / 2, (a.y + b.y) / 2 - px(12), px(11), '#fde047');
    }
  }
  // 근로자 SOS 위치 (확인 전까지 퍼지는 원)
  for (const ev of unackedSos()) {
    if (ev.x == null) continue;
    const k = (performance.now() / 1400) % 1;
    for (const r of [k, (k + 0.5) % 1]) { ctx.beginPath(); ctx.arc(ev.x, ev.y, px(16 + r * 40), 0, Math.PI * 2); ctx.strokeStyle = `rgba(239,68,68,${0.85 * (1 - r)})`; ctx.lineWidth = px(3); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(ev.x, ev.y, px(14), 0, Math.PI * 2); ctx.fillStyle = '#dc2626'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = px(3); ctx.stroke();
    label('SOS', ev.x, ev.y, px(9.5), '#fff');
    label(`${ev.name || ''}${ev.location ? ' · ' + ev.location : ''}`, ev.x, ev.y - px(26), px(11), '#fecaca');
  }
  // 현장 인원 (보기 막대 「👷 인원」으로 켜고 끔)
  const t = performance.now() / 1000;
  if (S.layers.people !== false) for (const c0 of PRJ.clients.values()) {
    if (c0.x == null || isDriving(c0)) continue;   // 장비에서 내린 운전원(도보)은 근로자처럼
    const dp = LiveMotion.track(c0.id, c0.x, c0.y), c = { ...c0, x: dp.x, y: dp.y };   // 1초 보고 사이를 부드럽게
    const off = c.online === false, color = off ? '#64748b' : LEVELS[c.level || 'safe'].color;
    if (!off && c.level === 'danger') {
      const k = t % 1;
      ctx.beginPath(); ctx.arc(c.x, c.y, px(14 + k * 26), 0, Math.PI * 2); ctx.strokeStyle = `rgba(239,68,68,${1 - k})`; ctx.lineWidth = px(4); ctx.stroke();
    }
    if (c.sigma && !c.sim) { ctx.beginPath(); ctx.arc(c.x, c.y, c.sigma, 0, Math.PI * 2); ctx.fillStyle = 'rgba(96,165,250,0.12)'; ctx.fill(); }
    ctx.beginPath(); ctx.arc(c.x, c.y, px(11), 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = c.id === PRJ.focusId ? '#60a5fa' : '#fff'; ctx.lineWidth = px(c.id === PRJ.focusId ? 4 : 2.5); ctx.stroke();
    emoji(c.role === 'operator' ? '🚶' : '👷', c.x, c.y, px(13));
    label(c.name + (c.role === 'operator' ? ' (운전원·도보)' : '') + (off ? ' (끊김)' : ''), c.x, c.y - px(19), px(11), off ? '#cbd5e1' : '#fff');
  }
  // 운전원과 연결된 장비 표시
  if (S.layers.people !== false) for (const [id, lv0] of Object.entries(S.live)) {
    const m = S.markers.find(mm => mm.id === id); if (!m) continue;
    const dp = LiveMotion.pose(id), lv = dp ? { ...lv0, x: dp.x, y: dp.y } : lv0;   // 장비 아이콘과 함께 움직임
    ctx.beginPath(); ctx.arc(lv.x, lv.y, px(19), 0, Math.PI * 2);
    ctx.strokeStyle = lv.online ? '#f59e0b' : '#64748b'; ctx.lineWidth = px(2.5); ctx.setLineDash([px(4), px(3)]); ctx.stroke(); ctx.setLineDash([]);
    label(lv.opState === 'walk' && lv.online ? `🅿 정지 · ${lv.by} 하차` : `🚜 ${lv.by}${lv.online ? '' : ' (마지막 위치)'}`, lv.x, lv.y + px(30), px(10.5), '#fcd34d');
  }
}
setInterval(() => {
  if (unackedSos().some(e => e.x != null)) { requestRender(); return; }
  for (const c of PRJ.clients.values()) if (c.level === 'danger' && c.online !== false) { requestRender(); break; }
}, 60);

// ═══════════════════════════════════════════════
//  도면 정합 (도면 위 점 ↔ 실제 위치)
// ═══════════════════════════════════════════════

function hitAlignRef(ix, iy) {
  const T = planTransform(); if (!T) return -1;
  const s = getT().s;
  return S.plan.refs.findIndex(r => { const a = T.apply(r.px); return Math.hypot(ix - a.x, iy - a.y) <= 12 / s; });
}

let _alignEdit = null;
function onAlignClick(ip) {
  if (!getFrame()) { toast('먼저 프로젝트의 현장 위치를 지정하세요 (🏗️ 프로젝트 → 📍 위치).', 'warn'); return; }
  if (!S.bgImage || !planTransform()) { toast('정합할 배치도가 없습니다. 먼저 배치도를 업로드하세요.', 'warn'); return; }
  const idx = hitAlignRef(ip.x, ip.y);
  if (idx >= 0) { _alignEdit = { idx }; }
  else {
    const px = planTransform().inverse(ip);
    if (px.x < 0 || px.y < 0 || px.x > S.plan.width || px.y > S.plan.height) { toast('도면 이미지 안쪽을 클릭하세요.', 'warn'); return; }
    _alignEdit = { px: { x: +px.x.toFixed(1), y: +px.y.toFixed(1) } };
  }
  const r = idx >= 0 ? S.plan.refs[idx] : null;
  $('alignTitle').textContent = r ? `기준점 ${idx + 1} 수정` : `새 기준점 (도면 ${Math.round(_alignEdit.px.x)}, ${Math.round(_alignEdit.px.y)} px)`;
  fillCrsOptions();
  if (r && r.tm && KOREA_CRS[r.tm.code]) { setAlignCrs(String(r.tm.code)); $('alignInput').value = `${r.tm.x}, ${r.tm.y}`; }
  else { setAlignCrs(r ? 'll' : _alignCrs); $('alignInput').value = r ? `${r.lat.toFixed(7)}, ${r.lon.toFixed(7)}` : ''; }
  previewAlign();
  $('alignCheck').checked = !!(r && r.check);
  $('alignDelete').hidden = !r;
  $('alignSurvey').innerHTML = PRJ.survey.length
    ? '<option value="">— 현장 측량점에서 선택 —</option>' + PRJ.survey.map(sp => `<option value="${esc(sp.id)}">${esc(sp.name)} (±${sp.estError.toFixed(1)}m, ${sp.n}회 평균${sp.by ? ' · ' + esc(sp.by) : ''})</option>`).join('')
    : '<option value="">현장 측량점 없음 (현장 앱 「📐 측량」으로 추가)</option>';
  $('alignMsg').textContent = '';
  openModal('alignModal');
}
$('alignSurvey').addEventListener('change', e => {
  const sp = PRJ.survey.find(x => x.id === e.target.value);
  if (sp) { setAlignCrs('ll'); $('alignInput').value = `${sp.lat.toFixed(7)}, ${sp.lon.toFixed(7)}`; previewAlign(); }
});

// ── 좌표 입력: 위경도 또는 한국 TM (측량 성과표 순서 X = 북, Y = 동) ──
let _alignCrs = 'll';
try { _alignCrs = localStorage.getItem('socmap.v14.alignCrs') || 'll'; } catch (e) { /* noop */ }
function fillCrsOptions() {
  const o = S.project.origin, sug = o ? suggestKoreaCrs(o.lon) : 5186;
  const codes = [sug, ...Object.keys(KOREA_CRS).map(Number).filter(c => c !== sug)];
  $('alignCrs').innerHTML = '<option value="ll">위도, 경도</option>' + codes.map(c => `<option value="${c}">${KOREA_CRS[c].label}${c === sug ? ' · 이 현장 권장' : ''}</option>`).join('');
}
function setAlignCrs(v) {
  if (![...$('alignCrs').options].some(o => o.value === v)) v = 'll';
  $('alignCrs').value = v;
  $('alignInput').placeholder = v === 'll' ? '위도, 경도 (예: 35.1760123, 126.9065123)' : 'X(북), Y(동) — 측량 성과표 순서 (예: 286437.847, 190604.380)';
}
/** 입력값 → 위경도. TM 은 X = 북, Y = 동 으로 읽고, 현장에서 20 km 넘게 떨어지는데 순서를 바꾸면 가까우면 바꿔 읽는다 */
function parseAlignInput() {
  const crs = $('alignCrs').value, F = getFrame();
  const dist = (ll) => (F ? Math.hypot(F.toLocal(ll.lat, ll.lon).x, F.toLocal(ll.lat, ll.lon).y) : 0);
  if (crs === 'll') { const ll = parseLatLon($('alignInput').value); return ll ? { ...ll, dist: dist(ll) } : null; }
  const nums = ($('alignInput').value.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  if (nums.length < 2) return null;
  const [X, Y] = nums, code = +crs, a = tmInverse(Y, X, code), b = tmInverse(X, Y, code);
  const da = dist(a), db = dist(b), swapped = F && da > 20000 && db < da / 10;
  const ll = swapped ? b : a;
  return { lat: ll.lat, lon: ll.lon, tm: { code, x: swapped ? Y : X, y: swapped ? X : Y }, swapped, dist: swapped ? db : da };
}
function previewAlign() {
  const r = parseAlignInput(), fm = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m.toFixed(0)} m`);
  $('alignPreview').innerHTML = !r ? '' : `${r.tm ? `→ ${r.lat.toFixed(7)}, ${r.lon.toFixed(7)} · ` : ''}현장 원점에서 ${fm(r.dist)}`
    + (r.swapped ? ' · <b>X·Y 순서를 바꿔 읽었습니다</b> (성과표는 X = 북쪽 값이 먼저)' : '')
    + (r.dist > 5000 ? ' · <span style="color:var(--warn)">현장에서 너무 멉니다 — 좌표계(원점)·숫자를 확인하세요</span>' : '');
}
$('alignCrs').addEventListener('change', e => {
  _alignCrs = e.target.value; try { localStorage.setItem('socmap.v14.alignCrs', _alignCrs); } catch (err) { /* noop */ }
  setAlignCrs(_alignCrs); previewAlign();
});
$('alignInput').addEventListener('input', previewAlign);

/** 지적 경계점에 붙이기: 누른 곳 주변 필지 꼭짓점 중 화면 14 px(최소 1.5 m) 안에서 가장 가까운 점 */
async function snapToParcelVertex(ip) {
  const F = getFrame(), c = F.toLatLon(ip.x, ip.y), R = 40, dLat = R / 111320, dLon = R / (111320 * Math.cos(c.lat * D2R));
  const list = await vworldParcels(c.lat - dLat, c.lon - dLon, c.lat + dLat, c.lon + dLon);
  const tol = Math.max(1.5, 14 / getT().s);
  let best = null;
  for (const p of list) for (const ring of p.rings) for (const [lat, lon] of ring) {
    const q = F.toLocal(lat, lon), d = Math.hypot(q.x - ip.x, q.y - ip.y);
    if (d <= tol && (!best || d < best.d)) best = { d, lat, lon, addr: p.addr };
  }
  return best;
}

$('alignPick').addEventListener('click', () => {
  closeModal('alignModal');
  const prevOpacity = S.plan.opacity; S.plan.opacity = 0.25; requestRender();
  const snap = S.layers.cadastral && VWORLD.key;
  pickOnMap(snap ? '같은 지점을 지도에서 클릭하세요 — 지적 경계점 근처를 누르면 그 점에 붙습니다' : '같은 지점을 배경 지도(위성)에서 클릭하세요', async ip => {
    S.plan.opacity = prevOpacity;
    let ll = getFrame().toLatLon(ip.x, ip.y), msg = '위성 지도 자체에도 수 m 오차가 있을 수 있습니다. 정밀하게 하려면 도면의 TM 좌표나 현장 측량점을 쓰세요.';
    if (snap) {
      try {
        const sn = await snapToParcelVertex(ip);
        if (sn) { ll = { lat: sn.lat, lon: sn.lon }; msg = `📐 지적 경계점에 붙였습니다 — ${sn.addr || ''} (누른 곳에서 ${sn.d.toFixed(1)} m). 지적도도 지역에 따라 오차가 있으니 검증점으로 확인하세요.`; }
        else msg = '가까운 지적 경계점이 없어 누른 위치를 그대로 씁니다. 경계선 모서리를 더 확대해서 누르세요.';
      } catch (e) { msg = `지적 경계점을 가져오지 못했습니다(${e.message}). 누른 위치를 그대로 씁니다.`; }
    }
    setAlignCrs('ll'); $('alignInput').value = `${ll.lat.toFixed(7)}, ${ll.lon.toFixed(7)}`; previewAlign();
    $('alignMsg').textContent = msg;
    openModal('alignModal'); requestRender();
  });
});
$('alignSave').addEventListener('click', () => {
  const r = parseAlignInput();
  if (!r) { $('alignMsg').textContent = $('alignCrs').value === 'll' ? '위도, 경도를 입력하세요. 예: 35.1760123, 126.9065123' : 'X(북), Y(동) 두 값을 입력하세요. 예: 286437.847, 190604.380'; return; }
  const ll = { lat: r.lat, lon: r.lon, tm: r.tm };
  const check = $('alignCheck').checked || undefined;
  if (_alignEdit.idx != null) Object.assign(S.plan.refs[_alignEdit.idx], ll, { check });
  else S.plan.refs.push({ id: newId('g'), px: _alignEdit.px, ...ll, check });
  closeModal('alignModal');
  applyAlignment();
});
$('alignDelete').addEventListener('click', () => {
  S.plan.refs.splice(_alignEdit.idx, 1);
  closeModal('alignModal');
  applyAlignment();
});

/** 지금 기준점 (도면 px ↔ 현장 m) */
const alignRefsNow = (F) => S.plan.refs.map(r => ({ ...r, dst: F.toLocal(r.lat, r.lon) }));
const ALIGN_METHOD_LABEL = { translate: '이동만', fixedScale: '축척 고정 (회전·이동)', similarity: '닮음 (회전·축척)', affine: '아핀 (왜곡 보정)' };
const alignQuality = (e) => (e < 1 ? '매우 좋음' : e < 2 ? '좋음' : e < 5 ? '보통 — 기준점 재확인 권장' : '나쁨 — 잘못 찍은 점이 있을 수 있습니다');

/**
 * 기준점으로 도면 변환을 다시 계산하고, 도면 위에 그렸던 배치 요소(건물·도로·장비 등)도 같이 옮긴다.
 * 기준점 1개: 이동만 / 2~4개: 닮음 / 5개 이상: 아핀 (S.plan.alignMethod 로 고정 가능). 검증점은 계산에서 뺀다.
 * 정합 오차(S.plan.alignError)는 근로자 앱 경고 거리에 GPS 오차와 함께 반영된다: √(GPS² + 정합²)
 */
function applyAlignment() {
  const F = getFrame(), oldT = planTransform();
  if (!F || !oldT) return;
  const refs = alignRefsNow(F), fit = refs.filter(r => !r.check);
  let newT = null, st = null;
  if (fit.length >= 2) {
    const sol = solveAlignment(refs, S.plan.alignMethod || 'auto', S.plan.knownMpp);
    if (sol) { newT = sol.transform; st = sol; }
  } else if (fit.length === 1) {
    const r = fit[0], cur = oldT.apply(r.px), [a, b, c, d, e, f] = oldT.matrix;
    newT = makeTransform([a, b, c + r.dst.x - cur.x, d, e, f + r.dst.y - cur.y], [{ src: r.px, dst: r.dst }], 'translate');
    st = alignmentStats(newT, refs, ALIGN_PARAMS.translate);
  }
  if (!newT) { S.plan.alignError = null; changed(); renderModeUI(); return; }
  const moveLayout = $('alignMoveLayout') ? $('alignMoveLayout').checked : true;
  if (moveLayout) transformLayout(p => newT.apply(oldT.inverse(p)), (newT.rotation - oldT.rotation) * Math.PI / 180);
  S.plan.transform = newT.matrix;
  S.plan.alignError = st.error != null ? +st.error.toFixed(2) : null;
  changed(); renderModeUI(); requestRender();
  const q = st.error != null ? `정합 오차 ${st.error.toFixed(2)} m (${st.errorSource === 'check' ? '검증점' : '여유 관측으로 추정'})`
    : fit.length === 1 ? '1점: 위치만 맞춤 (축척·방향은 2점부터)' : '정합 오차는 아직 알 수 없음 — 기준점 1개 더 또는 검증점을 추가하세요';
  toast(`도면을 실제 위치에 맞췄습니다 · ${ALIGN_METHOD_LABEL[newT.method] || newT.method} · 1px = ${newT.scale.toFixed(4)} m · 회전 ${newT.rotation.toFixed(1)}°\n${q}`,
    st.error > 3 ? 'warn' : 'success', { duration: 7000 });
}

function alignModeOptions() {
  const T = planTransform(), F = getFrame();
  if (!F) return '<div class="alert warn">현장 위치가 지정되지 않았습니다. 🏗️ 프로젝트에서 위치를 먼저 지정하세요.</div>';
  if (!S.bgImage) return '<div class="alert warn">배치도가 없습니다. 배치도를 업로드한 뒤 정합하세요.</div>';
  const refs = alignRefsNow(F), fit = refs.filter(r => !r.check), nChk = refs.length - fit.length;
  const sol = fit.length >= 2 ? solveAlignment(refs, S.plan.alignMethod || 'auto', S.plan.knownMpp) : null;
  const method = sol ? sol.method : fit.length === 1 ? 'translate' : null;
  const st = alignmentStats(T, refs, ALIGN_PARAMS[method || 'translate']);
  const worst = st.residuals.length ? st.residuals.indexOf(Math.max(...st.residuals)) : -1;
  const why = !fit.length ? '기준점 없음 — 도면이 임시 위치(가정 축척)에 놓여 있습니다.'
    : fit.length === 1 ? '기준점 1개 — 위치만 맞춘 상태입니다. 축척·방향은 2개부터 맞춰집니다.'
    : st.dof <= 0 ? `${method === 'affine' ? '아핀 3점' : '기준점 2개'}은 항상 정확히 맞아 떨어져 <b>오차를 알 수 없습니다</b>. 기준점이나 검증점을 1개 더 추가하세요.` : '';
  const err = st.error != null
    ? `정합 오차 <b>${st.error.toFixed(2)} m</b> — ${alignQuality(st.error)}<br><span class="label-sm">${st.errorSource === 'check' ? `정합에 쓰지 않은 검증점 ${nChk}개의 실제 어긋남` : `기준점 ${fit.length}개의 여유 관측으로 추정 · 검증점을 넣으면 더 믿을 수 있습니다`}. 근로자 앱 경고 거리에 √(GPS 오차² + ${st.error.toFixed(1)}²)로 반영</span>`
    : why;
  const dc = S.plan.dimCheck;
  const dim = dc ? (() => { const m = Math.hypot(T.apply(dc.pb).x - T.apply(dc.pa).x, T.apply(dc.pb).y - T.apply(dc.pa).y), pct = (m / dc.real - 1) * 100;
    return `<div class="alert ${Math.abs(pct) > 2 ? 'warn' : 'info'}">📏 치수 확인: 도면 치수 ${dc.real} m ↔ 지금 축척 ${m.toFixed(2)} m (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)</div>`; })() : '';
  return `<div class="hint">도면에서 <b>위치가 확실한 지점</b>(건물 모서리·출입구·측량 말뚝)을 클릭하고 실제 위치를 지정하세요. 서로 멀리 떨어진 <b>기준점 3~4개</b>에, 정합에 쓰지 않는 <b>검증점 2개 이상</b>을 더하면 실제 오차를 알 수 있습니다.</div>
    <div class="field-row"><span>변환 방식</span></div>
    <div class="seg seg-tight"><label><input type="radio" name="alignMethod" value="auto" ${!S.plan.alignMethod ? 'checked' : ''}>자동</label><label title="${S.plan.knownMpp ? '' : 'PDF 축척을 넣거나 치수로 축척을 확인하면 쓸 수 있습니다'}"><input type="radio" name="alignMethod" value="fixedScale" ${S.plan.alignMethod === 'fixedScale' ? 'checked' : ''} ${S.plan.knownMpp ? '' : 'disabled'}>축척 고정</label><label><input type="radio" name="alignMethod" value="similarity" ${S.plan.alignMethod === 'similarity' ? 'checked' : ''}>닮음</label><label><input type="radio" name="alignMethod" value="affine" ${S.plan.alignMethod === 'affine' ? 'checked' : ''}>아핀</label></div>
    <div class="label-sm">자동 = 도면 축척을 알면 축척 고정(회전·이동만 GPS로), 모르면 닮음(회전·축척), 기준점 5개 이상이면 아핀(스캔 왜곡 보정)<br>
      ${S.plan.knownMpp ? `알려진 도면 축척: 1px = ${S.plan.knownMpp.toFixed(4)} m (${esc(S.plan.knownMppSrc || '')})` : '도면 축척 모름 — PDF 축척(1/N)을 넣거나 「📏 치수로 축척 확인」을 하면 축척을 고정해 더 정확해집니다'}</div>
    <label class="row label-sm"><span>배치 요소도 도면과 함께 이동</span><input type="checkbox" id="alignMoveLayout" checked></label>
    <div class="list">${refs.map((r, i) => `<div class="list-item" style="--c:${i === worst && st.residuals[i] > 3 ? '#ef4444' : r.check ? '#0891b2' : '#a855f7'}">
      <span>${i + 1}. <b style="color:${r.check ? '#67e8f9' : '#d8b4fe'}">${r.check ? '검증점' : '기준점'}</b>${r.tm ? ' <span class="label-sm">TM</span>' : ''} <span class="label-sm">어긋남 ${st.residuals[i].toFixed(2)} m</span></span>
      <button class="icon-btn" data-toggle-check="${i}" title="${r.check ? '기준점으로 바꾸기' : '검증점으로 바꾸기'}">⇄</button><button class="icon-btn" data-del-ref="${i}" title="삭제">✕</button></div>`).join('')}</div>
    <div class="alert ${st.error != null && st.error < 2 ? 'info' : 'warn'}">${method ? ALIGN_METHOD_LABEL[method] : '정합 전'} · 1px = ${T.scale.toFixed(4)} m · 회전 ${T.rotation.toFixed(1)}°<br>기준점 ${fit.length}개 · 검증점 ${nChk}개<br>${err}</div>
    ${dim}
    <button class="btn" data-act="dimCheck" title="도면에 적힌 치수(예: 건물 길이)로 지금 축척이 맞는지 확인">📏 치수로 축척 확인</button>
    ${VWORLD.key ? `<label class="row label-sm" style="cursor:pointer"><span>🗺️ 연속지적도 겹쳐 보기 — 지도에서 찍을 때 지적 경계점에 붙음</span><input type="checkbox" data-align-cadastral ${S.layers.cadastral ? 'checked' : ''}></label>` : ''}
    ${PRJ.survey.length ? `<div class="label-sm">현장 측량점 ${PRJ.survey.length}개 사용 가능 (◆ 표시)</div>` : ''}`;
}
$('modeOptions').addEventListener('click', e => {
  const del = e.target.closest('[data-del-ref]'), tog = e.target.closest('[data-toggle-check]');
  if (del) { S.plan.refs.splice(+del.dataset.delRef, 1); applyAlignment(); }
  else if (tog) { const r = S.plan.refs[+tog.dataset.toggleCheck]; r.check = !r.check || undefined; applyAlignment(); }
});
$('modeOptions').addEventListener('change', e => {
  if (e.target.dataset.alignCadastral !== undefined) { setCadastral(e.target.checked); return; }
  if (e.target.name !== 'alignMethod') return;
  S.plan.alignMethod = e.target.value === 'auto' ? undefined : e.target.value;
  applyAlignment();
});

/** 도면 치수로 축척 확인: 두 점을 고르고 도면에 적힌 실제 길이를 넣는다. 기준점이 2개 미만이면 축척을 그 치수로 맞출 수 있다 */
function startDimCheck() {
  if (!S.bgImage || !planTransform()) { toast('먼저 배치도를 업로드하세요.', 'warn'); return; }
  if (S.mode === '3d') setMode('select');
  pickOnMap('📏 ① 도면에서 치수를 아는 선의 한쪽 끝을 클릭하세요 (예: 건물 모서리)', a => {
    S.dimLine = { a, b: null }; requestRender();
    pickOnMap('📏 ② 같은 선의 다른 쪽 끝을 클릭하세요', b => {
      S.dimLine = { a, b }; requestRender();
      setTimeout(() => finishDimCheck(a, b), 50);   // 선이 먼저 그려지도록
    });
  });
}
function finishDimCheck(a, b) {
  const T = planTransform(), cur = Math.hypot(b.x - a.x, b.y - a.y);
  const v = prompt(`지금 축척으로 이 선은 ${cur.toFixed(2)} m 입니다.\n도면에 적힌 실제 치수(m)를 입력하세요.`, '');
  S.dimLine = null;
  const real = parseFloat(String(v || '').replace(',', '.'));
  if (!(real > 0)) { requestRender(); return; }
  const pa = T.inverse(a), pb = T.inverse(b);
  S.plan.dimCheck = { pa, pb, real };
  S.plan.knownMpp = real / Math.hypot(pb.x - pa.x, pb.y - pa.y); S.plan.knownMppSrc = `치수 ${real} m`;   // 이후 정합은 이 축척으로 고정(자동)
  const pct = (cur / real - 1) * 100, fit = S.plan.refs.filter(r => !r.check);
  const msg = `지금 축척은 도면 치수보다 ${Math.abs(pct).toFixed(1)}% ${pct > 0 ? '큽니다' : '작습니다'}`;
  if (fit.length >= 2 && (!S.plan.alignMethod || S.plan.alignMethod === 'fixedScale')) {
    applyAlignment();
    toast(`📏 ${Math.abs(pct) <= 0.5 ? '축척이 도면 치수와 맞습니다' : msg}. 축척을 이 치수로 고정하고 회전·이동만 기준점으로 다시 맞췄습니다.`, 'success', { duration: 7000 });
  } else if (fit.length < 2 && Math.abs(pct) > 0.5 && confirm(`${msg}.\n기준점이 2개 미만이므로 이 치수로 도면 축척을 맞출까요?`)) {
    const F = getFrame(), anchor = fit.length === 1 && F ? F.toLocal(fit[0].lat, fit[0].lon) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const k = real / cur, [ta, tb, tc, td, te, tf] = S.plan.transform;
    transformLayout(p => ({ x: anchor.x + (p.x - anchor.x) * k, y: anchor.y + (p.y - anchor.y) * k }), 0);
    S.plan.transform = [ta * k, tb * k, anchor.x + (tc - anchor.x) * k, td * k, te * k, anchor.y + (tf - anchor.y) * k];
    toast(`도면 축척을 치수 ${real} m 에 맞췄습니다 (1px = ${(Math.sqrt(Math.abs(ta * te - tb * td)) * k).toFixed(4)} m). 위치·방향은 기준점으로 맞추세요.`, 'success', { duration: 6000 });
  } else {
    toast(Math.abs(pct) <= 1 ? `📏 축척 확인: 도면 치수와 ${Math.abs(pct).toFixed(1)}% 차이 — 정합이 잘 맞습니다.` : `📏 ${msg}. 기준점 위치를 다시 확인하세요.`, Math.abs(pct) <= 2 ? 'success' : 'warn', { duration: 6000 });
  }
  changed({ risk: false }); renderModeUI(); requestRender();
}

// ═══════════════════════════════════════════════
//  가상 인원 (시연용) — 실제 휴대폰과 같은 WebSocket 경로로 보고
// ═══════════════════════════════════════════════

// 2026-11-30 가상 인원은 위험 구역을 피해 다닌다 (사용자: 「너무 자유롭게 움직임 — 작업 반경 안 위험 경로로 다니지 않게」)
//  위험 구역(위험도 70 이상) + 둘레 2 m 를 막은 격자에서 길을 찾고(A*), 「주의」 구역(크레인 선회 범위 등)은 돌아갈 수 있으면 돌아간다.
//  위험 구역이 새로 생겨 그 안에 있게 되면 가장 가까운 안전한 칸으로 나간다.
//  위험 진입 경보를 보여 주고 싶으면 「⚠️ 한 명 위험 구역으로」(시연) — 그 한 명만 일부러 들어갔다가 나온다.
const SIM_AVOID = SAFETY.DANGER_R;
const SIM_BUFFER_M = 2;      // 설계값: 위험 구역에서 떨어져 걷는 거리
const SIM_CAUTION_W = 0.03;  // 길 찾기에서 「주의」 칸의 비용 (위험도 40 → 2.2배 먼 길로 침)
const SIM_NAMES = ['김철수', '이영희', '박민수', '최지훈', '정수아'];
const SimNav = { grid: null, field: null, at: 0 };
function simGrid() {
  const field = getRiskField(), now = Date.now();
  if (SimNav.grid && (SimNav.field === field || now - SimNav.at < 3000)) return SimNav.grid;
  const g = buildNavGrid({ ext: docExtent(), contourPolys: getContourPolys(), excluded: new Set(), walkable: S.siteBoundary, fences: S.fences, field, maxCells: 30000 });
  g.hot = g.risk;                                   // 위험도 그대로(시연용 「위험 구역으로」 목표 찾기)
  const k = Math.max(1, Math.ceil(SIM_BUFFER_M / g.cs)), danger = new Uint8Array(g.blocked.length);
  for (let i = 0; i < danger.length; i++) if (g.risk[i] >= SIM_AVOID) danger[i] = 1;
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
    if (!danger[r * g.cols + c]) continue;
    for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && cc >= 0 && rr < g.rows && cc < g.cols && dr * dr + dc * dc <= k * k) g.blocked[rr * g.cols + cc] = 1;
    }
  }
  SimNav.grid = g; SimNav.field = field; SimNav.at = now;
  return g;
}
const simCell = (g, i) => ({ x: g.ox + (i % g.cols) * g.cs, y: g.oy + ((i / g.cols) | 0) * g.cs });

class SimClient {
  constructor(name, i, role, equipment) {
    const e = docExtent();
    this.name = name; this.id = `sim_${role}_${i}`; this.role = role; this.equipment = equipment;
    const m = equipment && S.markers.find(mm => mm.id === equipment);
    this.x = m ? m.x : e.minX + e.w * (0.15 + 0.7 * Math.random());
    this.y = m ? m.y : e.minY + e.h * (0.15 + 0.7 * Math.random());
    this.home = { x: this.x, y: this.y };
    this.heading = m ? m.heading || 0 : 0;
    this.tracker = new SafetyTracker(); this.path = null; this.pi = 0; this.planAt = 0; this.careless = null;
    const q = `id=${this.id}&name=${encodeURIComponent(name)}&role=${role}&sim=1&key=${encodeURIComponent(managerKey())}${equipment ? '&equipment=' + equipment : ''}`;
    this.ws = new WebSocket(wsUrl(`/ws/p/${S.project.id}/client?${q}`));
    this.timer = setInterval(() => this.step(), 1000);
  }
  marker() { return this.equipment && S.markers.find(mm => mm.id === this.equipment); }
  /** 근로자: 안전한 칸 가운데 한 곳을 골라, 위험 칸을 피하는 길로 */
  plan() {
    const g = simGrid();
    this.planAt = Date.now(); this.path = null; this.pi = 0;
    for (let k = 0; k < 60 && !this.path; k++) {
      const i = (Math.random() * g.blocked.length) | 0;
      if (g.blocked[i] || (k < 40 && g.hot[i] >= SAFETY.CAUTION_R)) continue;   // 목적지는 되도록 「안전」 칸
      const t = simCell(g, i);
      if (Math.hypot(t.x - this.x, t.y - this.y) < 8) continue;
      const p = gridRoute(g, { x: this.x, y: this.y }, t, SIM_CAUTION_W);
      if (p && p.length >= 4) { this.path = p; this.pi = 2; }
    }
  }
  /** 시연: 가장 가까운 위험 구역(출입 금지) 안으로 일부러 들어간다 */
  intrude() {
    const g = simGrid(), field = getRiskField();
    let best = null, bd = Infinity;
    for (let i = 0; i < g.hot.length; i += 3) {
      if (g.hot[i] < SAFETY.DANGER_R) continue;
      const c = simCell(g, i), d = Math.hypot(c.x - this.x, c.y - this.y);
      if (d < bd && field.at(c.x, c.y) >= SAFETY.DANGER_R) { bd = d; best = c; }
    }
    if (!best) return false;
    this.careless = { x: best.x, y: best.y, inside: 0 }; this.path = null;
    return true;
  }
  moveToward(tx, ty, sp) {
    const dx = tx - this.x, dy = ty - this.y, d = Math.hypot(dx, dy), k = Math.min(1, sp / Math.max(d, 1e-6));
    this.x += dx * k; this.y += dy * k;
    if (d > 0.3) this.heading = Math.atan2(dy, dx);
    return d <= sp;
  }
  stepWorker() {
    const sp = 1.4, field = getRiskField();   // m/s
    if (this.careless) {   // 시연용 진입 → 5초 머문 뒤 안전한 길로 나감
      const c = this.careless;
      if (this.moveToward(c.x, c.y, sp) || field.at(this.x, this.y) >= SAFETY.DANGER_R) c.inside++;
      if (c.inside >= 5) { this.careless = null; this.plan(); }
      return;
    }
    if (!this.path || this.pi >= this.path.length || Date.now() - this.planAt > 20000) this.plan();
    if (!this.path) return;
    const tx = this.path[this.pi], ty = this.path[this.pi + 1];
    const here = field.at(this.x, this.y), k = Math.min(1, sp / Math.max(Math.hypot(tx - this.x, ty - this.y), 1e-6));
    const nx = this.x + (tx - this.x) * k, ny = this.y + (ty - this.y) * k;
    // 가던 길에 위험 구역이 새로 생겼으면(크레인 인양 구간 지정 등) 멈추고 다시 길을 찾는다 — 이미 안이면 나가는 쪽은 허용
    if (here < SIM_AVOID && field.at(nx, ny) >= SIM_AVOID) { SimNav.grid = null; this.plan(); return; }
    if (this.moveToward(tx, ty, sp)) this.pi += 2;
  }
  stepOperator() {
    // 장비 운전원: 장비에 타서 「작업」. 굴착기는 작업 구역 안(배치 위치 ±3 m)에서 조금씩, 크레인·펌프카·항타기는 아웃트리거로 고정
    const m = this.marker();
    if (m && m.type === 'excavator') {
      if (!this.target || Math.hypot(this.target.x - this.x, this.target.y - this.y) < 0.5) this.target = { x: this.home.x + (Math.random() - 0.5) * 6, y: this.home.y + (Math.random() - 0.5) * 6 };
      this.moveToward(this.target.x, this.target.y, 0.8);
    } else { this.x = this.home.x; this.y = this.home.y; this.heading = m ? m.heading || 0 : this.heading; }
  }
  step() {
    if (this.role === 'operator') this.stepOperator(); else this.stepWorker();
    const F = getFrame(), ll = F ? F.toLatLon(this.x, this.y) : {};
    const msg = { type: 'pos', x: this.x, y: this.y, lat: ll.lat ?? null, lon: ll.lon ?? null, sigma: 0.5, speed: this.role === 'operator' ? 0.8 : 1.4 };
    if (this.role === 'operator') {
      msg.heading = headingToBearing(this.heading);
      const m = this.marker();
      if (m) {   // 내 장비 위험 구역 안에 있는 작업자
        const eq = createEquipment({ ...m, x: this.x, y: this.y, heading: this.heading, _plan: { x: m.x, y: m.y }, _liveState: 'work' }, S.siteEnvironment);
        msg.op_state = 'work';
        msg.intrusions = [...PRJ.clients.values()].filter(c => !isDriving(c) && c.online !== false && c.x != null && ['full', 'red', 'orange'].includes(eq.zoneAt(c.x, c.y))).map(c => c.id);
      }
      msg.level = 'safe';
    } else {
      const a = assessSafety(getRiskField(), this.x, this.y, 0.5);
      this.tracker.update(a.level);
      Object.assign(msg, { risk: a.risk, level: this.tracker.level, nearest_m: a.nearestDangerM, source: a.source });
    }
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }
  stop() { clearInterval(this.timer); try { this.ws.close(); } catch (e) { /* noop */ } monSend({ type: 'remove', id: this.id }); }
}

function stopSims() { PRJ.sims.forEach(s => s.stop()); PRJ.sims = []; S.live = {}; SimNav.grid = null; invalidateRisk(); renderMonitor(); }

$('simWorkersBtn').addEventListener('click', async () => {
  if (PRJ.sims.length) { stopSims(); requestRender(); return; }
  if (!S.project.id || !managerKey()) { toast('가상 인원은 서버 프로젝트에서 실행됩니다. 「새 프로젝트」를 서버에 만드세요 (샘플 현장도 가능).', 'warn', { duration: 6000 }); return; }
  if (!PRJ.connected) { monConnect(); toast('서버에 연결 중입니다. 잠시 후 다시 누르세요.', 'info'); return; }
  // 2026-11-30 장비마다 가상 운전원 1명 (시연용) + 근로자 5명
  const eqs = S.markers.filter(m => m.isEquipment && EQUIPMENT_TYPES[m.type]);
  SimNav.grid = null;
  PRJ.sims = SIM_NAMES.map((n, i) => new SimClient(n, i, 'worker'));
  eqs.forEach((m, i) => PRJ.sims.push(new SimClient(`${m.label} 운전원`, i, 'operator', m.id)));
  toast(`가상 근로자 ${SIM_NAMES.length}명과 장비 운전원 ${eqs.length}명(장비마다 1명)이 투입되었습니다.\n근로자는 위험 구역을 피해 다닙니다. 경보를 보여 주려면 「⚠️ 한 명 위험 구역으로」.`, 'info', { duration: 7000 });
  renderMonitor();
});
$('simIntrudeBtn').addEventListener('click', () => {
  const ws = PRJ.sims.filter(sm => sm.role === 'worker' && !sm.careless).sort(() => Math.random() - 0.5);
  const s = ws.find(w => w.intrude());
  toast(s ? `${s.name}(가상)이 일부러 위험 구역에 들어갑니다 — 근로자 · 운전원 · 관리감독자 경보를 확인하세요. 5초 머문 뒤 안전한 길로 나옵니다.` : '들어갈 위험 구역(작업 중인 장비)이 없습니다.', s ? 'info' : 'warn', { duration: 5000 });
});

// ── 초기화 ──
setTimeout(() => { monConnect(); renderProject(); renderMonitor(); }, 1200);

// ═══════════════════════════════════════════════
//  기상청 날씨 (v14.5) — 현장 위치(브이월드 검색·📍 위치로 정한 원점)의 초단기실황·예보
//  서버 weather.py 가 기상청을 부르고 법정 기준 판정까지 한다(키는 backend/.env). 여기서는 표시와 순간풍속 반영만.
// ═══════════════════════════════════════════════
const WX = {
  enabled: null, gf: 1.66, data: null, err: '', key: '', at: 0, loading: false, lastLevel: 'ok',
  auto: (() => { try { return localStorage.getItem('socmap.v14.wxAuto') !== '0'; } catch (e) { return true; } })(),
};
const WX_STATUS = { ok: '정상', info: '참고', caution: '주의', warn: '예보', stop: '중지' };
const WX_RANK = { ok: 0, info: 1, caution: 2, warn: 3, stop: 4 };
const wxDir = (deg) => deg == null ? '' : ['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const wxSky = (h) => h.pty ? ({ 1: '🌧️', 2: '🌨️', 3: '❄️', 4: '🌦️', 5: '🌦️', 6: '🌨️', 7: '❄️' }[h.pty] || '🌧️') : ({ 1: '☀️', 3: '⛅', 4: '☁️' }[h.sky] || '·');
const wxHour = (iso) => `${new Date(iso).getHours()}시`;

async function wxRefresh(force = false) {
  const o = S.project.origin;
  if (!S.backendOnline || !o) { renderWeather(); return; }
  if (WX.enabled === null || (force && !WX.enabled)) {
    try {
      const c = await (await fetch(`${BACKEND_URL}/api/weather/config`, { cache: 'no-store' })).json();
      WX.enabled = !!c.enabled; WX.gf = c.gust_factor || WX.gf;
    } catch (e) { renderWeather(); return; }
  }
  if (!WX.enabled) { renderWeather(); return; }
  const key = `${o.lat.toFixed(4)},${o.lon.toFixed(4)}`;
  if (!force && WX.key === key && Date.now() - WX.at < 30 * 60e3) return;   // 새 발표는 서버가 WebSocket 으로 보내 줌 — 화면은 30분에 한 번만 직접
  WX.loading = true; renderWeather();
  try {
    const r = await fetch(`${BACKEND_URL}/api/weather?lat=${o.lat}&lon=${o.lon}`, { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
    WX.key = key; WX.at = Date.now();
    wxSet(d);
  } catch (e) { WX.err = e.message; }
  finally { WX.loading = false; renderWeather(); }
}

/** 서버 프로젝트: 서버가 10분마다 보내는 날씨(WebSocket) */
function wxFromServer(w) {
  if (!w || !S.project.origin) return;
  WX.enabled = true; WX.at = Date.now(); WX.key = `${S.project.origin.lat.toFixed(4)},${S.project.origin.lon.toFixed(4)}`;
  wxSet(w); renderWeather();
}

function wxSet(d) {
  WX.data = d; WX.err = '';
  wxApplyWind();
  // 기준을 새로 넘으면 한 번 알림 (서버 프로젝트는 서버가 경보 기록에도 남긴다)
  if (WX_RANK[d.level] >= WX_RANK.warn && WX_RANK[d.level] > WX_RANK[WX.lastLevel]) {
    const c = d.checks.find(x => x.status === d.level);
    if (c) toast(`🌦️ 기상청 — ${c.text}\n(${c.law})`, d.level === 'stop' ? 'error' : 'warn', { duration: 8000 });
  }
  WX.lastLevel = d.level;
}

/** 자동 반영: 위험도 엔진의 순간풍속 = 기상청 평균풍속 × 돌풍계수 (장비 전면 통제 · 근로자 앱 위험 구역까지 반영) */
function wxApplyWind() {
  const g = WX.data && WX.data.now ? WX.data.now.gust_est : null;
  if (!WX.auto || g == null || S.siteEnvironment.windSpeed === g) return;
  S.siteEnvironment.windSpeed = g;
  renderEnvControls(); refreshEquipmentFormula();
  changed({ history: false });   // 실행 취소 기록에는 남기지 않음 · 서버 프로젝트면 휴대폰에도 공유
}

function renderWeather() {
  const card = $('wxCard'), off = $('wxOff'), chip = $('wxChip'), o = S.project.origin, d = WX.data;
  const show = !!(WX.enabled && o && S.backendOnline);
  card.hidden = !show;
  off.hidden = show || !S.backendOnline || (WX.enabled === null && !!o);
  off.innerHTML = !o ? '☁️ 현장 위치를 지정하면(📍 위치 · 주소 검색) 기상청 날씨를 받아 풍속을 자동으로 넣습니다.'
    : '☁️ 기상청 날씨: <code>backend/.env</code>에 <code>SOCMAP_KMA_KEY</code>(공공데이터포털 「기상청_단기예보 조회서비스」 인증키)를 넣고 서버를 다시 켜면 현장 날씨·풍속이 자동으로 들어옵니다. 지금은 풍속을 직접 넣습니다.';
  chip.hidden = !(show && d);
  $('wxAuto').checked = WX.auto;
  $('wxGf').textContent = WX.gf;
  if (!show) return;
  $('wxMeta').textContent = WX.loading ? '받는 중…' : d ? `격자 ${d.grid.nx},${d.grid.ny} · ${new Date(d.now.time).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })} 관측` : '';
  if (!d) {
    $('wxNow').innerHTML = `<span class="wx-wind">${WX.err ? `⚠️ ${esc(WX.err)}` : '날씨를 받는 중입니다…'}</span>`;
    $('wxHours').innerHTML = ''; $('wxChecks').innerHTML = ''; $('wxMiss').hidden = true;
    return;
  }
  const n = d.now, f = (v, u = '') => v == null ? '-' : `${v}${u}`;
  $('wxNow').innerHTML = `
    <span>🌡️ <b>${f(n.temp, '℃')}</b>${n.feels_like != null && n.feels_like !== n.temp ? ` · 체감 ${n.feels_like}℃` : ''}</span>
    <span>💧 습도 <b>${f(n.humidity, '%')}</b></span>
    <span>${n.pty ? wxSky(n) + ' ' + esc(n.pty_text) : '🌂 강수'} <b>${esc(n.rain_text)}</b> <small>(1시간)</small></span>
    <span>🧭 ${wxDir(n.wind_dir)}풍</span>
    <span class="wx-wind">🌬️ 평균 <b>${f(n.wind, ' m/s')}</b> → 순간 추정 <b>${f(n.gust_est, ' m/s')}</b></span>
    ${WX.err ? `<span class="wx-wind" style="color:var(--warn)">⚠️ 마지막 갱신 실패: ${esc(WX.err)}</span>` : ''}`;
  $('wxHours').innerHTML = d.hours.slice(0, 12).map(h => {
    const bad = (h.gust_est || 0) > 10 || (h.wind || 0) >= 10 || (h.rain || 0) >= 1 || (h.snow || 0) >= 1;
    const tip = `${wxHour(h.time)} · 평균 ${f(h.wind, ' m/s')} · 강수 ${h.rain_text || '-'}${h.snow ? ` · 신적설 ${h.snow_text}` : ''}${h.lightning ? ' · 낙뢰' : ''}`;
    return `<div class="wx-h${bad ? ' lv-warn' : ''}" title="${esc(tip)}"><b>${wxHour(h.time)}</b>${wxSky(h)}${h.lightning ? '⚡' : ''}<br>${f(h.gust_est)}<small>m/s</small>${h.rain ? `<br>${h.rain}mm` : ''}</div>`;
  }).join('');
  // 받지 못한 예보(API허브 기능별 미신청 등) — 예보 없이 지금 날씨로만 판정한다는 것을 알림
  const miss = d.missing || [];
  $('wxMiss').hidden = !miss.length;
  $('wxMiss').innerHTML = miss.length ? `⚠️ <b>${miss.map(m => esc(m.label)).join(' · ')}</b>를 받지 못해 ${d.hours.length ? '일부 예보로' : '<b>지금 날씨로만</b>'} 판정합니다.<br><small>${esc(miss[0].error)}</small>` : '';
  $('wxChecks').innerHTML = d.checks.filter(c => c.basis !== '참고' || c.status !== 'ok').map(c => {
    const detail = c.status === 'ok'
      ? `${esc(c.law)} · 기준 ${c.limit}${c.unit} ${c.op} · 지금 ${c.now == null ? '-' : c.now + c.unit}`
      : `${esc(c.text)}${c.status === 'warn' && c.peak_time ? ` (${wxHour(c.peak_time)} 최대 ${c.peak6h}${c.unit})` : ''} · ${esc(c.law)}`;
    return `<div class="wx-check st-${c.status}"><span class="st">${WX_STATUS[c.status]}</span><span>${esc(c.title)} <small>${detail}${c.note ? ` · ${esc(c.note)}` : ''}</small></span></div>`;
  }).join('');
  chip.className = `status-chip wx-chip lv-${d.level}`;
  chip.textContent = `${d.level === 'stop' ? '⛔' : d.level === 'warn' ? '⚠️' : '🌬️'} 순간 ${f(n.gust_est)} m/s · ${f(n.temp, '℃')}`;
}

$('wxRefresh').addEventListener('click', () => wxRefresh(true));
$('wxChip').addEventListener('click', () => setWorkspace('site'));
$('wxAuto').addEventListener('change', e => {
  WX.auto = e.target.checked;
  try { localStorage.setItem('socmap.v14.wxAuto', WX.auto ? '1' : '0'); } catch (err) { /* noop */ }
  if (WX.auto) wxApplyWind();
  renderWeather();
});
// 풍속을 손으로 바꾸면 자동 반영을 끈다 (장비 풍속계 값을 쓰는 경우)
$('windSlider').addEventListener('input', () => {
  if (!WX.auto || !WX.data) return;
  WX.auto = false;
  try { localStorage.setItem('socmap.v14.wxAuto', '0'); } catch (err) { /* noop */ }
  renderWeather();
  toast('기상청 풍속 자동 반영을 껐습니다. 직접 넣은 순간풍속을 씁니다.', 'info');
});
const _prevDocReplacedWx = onDocReplaced;
onDocReplaced = () => { _prevDocReplacedWx(); WX.lastLevel = 'ok'; wxRefresh(); };
setTimeout(() => wxRefresh(), 2500);
setInterval(() => wxRefresh(), 60e3);   // 위치가 바뀌었거나 9분이 지났으면 다시 받음

// 3D 보기: 현장 인원 실시간 표시 (View3D 가 0.3초마다 읽음)
View3D.peopleSource = () => [...PRJ.clients.values()].filter(c => c.x != null).map(c => ({
  id: c.id, x: c.x, y: c.y, name: c.name, role: c.role, online: c.online !== false, level: c.level || 'safe', equipment: c.equipment || null,
  color: c.online === false ? '#64748b' : c.role === 'operator' ? '#f59e0b' : (LEVELS[c.level || 'safe'] || LEVELS.safe).color,
}));

// ═══════════════════════════════════════════════
//  실제 건물 (v14.6) — 브이월드 GIS건물통합정보(국토교통부): 외곽선 · 층수 · 높이 · 구조 · 용도
//   🏢 불러오기: 현장 주변 실제 건물을 실제 축척으로 추가 (준공 건물, 층고 = 높이 ÷ 층수)
//   🧭 자동 맞추기: AI 가 도면에서 찾은 건물 ↔ 실제 건물 매칭(geo.js matchFootprints) → 짝을 기준점으로 → 기존 정합(applyAlignment)
// ═══════════════════════════════════════════════
async function fetchRealBuildings(F, box) {
  const a = F.toLatLon(box.minX, box.maxY), b = F.toLatLon(box.maxX, box.minY);   // y 는 남쪽이 + 라 minY 가 북쪽
  const q = `minlat=${Math.min(a.lat, b.lat).toFixed(7)}&minlon=${Math.min(a.lon, b.lon).toFixed(7)}&maxlat=${Math.max(a.lat, b.lat).toFixed(7)}&maxlon=${Math.max(a.lon, b.lon).toFixed(7)}`;
  const r = await fetch(`${BACKEND_URL}/api/vworld/buildings?${q}`, { cache: 'no-store' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
  return (d.buildings || []).map(bd => {
    const poly = [];
    const ring = bd.ring.length > 1 && bd.ring[0][0] === bd.ring[bd.ring.length - 1][0] && bd.ring[0][1] === bd.ring[bd.ring.length - 1][1] ? bd.ring.slice(0, -1) : bd.ring;
    for (const [lat, lon] of ring) { const p = F.toLocal(lat, lon); poly.push(+p.x.toFixed(2), +p.y.toFixed(2)); }
    return poly.length >= 6 ? { ...bd, poly, c: polygonCentroid(poly), areaM: footprintArea(poly) } : null;
  }).filter(Boolean);
}
function realBldgReady() {
  if (!getFrame()) { toast('현장 위치(📍)를 먼저 지정하세요. 프로젝트 메뉴 → 위치 · 주소 검색', 'warn'); return false; }
  if (!S.backendOnline) { toast('서버가 꺼져 있어 실제 건물을 불러올 수 없습니다.', 'error'); return false; }
  if (!VWORLD.key) { toast('브이월드 인증키가 없어 실제 건물을 불러올 수 없습니다. backend/.env 에 SOCMAP_VWORLD_KEY 를 넣으세요.', 'warn'); return false; }
  return true;
}
/** 조회 범위: 지금 배치 범위 + 여유(최소 반경 250 m, 최대 ±600 m).
 *  2026-11-24 현장 경계가 있으면 경계 + 100 m 만 (현장 둘레 건물만 있으면 됨 — 많이 불러올수록 무거움). 도면 자동 맞추기는 near=false */
const SITE_NEAR_M = 100;
function realBldgBox(minHalf = 250, pad = 80, near = true) {
  if (near && hasSiteBoundary()) {
    const b = polygonBBox(S.siteBoundary);
    return { minX: b.minX - SITE_NEAR_M, maxX: b.maxX + SITE_NEAR_M, minY: b.minY - SITE_NEAR_M, maxY: b.maxY + SITE_NEAR_M };
  }
  const E = docExtent(), cx = (E.minX + E.maxX) / 2, cy = (E.minY + E.maxY) / 2;
  const hx = Math.min(600, Math.max(minHalf, (E.maxX - E.minX) / 2 + pad)), hy = Math.min(600, Math.max(minHalf, (E.maxY - E.minY) / 2 + pad));
  return { minX: cx - hx, maxX: cx + hx, minY: cy - hy, maxY: cy + hy };
}
function realBldgData(b) {
  const bd = { name: b.name || undefined, stage: 'done', source: 'vworld' };
  if (b.floors > 0) bd.floors = b.floors;
  if (b.basements > 0) bd.basements = b.basements;
  if (b.structure) bd.structure = b.structure;
  if (b.height > 0 && b.floors > 0) bd.floorHeight = +(b.height / b.floors).toFixed(2);   // 실제 높이가 3D 에 그대로
  if (b.use) bd.use = b.use;
  if (b.structure_name) bd.structureName = b.structure_name;
  if (b.approved) bd.approved = b.approved;
  if (b.note) bd.realNote = b.note;   // 2026-11-24 대장 이름이 도로명주소와 다름 등 — 인스펙터에 표시
  return bd;
}

async function importRealBuildings() {
  if (!realBldgReady()) return;
  setLoading('브이월드에서 실제 건물을 불러오는 중…');
  try {
    const F = getFrame(), list = await fetchRealBuildings(F, realBldgBox());
    const polys = getContourPolys().slice(), more = [];
    let added = 0, dup = 0, tiny = 0;
    for (const b of list) {
      if (b.areaM < 15) { tiny++; continue; }   // 경비실·변전실 같은 아주 작은 부속 건물
      if (polys.some(p => p.length >= 6 && isPointInPolygon(b.c.x, b.c.y, p))) { dup++; continue; }   // 이미 그린(인식한) 건물 자리
      S.buildingData[S.contours.length + more.length] = realBldgData(b);
      more.push(toContour(b.poly)); polys.push(b.poly);   // 같은 자리에 두 번 오면 한 번만
      added++;
    }
    // 배열을 새로 만든다 — getContourPolys() 캐시가 배열 객체 기준이라 push 로 늘리면 옛 목록이 그대로 쓰였음
    if (more.length) S.contours = [...S.contours, ...more];
    changed(); renderInspector(); updateEmptyState();
    if (S.mode === '3d') View3D.rebuild();
    $('realBldgInfo').textContent = `브이월드 ${list.length}동 중 ${added}동 추가${dup ? ` · 이미 있는 자리 ${dup}동` : ''}${tiny ? ` · 15 m² 미만 ${tiny}동` : ''} — 실행 취소(Ctrl+Z)로 되돌릴 수 있습니다.`;
    toast(added ? `실제 건물 ${added}동을 불러왔습니다 (브이월드 GIS건물통합정보 · 실제 축척 · 층수·높이·구조 포함).\n3D 보기에서 실제 높이로 보입니다.` : '새로 추가할 건물이 없습니다 (범위 안 건물이 이미 모두 있습니다).', added ? 'success' : 'info', { duration: 7000 });
  } catch (e) {
    toast('실제 건물을 불러오지 못했습니다: ' + e.message, 'error');
  } finally { setLoading(null); }
}

async function autoAlignWithBuildings() {
  if (!realBldgReady()) return;
  const F = getFrame(), T = planTransform();
  if (!S.bgImage || !T) { toast('배치도를 올리고 AI 건물 인식을 먼저 하세요.', 'warn'); return; }
  // 도면 위 AI 인식 건물 (도면 px) — 불러온 실제 건물은 빼고
  const src = [];
  getContourPolys().forEach((p, i) => {
    if (p.length < 6 || ((S.buildingData[i] || {}).source === 'vworld')) return;
    const px = [];
    for (let k = 0; k < p.length; k += 2) { const q = T.inverse({ x: p[k], y: p[k + 1] }); px.push(q.x, q.y); }
    const c = polygonCentroid(px);
    src.push({ x: c.x, y: c.y, area: footprintArea(px), idx: i });
  });
  if (src.length < 5) { toast(`AI 인식 건물이 ${src.length}동입니다. 자동 맞추기는 실제로 있는 건물이 5동 이상 필요합니다.`, 'warn'); return; }
  if (S.plan.refs.length && !confirm(`기준점 ${S.plan.refs.length}개를 지우고 실제 건물로 자동 정합할까요?\n(Ctrl+Z 로 되돌릴 수 있습니다)`)) return;
  setLoading('실제 건물과 도면 건물을 짝 짓는 중…');
  try {
    const real = await fetchRealBuildings(F, realBldgBox(400, 200, false));
    const dst = real.filter(b => b.areaM >= 30).map(b => ({ x: b.c.x, y: b.c.y, area: b.areaM, b }));
    const k = S.plan.knownMpp > 0 ? S.plan.knownMpp : null;
    const m = matchFootprints(src, dst, { scaleRange: k ? [k * 0.92, k * 1.08] : [0.003, 3] });
    if (!m) {
      $('realBldgInfo').textContent = `실제 건물 ${dst.length}동과 비교했지만 확실하게 맞는 배치를 찾지 못했습니다 (맞는 건물 5동 미만).`;
      toast('실제 건물과 맞는 배치를 찾지 못했습니다.\n새로 짓는 건물만 있는 배치도이거나 현장 위치가 멀면 자동으로 맞출 수 없습니다 — 「📍 도면 정합」으로 기준점을 직접 찍으세요.', 'warn', { duration: 9000 });
      return;
    }
    // 짝 → 기준점 (7쌍 이상이면 4번째마다 검증점으로 빼서 정합 오차를 정직하게 잼)
    S.plan.refs = m.pairs.map(({ i, j }, n) => {
      const ll = F.toLatLon(dst[j].x, dst[j].y);
      return { id: newId('g'), px: { x: +src[i].x.toFixed(1), y: +src[i].y.toFixed(1) }, lat: +ll.lat.toFixed(8), lon: +ll.lon.toFixed(8),
               auto: true, check: m.pairs.length >= 7 && n % 4 === 3 ? true : undefined };
    });
    if (!S.plan.alignMethod || S.plan.alignMethod === 'auto') S.plan.alignMethod = k ? 'fixedScale' : 'similarity';   // 건물 중심은 아핀보다 닮음이 안정적
    applyAlignment();
    // 짝 지은 건물 = 이미 있는 건물 → 실제 층수·높이·구조·이름 (사용자가 넣은 값은 유지)
    for (const { i, j } of m.pairs) {
      const idx = src[i].idx, cur = S.buildingData[idx] || {}, add = realBldgData(dst[j].b);
      S.buildingData[idx] = { ...add, ...Object.fromEntries(Object.entries(cur).filter(([, v]) => v != null && v !== '')), source: 'vworld-matched' };
    }
    changed(); renderInspector(); renderModeUI();
    const t = m.transform;
    $('realBldgInfo').textContent = `자동 정합: 도면 건물 ${src.length}동 중 ${m.pairs.length}동이 실제 건물과 맞음 · 1px = ${t.scale.toFixed(4)} m · 회전 ${t.rotation.toFixed(1)}° · 짝 중심 오차 RMS ${m.rms.toFixed(2)} m. 기준점으로 저장했으니 「📍 도면 정합」에서 확인·수정할 수 있습니다.`;
  } catch (e) {
    toast('자동 맞추기에 실패했습니다: ' + e.message, 'error');
  } finally { setLoading(null); }
}
// 2026-11-24 「현장 주변 불러오기」 한 단추: 실제 건물 + (인허가 키가 있으면) 주변 공사 현장
$('realBldgBtn').addEventListener('click', async () => { await importRealBuildings(); if (realBldgReady()) await findPermitSites({ quiet: true }); });
$('autoAlignBtn').addEventListener('click', autoAlignWithBuildings);

// ═══════════════════════════════════════════════
//  하루 안전 기록 (2026-11-22) — 출입 명부 · 경보 기록 · 관리자 확인을 날짜별로.
//  서버 GET /api/projects/{id}/report(report.py) → 미리 보기 · 인쇄(PDF) · CSV(엑셀)
// ═══════════════════════════════════════════════
const RPT = { data: null };
const RPT_SEV = { critical: '긴급', warning: '경고', info: '알림' };
const RPT_WEEK = ['일', '월', '화', '수', '목', '금', '토'];
function rptToday() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function rptDay(s) { const [y, m, d] = s.split('-').map(Number); return `${y}년 ${m}월 ${d}일 (${RPT_WEEK[new Date(y, m - 1, d).getDay()]})`; }
function rptTime(ts) { return ts ? new Date(ts * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }) : ''; }
function rptDur(min) { return min >= 60 ? `${Math.floor(min / 60)}시간 ${min % 60}분` : `${min}분`; }
/** 경보 글 앞의 그림 글자(🚨 ⚠️ …)는 인쇄·엑셀에서 깨지므로 뺀다 */
function rptText(t) { return String(t || '').replace(/^[^\p{L}\p{N}]+/u, ''); }
function rptOut(p) { return p.online_now ? '접속 중' : rptTime(p.last_out); }

async function openReport() {
  if (!S.project.id || !managerKey()) {
    toast('하루 안전 기록은 서버 현장에 남습니다. 「현장 합류」로 서버 현장을 만들거나 여세요.', 'warn', { duration: 6000 });
    return;
  }
  openModal('reportModal');
  await loadReport('');
}

async function loadReport(date) {
  $('reportBody').innerHTML = '<div class="hint">불러오는 중…</div>';
  try {
    const d = await api(`/api/projects/${S.project.id}/report${date ? '?date=' + encodeURIComponent(date) : ''}`);
    RPT.data = d;
    const today = rptToday(), dates = d.dates.includes(d.date) ? d.dates : [d.date, ...d.dates];
    $('reportDate').innerHTML = dates.map(x => `<option value="${x}"${x === d.date ? ' selected' : ''}>${rptDay(x)}${x === today ? ' · 오늘' : ''}</option>`).join('');
    $('reportBody').innerHTML = reportPreview(d);
  } catch (e) {
    RPT.data = null;
    $('reportBody').innerHTML = `<div class="alert warn">기록을 불러오지 못했습니다: ${esc(e.message)}</div>`;
  }
}

function reportPreview(d) {
  const s = d.summary, people = d.attendance;
  if (!people.length && !d.events.length) return '<div class="alert info">이 날은 남은 기록이 없습니다. 근로자가 앱으로 합류하면 출입과 경보가 저절로 남습니다.</div>';
  const kpi = (n, label, cls) => `<div class="${n && cls ? cls : ''}"><b>${n}</b><span>${label}</span></div>`;
  const list = (rows, empty) => rows.length ? rows.join('') : `<div class="rp-empty">${empty}</div>`;
  return `
    <div class="kpis rp-kpis">
      ${kpi(s.people, '출입 인원')}${kpi(s.enter, '위험 진입', 'kpi-danger')}${kpi(s.approach, '접근 경고', 'kpi-warn')}
      ${kpi(s.sos, 'SOS', 'kpi-danger')}${kpi(s.offline, '신호 끊김', 'kpi-warn')}${kpi(s.unacked, '확인 안 함', 'kpi-danger')}
    </div>
    ${s.has_sim ? '<div class="hint">🧪 가상 인원(시연용) 기록이 섞여 있습니다 — 표에 「가상」으로 표시됩니다.</div>' : ''}
    <div class="rp-sec"><b>출입 명부</b> <small>${people.length}명</small></div>
    <div class="rp-list">${list(people.slice(0, 8).map(p => `<div class="rp-row"><span>${p.role === 'operator' ? '🚜' : '👷'} ${esc(p.name)}${p.sim ? ' <em>가상</em>' : ''}</span><span>${rptTime(p.first_in)} ~ ${rptOut(p)}</span><span class="muted">${rptDur(p.minutes)}</span></div>`), '출입 기록 없음')}
      ${people.length > 8 ? `<div class="rp-empty">외 ${people.length - 8}명 — 인쇄·엑셀에 모두 들어갑니다</div>` : ''}</div>
    <div class="rp-cols">
      <div><div class="rp-sec"><b>주의가 필요한 인원</b></div>
        <div class="rp-list">${list(d.risk_people.map(p => `<div class="rp-row"><span>${esc(p.name)}</span><span>${p.enter ? `<b class="t-danger">진입 ${p.enter}</b> ` : ''}접근 ${p.approach}</span></div>`), '없음')}</div></div>
      <div><div class="rp-sec"><b>경보가 자주 난 곳</b></div>
        <div class="rp-list">${list(d.risk_sources.map(r => `<div class="rp-row"><span>${esc(r.source)}</span><span>${r.count}회</span></div>`), '없음')}</div></div>
    </div>
    <div class="hint">경보 ${d.events.length}건 · SOS 평균 확인 ${s.sos_avg_response_s == null ? '-' : s.sos_avg_response_s + '초'} · 출입 시간은 앱 연결 기준입니다.</div>`;
}

function reportHTML(d) {
  const s = d.summary, T = (x) => esc(x == null ? '' : String(x));
  const rows = (arr, cols) => arr.length ? arr.map(r => `<tr>${cols.map(c => `<td>${c(r)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length}" class="empty">기록 없음</td></tr>`;
  const sevCls = (e) => e.severity === 'critical' ? 'crit' : e.severity === 'warning' ? 'warn' : '';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>안전 기록 ${T(d.project.name)} ${T(d.date)}</title><style>
    @page { size: A4; margin: 14mm 12mm; }
    * { box-sizing: border-box; } body { font-family: "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; color: #111; font-size: 10.5pt; margin: 0; }
    h1 { font-size: 17pt; margin: 0 0 2mm; } h2 { font-size: 12pt; margin: 6mm 0 2mm; padding-bottom: 1mm; border-bottom: 1.5px solid #111; }
    .meta { color: #444; font-size: 9.5pt; display: flex; justify-content: space-between; }
    table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #999; padding: 1.6mm 2mm; text-align: left; vertical-align: top; }
    th { background: #eef1f5; font-weight: 700; white-space: nowrap; } td.empty { color: #777; text-align: center; }
    .kpi td { text-align: center; } .kpi b { display: block; font-size: 15pt; } .kpi .bad b { color: #c00; }
    tr.crit td:nth-child(2) { color: #c00; font-weight: 700; } tr.warn td:nth-child(2) { color: #b45309; font-weight: 700; }
    .two { display: flex; gap: 5mm; } .two > div { flex: 1; } .sim { color: #666; font-size: 8.5pt; }
    .sign { margin-top: 8mm; } .sign td { height: 16mm; width: 33%; } .sign th { text-align: center; }
    .note { margin-top: 4mm; color: #555; font-size: 8.5pt; line-height: 1.5; }
    tr { page-break-inside: avoid; }
    @media screen { body { max-width: 210mm; margin: 0 auto; padding: 10mm 8mm; } }
  </style></head><body>
    <h1>안전관리 일일 기록</h1>
    <div class="meta"><span><b>${T(d.project.name)}</b> · ${T(rptDay(d.date))}</span><span>작성 ${T(new Date(d.generated_at * 1000).toLocaleString('ko-KR', { hour12: false }))} · SOC-MAP 자동 기록</span></div>
    <h2>1. 요약</h2>
    <table class="kpi"><tr>
      <td><b>${s.people}</b>출입 인원${s.sim_people ? ` <span class="sim">(+가상 ${s.sim_people})</span>` : ''}</td><td><b>${s.operators}</b>장비 운전원</td>
      <td class="${s.enter ? 'bad' : ''}"><b>${s.enter}</b>위험 구역 진입</td><td><b>${s.approach}</b>위험 구역 접근</td>
      <td class="${s.sos ? 'bad' : ''}"><b>${s.sos}</b>SOS</td><td><b>${s.offline}</b>신호 끊김</td>
      <td class="${s.unacked ? 'bad' : ''}"><b>${s.unacked}</b>확인 안 한 경보</td>
    </tr></table>
    <h2>2. 출입 명부</h2>
    <table><tr><th>번호</th><th>이름</th><th>구분</th><th>장비</th><th>처음 들어옴</th><th>마지막 나감</th><th>머문 시간</th></tr>
      ${rows(d.attendance.map((p, i) => ({ ...p, i: i + 1 })), [r => r.i, r => T(r.name) + (r.sim ? ' <span class="sim">가상</span>' : ''), r => T(r.role_label), r => T(r.equipment || ''), r => rptTime(r.first_in), r => T(rptOut(r)), r => rptDur(r.minutes)])}
    </table>
    <div class="two">
      <div><h2>3. 주의가 필요한 인원</h2><table><tr><th>이름</th><th>진입</th><th>접근</th></tr>
        ${rows(d.risk_people, [r => T(r.name), r => r.enter, r => r.approach])}</table></div>
      <div><h2>4. 경보가 자주 난 곳</h2><table><tr><th>원인</th><th>횟수</th></tr>
        ${rows(d.risk_sources, [r => T(r.source), r => r.count])}</table></div>
    </div>
    <h2>5. 경보 · 조치 기록 (${d.events.length}건)</h2>
    <table><tr><th>시각</th><th>구분</th><th>내용</th><th>관리자 확인</th></tr>
      ${d.events.length ? d.events.map(e => `<tr class="${sevCls(e)}"><td>${rptTime(e.ts)}</td><td>${T(e.kind_label)}</td><td>${T(rptText(e.text))}${e.sim ? ' <span class="sim">가상</span>' : ''}</td><td>${e.needs_ack ? (e.acked ? (e.ack_ts ? '확인 ' + rptTime(e.ack_ts) : '확인') : '<b>미확인</b>') : ''}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">기록 없음</td></tr>'}
    </table>
    <table class="sign"><tr><th>작성자</th><th>관리감독자</th><th>안전관리자</th></tr><tr><td></td><td></td><td></td></tr></table>
    <div class="note">· 출입 시간은 현장 앱 연결 기준입니다(앱을 끄거나 신호가 끊긴 시간은 빠질 수 있음). · 위치는 휴대폰 GPS로 약 3~10 m 오차가 있습니다.
      · 「위험 구역 진입·SOS·신호 끊김」은 관리자 화면에서 확인을 누른 시각이 남습니다.</div>
  </body></html>`;
}

function reportPrint() {
  if (!RPT.data) return;
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(f);
  f.contentDocument.open(); f.contentDocument.write(reportHTML(RPT.data)); f.contentDocument.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); }, 300);
}

function reportCsv(kind) {
  const d = RPT.data;
  if (!d) return;
  const q = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  let head, body;
  if (kind === 'events') {
    head = ['날짜', '시각', '구분', '심각도', '이름', '역할', '원인', '내용', '관리자 확인', '확인 시각', '가상 인원'];
    body = d.events.map(e => [d.date, rptTime(e.ts), e.kind_label, RPT_SEV[e.severity] || e.severity, e.name || '', e.role === 'operator' ? '운전원' : e.role ? '작업자' : '',
      e.source || '', rptText(e.text), e.needs_ack ? (e.acked ? '확인' : '미확인') : '', rptTime(e.ack_ts), e.sim ? '가상' : '']);
  } else {
    head = ['날짜', '이름', '구분', '장비', '처음 들어옴', '마지막 나감', '머문 시간(분)', '접속 횟수', '가상 인원'];
    body = d.attendance.map(p => [d.date, p.name, p.role_label, p.equipment || '', rptTime(p.first_in), rptOut(p), p.minutes, p.sessions, p.sim ? '가상' : '']);
  }
  const csv = '﻿' + [head, ...body].map(r => r.map(q).join(',')).join('\r\n') + '\r\n';   // BOM: 엑셀이 한글을 바로 읽음
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `안전기록_${(d.project.name || '현장').replace(/[\\/:*?"<>|]/g, '_')}_${d.date}_${kind === 'events' ? '경보' : '출입'}.csv`;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

$('reportBtn').addEventListener('click', openReport);
$('reportDate').addEventListener('change', () => loadReport($('reportDate').value));
$('reportPrint').addEventListener('click', reportPrint);
$('reportCsvEvents').addEventListener('click', () => reportCsv('events'));
$('reportCsvPeople').addEventListener('click', () => reportCsv('people'));


// ═══════════════════════════════════════════════
//  2026-11-22 대피 점호 · 기준점 보정 · 작업 일정 (관리자 화면)
// ═══════════════════════════════════════════════
function evacPeople(ev) {
  return (ev.people || []).map(p => { const c = PRJ.clients.get(p.id); return { ...p, online: !!c && c.online !== false }; });
}
function mmss(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function evacHTML() {
  const ev = PRJ.evac;
  if (!ev || PRJ.evacHidden === ev.id) return '';
  const ps = evacPeople(ev), arrived = ps.filter(p => p.state === 'arrived');
  const lost = ps.filter(p => p.state !== 'arrived' && !p.online), moving = ps.filter(p => p.state !== 'arrived' && p.online);
  const pct = ps.length ? Math.round(arrived.length / ps.length * 100) : 0;
  const row = (p, cls) => `<div class="ec-row ${cls}"><span class="flex1">${p.role === 'operator' ? '🚜' : '👷'} ${esc(p.name)}${p.sim ? ' <span class="label-sm">가상</span>' : ''}</span>
      <span class="label-sm">${cls === 'lost' ? '연락 없음' : '이동 중'}</span>
      <button class="icon-btn" data-evac-focus="${esc(p.id)}" title="지도에서 보기">📍</button>
      ${ev.ended ? '' : `<button class="btn btn-xs" data-evac-ok="${esc(p.id)}" title="무전·대면으로 확인했으면">확인</button>`}</div>`;
  return `<div class="evac-card${ev.ended ? ' ended' : ''}">
    <div class="ec-head"><b>${ev.ended ? '🏁 대피 종료' : '🚨 대피 점호'}</b>
      <span class="label-sm">${ev.ended ? `${mmss(ev.ended - ev.start)} 걸림` : `<span data-evac-clock="${ev.start}">${mmss(Date.now() / 1000 - ev.start)}</span> 경과`}</span></div>
    <div class="ec-bar"><span style="width:${pct}%"></span></div>
    <div class="ec-nums"><span class="ok">도착 <b>${arrived.length}</b></span><span>이동 중 <b>${moving.length}</b></span><span class="bad">연락 없음 <b>${lost.length}</b></span><span class="label-sm">/ ${ps.length}명</span></div>
    ${[...lost.map(p => row(p, 'lost')), ...moving.map(p => row(p, 'moving'))].join('')}
    ${ev.ended ? '<button class="btn btn-xs" data-evac-close>닫기</button>'
      : `<button class="btn btn-danger" data-evac-end>${moving.length + lost.length ? '대피 종료 (확인 안 된 인원을 기록에 남김)' : '✅ 전원 도착 — 대피 종료'}</button>`}
  </div>`;
}
function corrHTML() {
  const k = PRJ.corr;
  if (!k || Date.now() / 1000 - k.at > 15) return '';
  const pl = PRJ.places.find(p => p.id === k.place);
  return `<div class="hint corr-hint">📡 기준점 보정 중${pl ? ` (${esc(pl.name)})` : ''} — GPS 오차 동 ${k.dx >= 0 ? '+' : ''}${k.dx.toFixed(1)} m · 남 ${k.dy >= 0 ? '+' : ''}${k.dy.toFixed(1)} m${PRJ.policy.ref_corr === false ? ' · <b>근로자 앱 적용 꺼짐</b>' : ''}</div>`;
}
$('monStatus').addEventListener('click', e => {
  const t = e.target;
  if (t.closest('[data-evac-end]')) {
    const ps = PRJ.evac ? evacPeople(PRJ.evac).filter(p => p.state !== 'arrived') : [];
    if (ps.length && !confirm(`아직 확인되지 않은 인원이 ${ps.length}명 있습니다 (${ps.map(p => p.name).join(', ')}).\n대피를 끝내고 기록에 남길까요?`)) return;
    monSend({ type: 'evac_end' });
  } else if (t.closest('[data-evac-ok]')) {
    const id = t.closest('[data-evac-ok]').dataset.evacOk, p = PRJ.evac && PRJ.evac.people.find(q => q.id === id);
    if (p && confirm(`${p.name} — 무전·대면으로 안전을 확인했나요?`)) monSend({ type: 'evac_safe', id });
  } else if (t.closest('[data-evac-focus]')) {
    const c = PRJ.clients.get(t.closest('[data-evac-focus]').dataset.evacFocus);
    if (c && c.x != null) { setWorkspace('monitor'); centerOn(c.x, c.y); } else toast('이 사람의 위치 정보가 없습니다.', 'warn');
  } else if (t.closest('[data-evac-close]')) { PRJ.evacHidden = PRJ.evac && PRJ.evac.id; renderMonitor(); }
});
setInterval(() => {
  document.querySelectorAll('[data-evac-clock]').forEach(el => { el.textContent = mmss(Date.now() / 1000 - +el.dataset.evacClock); });
}, 1000);

/** 작업 일정이 켜지고 꺼지면 위험도·지도를 다시 그리고 알린다 (20초마다 확인) */
let _schedSig = null;
function scheduleWatch(force) {
  const objs = [...S.markers, ...(S.siteEnvironment.envZones || [])].filter(o => scheduleValid(o.schedule));
  const sig = objs.map(o => (scheduleActive(o.schedule) ? 1 : 0)).join('');
  if (force || (_schedSig !== null && sig !== _schedSig)) {
    if (!force && _schedSig !== null && _schedSig.length === sig.length) {
      objs.forEach((o, i) => {
        if (+_schedSig[i] === +sig[i]) return;
        const name = o.label || (ENV_ZONE_TYPES[o.type] || {}).label || '구역';
        toast(`⏰ ${name} ${+sig[i] ? (o.isEquipment ? '작업 시간 시작' : '켜짐') : (o.isEquipment ? '작업 시간 끝 → 정지·대기' : '꺼짐')} (${scheduleText(o.schedule)})`, +sig[i] ? 'warn' : 'info', { duration: 8000 });
      });
    }
    invalidateRisk(); requestRender();
    if (!force && S.selection && S.selection.kind === 'marker') renderInspector();   // 편집 중(force)에는 다시 그리지 않음 — 입력이 사라짐
  }
  _schedSig = sig;
}
setInterval(() => scheduleWatch(false), 20000);


// ═══════════════════════════════════════════════
//  2026-11-22 건축 인허가 — 주변 공사 현장 찾기 (서버 permits.py · 국토교통부 건축HUB · 브이월드 지적도)
//  허가·착공은 났고 사용승인 전 = 공사 중. 필지 경계로 지도에 표시, 누르면 동별 층수 · 구조
// ═══════════════════════════════════════════════
const PERMIT = { sites: [], sel: null, detail: null, meta: null };
const PERMIT_COLOR = { building: '#f97316', permitted: '#eab308' };
const fmtDay = (d) => (d ? d.replace(/-/g, '.') : '-');
const permitTitle = (s) => s.name || [s.use, s.kind].filter(Boolean).join(' ') || '건축 공사';

async function findPermitSites(opts = {}) {
  if (!realBldgReady()) return;
  let cfg = {};
  try { cfg = await (await fetch(`${BACKEND_URL}/api/permits/config`, { cache: 'no-store' })).json(); } catch (e) { /* noop */ }
  if (!cfg.enabled && opts.quiet) {   // 「현장 주변 불러오기」 — 키가 없으면 건물만, 안내는 한 줄
    $('permitInfo').innerHTML = '<div class="hint">🏗️ 주변 공사 현장(건축 인허가)은 공공데이터포털 키(backend/.env SOCMAP_DATA_GO_KR_KEY)가 있으면 함께 표시됩니다.</div>';
    return;
  }
  if (!cfg.enabled) {
    toast('공공데이터포털 인증키가 없어 건축 인허가를 볼 수 없습니다. 공공데이터포털 → 「국토교통부_건축HUB_건축인허가정보 서비스」 활용신청 → 일반 인증키(Decoding)를 backend/.env 의 SOCMAP_DATA_GO_KR_KEY 에 넣고 서버를 다시 켜세요.', 'warn', { duration: 12000 });
    return;
  }
  const F = getFrame(), E = docExtent(), cx = (E.minX + E.maxX) / 2, cy = (E.minY + E.maxY) / 2;
  // 지적도 조회 한도(약 400 m) 안. 현장 경계가 있으면 경계 + 60 m (공사 현장 바로 옆 필지만)
  const h = hasSiteBoundary() ? Math.min(180, Math.max(E.w, E.h) / 2 - SITE_MARGIN + 60) : 180;
  const a = F.toLatLon(cx - h, cy + h), b = F.toLatLon(cx + h, cy - h);
  const q = `minlat=${Math.min(a.lat, b.lat).toFixed(7)}&minlon=${Math.min(a.lon, b.lon).toFixed(7)}&maxlat=${Math.max(a.lat, b.lat).toFixed(7)}&maxlon=${Math.max(a.lon, b.lon).toFixed(7)}`;
  setLoading('건축 인허가에서 주변 공사 현장을 찾는 중…');
  try {
    const r = await fetch(`${BACKEND_URL}/api/permits/area?${q}`, { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
    PERMIT.sites = d.sites.map(s => ({ ...s, polys: (s.rings || []).map(ring => ring.flatMap(([la, lo]) => { const p = F.toLocal(la, lo); return [p.x, p.y]; })).filter(p => p.length >= 6) }));
    PERMIT.sel = null; PERMIT.detail = null; PERMIT.meta = d;
    renderPermitInfo(d);
    requestRender();
    toast(PERMIT.sites.length ? `주변 공사 현장 ${PERMIT.sites.filter(s => s.status === 'building').length}곳 · 착공 전 ${PERMIT.sites.filter(s => s.status === 'permitted').length}곳을 찾았습니다.` : `주변 약 ${Math.round(h)} m 안에 진행 중인 건축 인허가가 없습니다.`, PERMIT.sites.length ? 'success' : 'info');
  } catch (e) {
    toast('건축 인허가를 불러오지 못했습니다: ' + e.message, 'error', { duration: 8000 });
  } finally { setLoading(null); }
}

function renderPermitInfo(meta) {
  const el = $('permitInfo');
  if (!PERMIT.sites.length) { el.innerHTML = meta ? `<div class="hint">필지 ${meta.parcels}개를 확인했습니다 — 공사 중 · 착공 전 인허가 없음.</div>` : ''; return; }
  el.innerHTML = `<div class="hint">🏗️ 건축 인허가 (국토교통부 건축HUB) · 필지 ${meta ? meta.parcels : ''}개 확인${meta && meta.partial && meta.partial.length ? ' · <b>인허가가 많은 동은 일부만 확인</b>' : ''}</div>
    <div class="list">${PERMIT.sites.map((s, i) => `<div class="list-item permit-item${PERMIT.sel === i ? ' on' : ''}" style="--c:${PERMIT_COLOR[s.status]}" data-permit="${i}">
      <span><b>${s.status === 'building' ? '🏗️ 공사 중' : '📄 착공 전'}</b> ${esc(permitTitle(s))}<br>
      <small class="label-sm">${esc(s.parcel_addr || s.addr || '')} · 허가 ${fmtDay(s.permit_day)}${s.start_day ? ` · 착공 ${fmtDay(s.start_day)}` : s.start_sched ? ` · 착공 예정 ${fmtDay(s.start_sched)}` : ''}${s.tot_area ? ` · 연면적 ${fmt(s.tot_area, 0)} m²` : ''}${s.main_bld_cnt ? ` · ${s.main_bld_cnt}동` : ''}</small></span></div>`).join('')}</div>
    <div id="permitDetail"></div>`;
}

async function openPermit(i) {
  const s = PERMIT.sites[i];
  if (!s) return;
  PERMIT.sel = i; renderPermitInfo(PERMIT.meta);
  if (s.polys[0]) { const c = polygonCentroid(s.polys[0]); centerOn(c.x, c.y); }
  requestRender();
  const box = $('permitDetail');
  box.innerHTML = '<div class="hint">동별 층수를 불러오는 중…</div>';
  try {
    const r = await fetch(`${BACKEND_URL}/api/permits/parcel?pnu=${encodeURIComponent(s.pnu)}`, { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
    const p = d.permits.find(x => x.pk === s.pk) || d.permits[0] || s;
    PERMIT.detail = p;
    const dongs = p.dongs || [];
    box.innerHTML = `<div class="permit-card">
      <b>${esc(permitTitle(p))}</b> <span class="badge" style="background:${PERMIT_COLOR[p.status] || '#64748b'}33;color:${PERMIT_COLOR[p.status] || '#cbd5e1'}">${esc(p.status_label || '')}</span>
      <div class="label-sm">${esc(p.addr || '')}<br>허가 ${fmtDay(p.permit_day)} · 착공 ${fmtDay(p.start_day || p.start_sched)} · 대지 ${p.plat_area ? fmt(p.plat_area, 0) + ' m²' : '-'} · 건축면적 ${p.arch_area ? fmt(p.arch_area, 0) + ' m²' : '-'}${p.hhld ? ` · ${p.hhld}세대` : ''}</div>
      ${dongs.length ? `<table class="permit-dongs"><tr><th>동</th><th>지상</th><th>지하</th><th>구조</th></tr>${dongs.map(x => `<tr><td>${esc(x.name || '-')}</td><td>${x.ground || '-'}</td><td>${x.basement || '-'}</td><td>${esc(x.structure || '-')}</td></tr>`).join('')}</table>` : '<div class="hint">동별 개요가 아직 없습니다.</div>'}
      <div class="row-gap" style="margin-top:6px">
        ${dongs.length ? '<button class="btn btn-xs flex1" data-permit-act="floors" title="이 필지 안에 그린 건물에 층수·지하·구조를 넣음 (이름이 같은 동끼리)">🏢 동별 층수를 건물에</button>' : ''}
        <button class="btn btn-xs flex1" data-permit-act="fence" title="필지 경계를 가설 울타리로 (마지막 변은 출입구로 비워 둠)">🚧 필지 경계를 울타리로</button>
      </div></div>`;
  } catch (e) {
    box.innerHTML = `<div class="alert warn">동별 개요를 불러오지 못했습니다: ${esc(e.message)}</div>`;
  }
}

/** 공공 자료의 구조 이름 → 앱 구조 형식 (철골 → 철골조, 철근콘크리트 + 공동주택 → 벽식, 그 밖 콘크리트 → 라멘조) */
function permitStructure(strct, use) {
  const s = String(strct || '');
  if (/철골/.test(s) && !/철근/.test(s)) return 'steel';
  if (/콘크리트/.test(s)) return /공동주택|아파트/.test(String(use || '')) ? 'wall' : 'frame';
  return null;
}

/** 이 필지 안에 그린 건물(무게중심이 필지 안)에 동별 층수 적용 — 이름이 같은 동끼리, 동이 하나뿐이거나 모든 동의 층수가 같으면 모두에 */
function applyPermitFloors() {
  const s = PERMIT.sites[PERMIT.sel], p = PERMIT.detail;
  if (!s || !p || !(p.dongs || []).length) return;
  const polys = getContourPolys(), inside = [];
  polys.forEach((poly, i) => { const c = polygonCentroid(poly); if (s.polys.some(pp => isPointInPolygon(c.x, c.y, pp))) inside.push(i); });
  if (!inside.length) { toast('이 필지 안에 그린 건물이 없습니다. 먼저 건물을 그리거나 AI로 따세요.', 'warn'); return; }
  const norm = (x) => String(x || '').replace(/\s/g, '');
  const same = p.dongs.every(d => d.ground === p.dongs[0].ground && d.basement === p.dongs[0].basement);
  let n = 0;
  const skipped = [];
  for (const i of inside) {
    const bd = S.buildingData[i] || (S.buildingData[i] = {});
    const dong = p.dongs.find(d => d.name && norm(d.name) === norm(bd.name)) || (p.dongs.length === 1 || same ? p.dongs[0] : null);
    if (!dong || !dong.ground) { skipped.push(bd.name || `건물 #${i + 1}`); continue; }
    bd.floors = dong.ground;
    if (dong.basement) bd.basements = Math.min(8, dong.basement); else delete bd.basements;
    const st = permitStructure(dong.structure, dong.use || p.use);
    if (st) bd.structure = st;
    if (!bd.name && dong.name && p.dongs.length === 1) bd.name = dong.name;
    if (p.status === 'building' && !bd.stage) bd.stage = 'frame';
    n++;
  }
  changed(); renderInspector(); requestRender();
  toast(n ? `건물 ${n}개에 인허가 층수를 넣었습니다${skipped.length ? ` · 못 맞춘 건물: ${skipped.join(', ')} (건물 이름을 「101동」처럼 동 이름과 같게)` : ''} (Ctrl+Z 되돌리기)`
    : `이름이 같은 동을 찾지 못했습니다. 건물 이름을 ${p.dongs.map(d => d.name).filter(Boolean).slice(0, 3).join('·')} 처럼 맞춰 주세요.`, n ? 'success' : 'warn', { duration: 8000 });
}

/** 필지 경계 → 가설 울타리 (닫지 않음: 마지막 변 = 출입구 — 닫으면 안쪽이 통행 금지 구역이 됨) */
function permitFence() {
  const s = PERMIT.sites[PERMIT.sel];
  if (!s || !s.polys[0]) return;
  let pts = s.polys[0].slice();
  if (Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.5) pts = pts.slice(0, -2);   // 닫는 점 빼기
  S.fences = [...S.fences, { points: pts, width: S.settings.fenceWidth }];
  changed(); renderModeUI(); requestRender();
  toast('필지 경계를 가설 울타리로 넣었습니다. 마지막 변은 출입구로 비워 두었습니다 — 「울타리」 도구로 고칠 수 있습니다. (Ctrl+Z 되돌리기)', 'success', { duration: 7000 });
}

function drawPermitLayer(ctx, s) {
  if (!PERMIT.sites.length) return;
  const px = (n) => n / s;
  PERMIT.sites.forEach((site, i) => {
    const col = PERMIT_COLOR[site.status] || '#94a3b8', on = PERMIT.sel === i;
    for (const p of site.polys) {
      ctx.beginPath(); ctx.moveTo(p[0], p[1]);
      for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
      ctx.closePath();
      ctx.fillStyle = col + (on ? '33' : '1a'); ctx.fill();
      ctx.setLineDash([px(10), px(6)]); ctx.strokeStyle = col; ctx.lineWidth = px(on ? 3.5 : 2); ctx.stroke(); ctx.setLineDash([]);
    }
    if (site.polys[0]) {
      const c = polygonCentroid(site.polys[0]);
      label(`${site.status === 'building' ? '🏗️ 공사 중' : '📄 착공 전'} · ${permitTitle(site)}`, c.x, c.y - px(26), px(11), col);   // 건물 이름 글자와 안 겹치게 위로
    }
  });
}

$('permitInfo').addEventListener('click', e => {
  const act = e.target.closest('[data-permit-act]');
  if (act) { if (act.dataset.permitAct === 'floors') applyPermitFloors(); else permitFence(); return; }
  const it = e.target.closest('[data-permit]');
  if (it) openPermit(+it.dataset.permit);
});
