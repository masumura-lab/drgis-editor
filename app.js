import * as core from './core.js';

const DEFAULT_OWNER = 'masumura-lab';
const API = 'https://api.github.com';
const $ = id => document.getElementById(id);

const state = {
  owner: null, repo: null, branch: null,
  meta: null, table: null, labelCol: null,
  fields: [], format: null, fileSha: null,
  origRows: [], rows: [],
  selected: null,      // 選択中の行（オブジェクト参照）
  addMode: false,
  digits: 7,
};

// ---------- GitHub ----------

// ---------- ログイン ----------
// 「GitHubでログイン」：研究室の GitHub App で承認し、さくらの中継（auth/*.php）でトークンを受け取る。
// トークンは8時間で切れるので、refresh token（6か月）で自動更新する。
// アクセスキー（fine-grained PAT）を貼る方法も上級者向けに残す。
const AUTH_BASE = 'https://masumura-lab.jp/dr_gis/drgis-auth';

function authStore() { return sessionStorage.getItem('drgis-token') ? sessionStorage : localStorage; }
function token() { return sessionStorage.getItem('drgis-token') || localStorage.getItem('drgis-token') || ''; }
function authInfo() { try { return JSON.parse(authStore().getItem('drgis-auth') || 'null'); } catch { return null; } }
function clearAuth() {
  for (const st of [localStorage, sessionStorage]) { st.removeItem('drgis-token'); st.removeItem('drgis-auth'); }
}
function saveAuth(t, remember) {
  clearAuth();
  const st = remember ? localStorage : sessionStorage;
  st.setItem('drgis-token', t.access_token);
  if (t.refresh_token) {
    const now = Date.now();
    st.setItem('drgis-auth', JSON.stringify({
      via: 'app', refresh: t.refresh_token,
      exp: t.expires_in ? now + t.expires_in * 1000 : null,
      rexp: t.refresh_token_expires_in ? now + t.refresh_token_expires_in * 1000 : null,
    }));
  }
}

let refreshing = null;
async function refreshToken() {
  const info = authInfo();
  if (!info?.refresh) return false;
  if (!refreshing) refreshing = (async () => {
    try {
      const res = await fetch(`${AUTH_BASE}/refresh.php`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: info.refresh }),
      });
      const t = await res.json();
      if (!res.ok || !t.access_token) { clearAuth(); return false; }
      saveAuth(t, authStore() === localStorage);
      return true;
    } catch { return false; } finally { refreshing = null; }
  })();
  return refreshing;
}

// 期限の5分前になったら先に更新する
async function freshToken() {
  const info = authInfo();
  if (info?.exp && Date.now() > info.exp - 5 * 60 * 1000) await refreshToken();
  return token();
}

function startAppLogin() {
  // 未送信の変更があるときは、ページを離れる前にブラウザが確認する（beforeunload）
  const a = new Uint8Array(24); crypto.getRandomValues(a);
  const st = [...a].map(b => b.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem('drgis-auth-state', st);
  sessionStorage.setItem('drgis-auth-remember', $('token-remember').checked ? '1' : '');
  const ret = location.href.replace(/#.*$/, '');
  location.href = `${AUTH_BASE}/login.php?` + new URLSearchParams({ state: st, return: ret });
}

// GitHub から戻ってきたとき（URL の #drgis-auth=...）にトークンを受け取る
function receiveAppLogin() {
  const m = location.hash.match(/drgis-auth=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  history.replaceState(null, '', location.href.replace(/#.*$/, ''));
  let t;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
  } catch { return 'ログインの結果を読み取れませんでした。もう一度お試しください。'; }
  const st = sessionStorage.getItem('drgis-auth-state');
  const remember = sessionStorage.getItem('drgis-auth-remember') === '1';
  sessionStorage.removeItem('drgis-auth-state'); sessionStorage.removeItem('drgis-auth-remember');
  if (!st || t.state !== st) return 'ログインを確認できませんでした（別の画面から始めた可能性があります）。もう一度お試しください。';
  if (t.error) return t.error === 'access_denied' ? 'ログインを取りやめました。' : `ログインできませんでした（${t.error_description || t.error}）。`;
  if (!t.access_token) return 'ログインできませんでした。もう一度お試しください。';
  saveAuth(t, remember);
  return '';
}

async function gh(path, opts = {}, retried = false) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) };
  const tk = await freshToken();
  if (tk) headers.Authorization = `Bearer ${tk}`;
  const res = await fetch(path.startsWith('http') ? path : API + path, { cache: 'no-store', ...opts, headers });
  if (res.status === 401 && !retried && authInfo()?.refresh && await refreshToken()) return gh(path, opts, true);
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch {}
    const err = new Error(`GitHub ${res.status}: ${msg}`); err.status = res.status; throw err;
  }
  if (res.status === 204) return null;
  return opts.raw ? res.text() : res.json();
}

const repoPath = () => `/repos/${state.owner}/${state.repo}`;
const enc = p => p.split('/').map(encodeURIComponent).join('/');

async function getFile(path, ref, repoName = state.repo, owner = state.owner) {
  // 同じURLに Accept だけ変えて2回取ると、ブラウザのキャッシュが JSON を返すことがあるため、
  // JSON の content（base64）を使い、1MBを超えて空のときだけ raw を取り直す
  const q = `/repos/${owner}/${repoName}/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`;
  const info = await gh(q);
  let text;
  if (info.encoding === 'base64' && info.content) {
    const bin = atob(info.content.replace(/\n/g, ''));
    text = new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  } else {
    text = await gh(q + '&raw=1', { raw: true, headers: { Accept: 'application/vnd.github.raw+json' } });
  }
  return { sha: info.sha, text };
}

function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---------- 読み込み ----------

function status(html, kind = '') {
  const box = $('status-box');
  box.className = 'box ' + kind;
  box.innerHTML = html;
}

async function load(repoArg, tableId) {
  const [owner, repo] = repoArg.includes('/') ? repoArg.split('/') : [DEFAULT_OWNER, repoArg];
  Object.assign(state, { owner, repo, selected: null, addMode: false, sort: null });
  ensureRepoOption(owner === DEFAULT_OWNER ? repo : `${owner}/${repo}`);
  status(`${owner}/${repo} を読み込んでいます…`);
  try {
    const info = await gh(repoPath());
    state.branch = info.default_branch;
    state.canPush = !!info.permissions?.push;
    const metaFile = await getFile('metadata.yml', state.branch);
    state.meta = jsyaml.load(metaFile.text);
    const tables = core.editableTables(state.meta);
    if (!tables.length) throw new Error('metadata.yml に、緯度経度の列（lat_column / lon_column）を持つ表がありません。');
    const sel = $('table-select');
    sel.innerHTML = tables.map(t => `<option value="${t.id}">${t.title || t.id}</option>`).join('');
    sel.hidden = tables.length < 2;
    state.table = tables.find(t => t.id === tableId) || tables[0];
    sel.value = state.table.id;

    const csv = await getFile(state.table.path, state.branch);
    const parsed = core.parseCsv(Papa, csv.text);
    state.fileSha = csv.sha;
    state.fields = parsed.fields;
    state.format = parsed.format;
    state.origRows = parsed.rows;
    state.rows = parsed.rows.map(r => ({ ...r }));
    state.digits = core.coordDigits(parsed.rows, state.table.lat_column);
    state.labelCol = ['name', 'title', 'label'].find(c => parsed.fields.includes(c)) || null;
    setupLabelSelect();

    const params = new URLSearchParams({ repo: owner === DEFAULT_OWNER ? repo : `${owner}/${repo}` });
    if (tables.length > 1) params.set('table', state.table.id);
    history.replaceState(null, '', '?' + params);
    document.title = `${state.meta.title?.ja || repo} - 編集`;

    status(`<strong>${esc(state.meta.title?.ja || repo)}</strong><br>
      <a href="https://github.com/${owner}/${repo}/blob/${state.branch}/${state.table.path}" target="_blank" rel="noopener">${esc(state.table.path)}</a>
      ・${state.rows.length}件${state.canPush ? '' : '<br><span class="warn">いまは閲覧のみです。変更を送るには、右上の「ログイン」から設定してください。</span>'}`);
    $('tools').hidden = false;
    $('pr-title').value = '';
    refresh(true);
  } catch (e) {
    console.error(e);
    status(`読み込めませんでした：${esc(e.message)}`, 'error');
  }
}

// ---------- 地図 ----------

const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';
const BASEMAPS = [
  { id: 'gsi-std', label: '地理院地図（標準）', tiles: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', maxzoom: 18, attribution: GSI_ATTR },
  { id: 'gsi-pale', label: '地理院地図（淡色）', tiles: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', maxzoom: 18, attribution: GSI_ATTR },
  { id: 'gsi-photo', label: '航空写真（地理院・全国最新写真）', tiles: 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', maxzoom: 18, attribution: GSI_ATTR },
  { id: 'osm', label: 'OpenStreetMap', tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxzoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>' },
];
const savedBase = localStorage.getItem('drgis-basemap');
const startBase = BASEMAPS.some(b => b.id === savedBase) ? savedBase : 'gsi-pale';

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sources: Object.fromEntries(BASEMAPS.map(b => [b.id, { type: 'raster', tileSize: 256, maxzoom: b.maxzoom, tiles: [b.tiles], attribution: b.attribution }])),
    layers: BASEMAPS.map(b => ({ id: b.id, type: 'raster', source: b.id, layout: { visibility: b.id === startBase ? 'visible' : 'none' } })),
  },
  center: [137.5, 36.5], zoom: 5, hash: false,
});
window.drgisMap = map;   // デバッグ用
map.addControl(new maplibregl.NavigationControl(), 'top-left');
map.addControl(new maplibregl.ScaleControl(), 'bottom-left');

const PEGMAN = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="4.5" r="2.5" fill="currentColor"/><path d="M8.5 9.5c0-1.1.9-2 2-2h3c1.1 0 2 .9 2 2V15h-1.8v7h-3.4v-7H8.5z" fill="currentColor"/></svg>';

const LAYERS_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3 2 8.5l10 5.5 10-5.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m2 12.5 10 5.5 10-5.5M2 16.5 12 22l10-5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

// 右上の設定（背景地図・ラベル）。ふだんはアイコンだけにして、押したときだけ開く
class MapPanel {
  onAdd() {
    const div = document.createElement('div');
    div.className = 'maplibregl-ctrl map-tools';
    div.innerHTML = `
      <button type="button" class="icon-btn" id="panel-btn" aria-expanded="false" aria-controls="map-panel" title="背景地図とラベル">${LAYERS_ICON}</button>
      <div class="map-panel" id="map-panel" hidden>
        <label><span>背景地図</span><select id="basemap-select" class="select">${BASEMAPS.map(b => `<option value="${b.id}">${b.label}</option>`).join('')}</select></label>
        <label><span>ラベル</span><select id="label-select" class="select"></select></label>
      </div>
      <button type="button" class="icon-btn" id="sv-mode-btn" aria-pressed="false" title="ストリートビュー：押してから地図をクリックすると、その場所のストリートビューを開きます">${PEGMAN}</button>`;
    const panel = div.querySelector('#map-panel'), btn = div.querySelector('#panel-btn');
    const setOpen = open => { panel.hidden = !open; btn.setAttribute('aria-expanded', open); btn.classList.toggle('active', open); };
    btn.onclick = e => { e.stopPropagation(); setOpen(panel.hidden); };
    // パネルの外を押したら閉じる
    document.addEventListener('pointerdown', e => { if (!panel.hidden && !div.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) setOpen(false); });
    const sel = div.querySelector('#basemap-select');
    sel.value = startBase;
    sel.onchange = () => {
      for (const b of BASEMAPS) map.setLayoutProperty(b.id, 'visibility', b.id === sel.value ? 'visible' : 'none');
      localStorage.setItem('drgis-basemap', sel.value);
    };
    div.querySelector('#label-select').onchange = e => {
      state.mapLabel = e.target.value;
      if (state.table) localStorage.setItem(`drgis-label:${state.repo}:${state.table.id}`, state.mapLabel);
      drawPoints();
    };
    div.querySelector('#sv-mode-btn').onclick = () => setSvMode(!state.svMode);
    return div;
  }
  onRemove() {}
}
map.addControl(new MapPanel(), 'top-right');

function svUrl(lat, lon) {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${Number(lat).toFixed(6)},${Number(lon).toFixed(6)}`;
}

function setSvMode(on) {
  state.svMode = on;
  if (on && state.addMode) setAddMode(false);
  const b = $('sv-mode-btn');
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', on);
  b.title = on ? '地図をクリックすると、その場所のストリートビューを開きます（Escで中止）' : 'ストリートビュー：押してから地図をクリックすると、その場所のストリートビューを開きます';
  map.getCanvas().style.cursor = on ? 'crosshair' : '';
}

function setupLabelSelect() {
  const t = state.table;
  const fill = f => state.origRows.filter(r => r[f] !== '').length;
  const cands = ['name', 'title', 'label', 'district', 'address'].filter(f => state.fields.includes(f));
  const best = cands.sort((a, b) => fill(b) - fill(a))[0];
  const saved = localStorage.getItem(`drgis-label:${state.repo}:${t.id}`);
  const colMeta = new Map((t.columns || []).map(c => [c.name, c]));
  const short = d => (d || '').split(/[（(。]/)[0];
  const opts = [['', 'なし'], ['@key', 'ID'], ...state.fields.filter(f => !t.key.includes(f))
    .map(f => [f, short(colMeta.get(f)?.description) ? `${short(colMeta.get(f).description)}（${f}）` : f])];
  const sel = $('label-select');
  sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  state.mapLabel = saved !== null && opts.some(([v]) => v === saved) ? saved : (best || '@key');
  sel.value = state.mapLabel;
}

function mapLabel(r) {
  if (!state.mapLabel) return '';
  return labelText(state.mapLabel === '@key' ? core.rowKey(r, state.table.key) : r[state.mapLabel] || '');
}

/** 地図のラベル用に文字を整える。全角英数・記号（（）２など）は字形ファイルがなく、
    1つでも含むと同じタイルのラベルがまとめて消えるため、半角に直し、それでも描けない文字は除く */
function labelText(s) {
  return [...String(s).normalize('NFKC')].filter(ch => {
    const c = ch.codePointAt(0);
    return c <= 0xff || (c >= 0x3000 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || c >= 0x20000;
  }).join('').trim();
}

const mapReady = new Promise(r => map.on('load', r));
mapReady.then(() => {
  map.addSource('points', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'points', type: 'circle', source: 'points',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 4, 14, 8],
      'circle-color': ['match', ['get', '_state'], 'added', '#197a4b', 'changed', '#c74700', '#0031d8'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
    },
  });
  map.addLayer({
    id: 'labels', type: 'symbol', source: 'points', minzoom: 11,
    layout: {
      'text-field': ['get', '_label'], 'text-font': ['Open Sans Semibold'], 'text-size': 12, 'text-max-width': 12,
      // 重なるときは上下左右に逃がす
      'text-variable-anchor': ['top', 'bottom', 'right', 'left'], 'text-radial-offset': 0.9, 'text-justify': 'auto',
    },
    paint: { 'text-color': '#1a1a1a', 'text-halo-color': '#fff', 'text-halo-width': 1.6 },
  });
  map.on('click', 'points', e => {
    if (state.addMode || state.svMode) return;
    const i = e.features[0].properties._i;
    select(state.rows[i]);
  });
  map.on('mouseenter', 'points', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'points', () => { map.getCanvas().style.cursor = (state.addMode || state.svMode) ? 'crosshair' : ''; });
  map.on('click', e => {
    if (state.svMode) { window.open(svUrl(e.lngLat.lat, e.lngLat.lng), '_blank', 'noopener'); setSvMode(false); return; }
    if (state.addMode) addPoint(e.lngLat);
  });
});

let marker = null;

function rowState(r, origByKey) {
  const o = origByKey.get(core.rowKey(r, state.table.key));
  if (!o) return 'added';
  return state.fields.some(f => (o[f] ?? '') !== (r[f] ?? '')) ? 'changed' : '';
}

async function drawPoints(fit) {
  await mapReady;
  const t = state.table;
  const origByKey = new Map(state.origRows.map(r => [core.rowKey(r, t.key), r]));
  const features = [];
  state.rows.forEach((r, i) => {
    const lat = Number(r[t.lat_column]), lon = Number(r[t.lon_column]);
    if (r[t.lat_column] === '' || !isFinite(lat) || !isFinite(lon)) return;
    features.push({
      type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { _i: i, _state: rowState(r, origByKey), _label: mapLabel(r) },
    });
  });
  map.getSource('points').setData({ type: 'FeatureCollection', features });
  if (fit && features.length) {
    const b = new maplibregl.LngLatBounds();
    features.forEach(f => b.extend(f.geometry.coordinates));
    map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 0 });
  }
}

// ---------- 一覧 ----------

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const t = state.table;
  const origByKey = new Map(state.origRows.map(r => [core.rowKey(r, t.key), r]));
  const items = state.rows
    .filter(r => !q || state.fields.some(f => String(r[f]).toLowerCase().includes(q)))
    .slice(0, 300)
    .map(r => {
      const st = rowState(r, origByKey);
      const li = document.createElement('li');
      li.className = (st ? 'st-' + st : '') + (r === state.selected ? ' sel' : '');
      li.innerHTML = `<code>${esc(core.rowKey(r, t.key))}</code> ${esc((state.labelCol && r[state.labelCol]) || r.district || r.address || '')}`;
      li.onclick = () => select(r, true);
      return li;
    });
  $('list').replaceChildren(...items);
}

// ---------- 属性の編集 ----------

function select(row, fly) {
  state.selected = row;
  const t = state.table;
  if (marker) { marker.remove(); marker = null; }
  if (!row) { $('editor').hidden = true; renderList(); renderTable(); return; }

  $('editor').hidden = false;
  const sub = (state.labelCol && row[state.labelCol]) || row.district || row.address || '';
  $('editor-title').textContent = core.rowKey(row, t.key) + (sub ? ' ' + sub : '');
  buildForm(row);

  const lat = Number(row[t.lat_column]), lon = Number(row[t.lon_column]);
  if (isFinite(lat) && isFinite(lon) && row[t.lat_column] !== '') {
    marker = new maplibregl.Marker({ draggable: true, color: '#ec0000' }).setLngLat([lon, lat]).addTo(map);
    let prev = null;
    marker.on('dragstart', () => { prev = coordsOf(row); });
    marker.on('dragend', () => {
      const p = marker.getLngLat();
      setCoords(row, p.lat, p.lng, prev);
    });
    if (fly) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 16) });
  }
  updateLinks(row);
  renderList();
  renderTable(true);
}

/** ストリートビュー（Google Maps URLs、APIキー不要）と地理院地図へのリンク */
function updateLinks(row) {
  const t = state.table;
  const lat = Number(row[t.lat_column]), lon = Number(row[t.lon_column]);
  const ok = row[t.lat_column] !== '' && isFinite(lat) && isFinite(lon);
  $('sv-link').hidden = $('gsi-link').hidden = !ok;
  if (!ok) return;
  $('sv-link').href = svUrl(lat, lon);
  $('gsi-link').href = `https://maps.gsi.go.jp/#17/${lat.toFixed(6)}/${lon.toFixed(6)}/`;
}

function setCoords(row, lat, lon, prev) {
  const t = state.table;
  // 同じ位置にある他の行（同じ敷地の団地など）も一緒に動かすか確かめる
  let targets = [row];
  if (prev && prev.lat !== '') {
    const sib = state.rows.filter(r => r !== row && r[t.lat_column] === prev.lat && r[t.lon_column] === prev.lon);
    if (sib.length && confirm(`同じ位置に ${sib.map(r => core.rowKey(r, t.key)).join('、')} もあります。一緒に動かしますか？`)) targets = targets.concat(sib);
  }
  for (const r of targets) {
    r[t.lat_column] = lat.toFixed(state.digits);
    r[t.lon_column] = lon.toFixed(state.digits);
    if (state.fields.includes('map_url')) {
      const u = core.updateGsiUrl(r.map_url, r[t.lat_column], r[t.lon_column]);
      if (u) r.map_url = u;
    }
  }
  buildForm(row);
  updateLinks(row);
  refresh();
}

const coordsOf = row => ({ lat: row[state.table.lat_column], lon: row[state.table.lon_column] });

function buildForm(row) {
  const t = state.table;
  const colMeta = new Map((t.columns || []).map(c => [c.name, c]));
  const isNew = !state.origRows.some(o => core.rowKey(o, t.key) === core.rowKey(row, t.key));
  const orig = state.origRows.find(o => core.rowKey(o, t.key) === core.rowKey(row, t.key));
  const form = $('attr-form');
  form.replaceChildren();
  for (const f of state.fields) {
    const c = colMeta.get(f) || { name: f, type: 'string' };
    const label = document.createElement('label');
    const changed = orig && (orig[f] ?? '') !== (row[f] ?? '');
    label.className = changed ? 'changed' : '';
    label.innerHTML = `<span class="name">${esc(f)}${c.unit ? `（${esc(c.unit)}）` : ''}</span><span class="desc">${esc(c.description || '')}</span>`;
    const multiline = (row[f] || '').length > 60 || /note|description/.test(f);
    const input = document.createElement(multiline ? 'textarea' : 'input');
    if (multiline) input.rows = 2;
    else input.type = c.type === 'date' ? 'date' : 'text';
    if (['integer', 'number'].includes(c.type)) input.inputMode = 'decimal';
    input.value = row[f] ?? '';
    if (t.key.includes(f) && !isNew) { input.readOnly = true; input.title = '既存の点のIDは変更できません'; }
    const opts = suggestions(f);
    if (opts) {
      const dl = document.createElement('datalist');
      dl.id = 'dl-' + f;
      dl.innerHTML = opts.map(v => `<option value="${esc(v)}">`).join('');
      label.append(dl);
      input.setAttribute('list', dl.id);
    }
    const err = document.createElement('span');
    err.className = 'err';
    const check = () => { err.textContent = core.checkValue(c, input.value) || ''; };
    input.addEventListener('input', () => {
      const oldKey = core.rowKey(row, t.key);
      row[f] = input.value.trim();
      check();
      label.classList.toggle('changed', !!orig && (orig[f] ?? '') !== row[f]);
      if (oldKey !== core.rowKey(row, t.key)) $('editor-title').textContent = core.rowKey(row, t.key);
      if (f !== t.lat_column && f !== t.lon_column) scheduleRefresh();
    });
    if (f === t.lat_column || f === t.lon_column) {
      let prev = coordsOf(row);
      input.addEventListener('focus', () => { prev = coordsOf(row); });
      input.addEventListener('change', () => {
        const lat = Number(row[t.lat_column]), lon = Number(row[t.lon_column]);
        if (row[t.lat_column] !== '' && row[t.lon_column] !== '' && isFinite(lat) && isFinite(lon)) {
          setCoords(row, lat, lon, prev); select(row);
        } else refresh();
      });
    }
    check();
    label.append(input, err);
    form.append(label);
  }
}

/** 値の種類が少ない列（状態・種別など）は候補を出す */
function suggestions(f) {
  if (state.table.key.includes(f) || /url|date|^lat|^lon|note/.test(f)) return null;
  const vals = new Set(state.origRows.map(r => r[f]).filter(v => v !== ''));
  if (vals.size === 0 || vals.size > 15 || vals.size * 2 > state.origRows.length) return null;
  return [...vals].sort();
}

// ---------- 追加・削除・取り消し ----------

function setAddMode(on) {
  state.addMode = on;
  if (on && state.svMode) setSvMode(false);
  $('add-btn').classList.toggle('active', on);
  $('add-btn').textContent = on ? '地図をクリックして位置を指定（Escで中止）' : '＋ 点を追加';
  map.getCanvas().style.cursor = on ? 'crosshair' : '';
}

function addPoint(lngLat) {
  const t = state.table;
  const row = Object.fromEntries(state.fields.map(f => [f, '']));
  Object.assign(row, core.constantValues(state.origRows, state.fields, [...t.key, t.lat_column, t.lon_column]));
  if (t.key.length === 1) row[t.key[0]] = core.nextId(state.rows, t.key[0]);
  if (state.fields.includes('map_url')) {
    const sample = state.origRows.find(r => core.updateGsiUrl(r.map_url, 0, 0));
    if (sample) row.map_url = sample.map_url;
  }
  state.rows.push(row);
  setAddMode(false);
  setCoords(row, lngLat.lat, lngLat.lng);
  select(row);
}

function deleteSelected() {
  const row = state.selected;
  if (!row) return;
  const i = state.rows.indexOf(row);
  if (i >= 0) state.rows.splice(i, 1);
  select(null);
  refresh();
}

function revertRow(key) {
  const t = state.table;
  const orig = state.origRows.find(o => core.rowKey(o, t.key) === key);
  const i = state.rows.findIndex(r => core.rowKey(r, t.key) === key);
  if (orig && i >= 0) state.rows[i] = { ...orig };
  else if (orig) {
    // 削除の取り消し：元の並び順の位置に戻す
    const origIdx = state.origRows.indexOf(orig);
    const after = state.rows.findIndex(r => {
      const o = state.origRows.findIndex(x => core.rowKey(x, t.key) === core.rowKey(r, t.key));
      return o > origIdx;
    });
    state.rows.splice(after < 0 ? state.rows.length : after, 0, { ...orig });
  } else if (i >= 0) state.rows.splice(i, 1);
  const sel = state.rows.find(r => core.rowKey(r, t.key) === key);
  select(state.selected && core.rowKey(state.selected, t.key) === key ? sel || null : state.selected);
  refresh();
}

// ---------- 変更点とPR ----------

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh(), 300);
}


function refresh(fit = false) {
  drawPoints(fit);
  renderList();
  renderTable();
  const t = state.table;
  const diff = core.diffRows(state.origRows, state.rows, t.key, state.fields);
  $('changes').hidden = diff.count === 0;
  $('change-count').textContent = `（${diff.count}件）`;
  const label = r => (state.labelCol && r[state.labelCol]) ? ' ' + r[state.labelCol] : '';
  const item = (kind, cls, d, detail) => {
    const div = document.createElement('div');
    div.className = 'chg ' + cls;
    div.innerHTML = `<span class="tag">${kind}</span> <a href="#"><code>${esc(d.key)}</code>${esc(label(d.row))}</a>
      <button type="button" class="link">取り消す</button>${detail || ''}`;
    div.querySelector('a').onclick = ev => {
      ev.preventDefault();
      const r = state.rows.find(x => core.rowKey(x, t.key) === d.key);
      if (r) select(r, true);
    };
    div.querySelector('button').onclick = () => revertRow(d.key);
    return div;
  };
  const nodes = [
    ...diff.added.map(d => item('追加', 'added', d)),
    ...diff.deleted.map(d => item('削除', 'deleted', d)),
    ...diff.changed.map(d => item('変更', 'changed', d,
      '<ul>' + d.cols.map(c => `<li>${esc(c.name)}: <del>${esc(c.before) || '（空欄）'}</del> → <ins>${esc(c.after) || '（空欄）'}</ins></li>`).join('') + '</ul>')),
  ];
  $('change-list').replaceChildren(...nodes);
  const errors = core.validate(t, state.rows);
  $('errors').innerHTML = errors.length
    ? `<p class="error">送信する前に直してほしい箇所があります（${errors.length}件）</p><ul class="error">${errors.slice(0, 20).map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
  $('pr-btn').disabled = errors.length > 0 || diff.count === 0;
  if (!$('pr-title').dataset.touched) $('pr-title').value = defaultTitle(diff);
  return diff;
}

function defaultTitle(diff) {
  const parts = [];
  if (diff.added.length) parts.push(`追加${diff.added.length}`);
  if (diff.changed.length) parts.push(`変更${diff.changed.length}`);
  if (diff.deleted.length) parts.push(`削除${diff.deleted.length}`);
  return `${state.table.title || state.table.id}を地図エディタで更新（${parts.join('・')}）`;
}

async function createPr() {
  const t = state.table;
  const diff = core.diffRows(state.origRows, state.rows, t.key, state.fields);
  if (!token()) { openToken(); return; }
  const btn = $('pr-btn');
  btn.disabled = true;
  const step = msg => { btn.textContent = msg; };
  try {
    step('送信の準備をしています…');
    const user = await gh('/user');
    const base = await gh(`${repoPath()}/git/ref/heads/${encodeURIComponent(state.branch)}`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
    const branch = `edit/${stamp}-${user.login}`.toLowerCase();
    step('送信しています（1/3）…');
    await gh(`${repoPath()}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: base.object.sha }) });
    step('送信しています（2/3）…');
    const content = core.serializeCsv(Papa, state.fields, state.rows, state.format);
    const title = $('pr-title').value.trim() || defaultTitle(diff);
    try {
      await gh(`${repoPath()}/contents/${enc(t.path)}`, {
        method: 'PUT',
        body: JSON.stringify({ message: title, content: toBase64(content), sha: state.fileSha, branch }),
      });
    } catch (e) {
      if (e.status === 409 || e.status === 422) {
        await gh(`${repoPath()}/git/refs/heads/${enc(branch)}`, { method: 'DELETE' }).catch(() => {});
        throw new Error('編集を始めた後に、ほかの人がデータを更新しました。いまの変更を控えてから、データセットを選び直してください。');
      }
      throw e;
    }
    step('送信しています（3/3）…');
    const note = $('pr-note').value.trim();
    const body = [
      note,
      `地図エディタで \`${t.path}\` を編集しました（編集者: @${user.login}）。`,
      '',
      core.diffMarkdown(diff, t, state.labelCol),
      '---',
      '_[災害復興GISデータ エディタ](' + location.origin + location.pathname + ')で作成_',
    ].filter((x, i) => i > 0 || x).join('\n');
    const pr = await gh(`${repoPath()}/pulls`, {
      method: 'POST', body: JSON.stringify({ title, head: branch, base: state.branch, body }),
    });
    status(`変更提案を送信しました（<a href="${pr.html_url}" target="_blank" rel="noopener">提案 #${pr.number}</a>）。<br>
      管理者が確認して取り込むと、データに反映されます。続けて編集する場合は、データセットを選び直してください。`, 'ok');
    state.origRows = state.rows.map(r => ({ ...r }));   // 二重送信を防ぐ
    $('pr-title').dataset.touched = '';
    $('pr-note').value = '';
    select(null);
    refresh();
  } catch (e) {
    console.error(e);
    status(`変更提案を送信できませんでした：${esc(e.message)}`, 'error');
  } finally {
    btn.textContent = '変更提案を送信';
    btn.disabled = false;
    refresh();
  }
}

// ---------- トークン ----------

async function openToken(message = '') {
  const dlg = $('token-dialog');
  const viaApp = !!authInfo()?.refresh;
  $('token-input').value = viaApp ? '' : token();
  $('token-user').textContent = message;
  $('token-clear').hidden = !token();
  if (token() && !message) gh('/user').then(u => { $('token-user').textContent = `${u.login} としてログインしています`; })
    .catch(() => { $('token-user').textContent = 'ログインの期限が切れています。もう一度ログインしてください。'; });
  dlg.showModal();
}
$('app-login').onclick = startAppLogin;

$('token-dialog').addEventListener('close', () => {
  const v = $('token-dialog').returnValue;
  if (v === 'save') {
    const tk = $('token-input').value.trim();
    if (!tk) return;
    clearAuth();
    ($('token-remember').checked ? localStorage : sessionStorage).setItem('drgis-token', tk);
  } else if (v === 'clear') {
    clearAuth();
  } else return;
  updateLoginBtn();
  if (state.repo) load(`${state.owner}/${state.repo}`, state.table?.id);
});

function updateLoginBtn() {
  const btn = $('login-btn');
  btn.textContent = token() ? 'ログイン中' : 'ログイン';
  if (token()) gh('/user').then(u => { btn.textContent = `${u.login}（ログイン中）`; }).catch(() => { btn.textContent = 'ログイン（期限切れ）'; });
}

// ---------- データセットの一覧 ----------

function ensureRepoOption(value) {
  const sel = $('repo-select');
  if (![...sel.options].some(o => o.value === value)) {
    const o = new Option(value, value);
    sel.add(o, sel.options[0]?.value === '' ? 1 : 0);
  }
  sel.value = value;
  currentRepoValue = value;
}

/** GitHubトピック drgis が付いたリポジトリを並べる。地図で編集できる表のないものは選べないようにする */
async function loadRepoList() {
  const sel = $('repo-select');
  let repos;
  try {
    repos = await gh(`/orgs/${DEFAULT_OWNER}/repos?per_page=100&sort=full_name`);
  } catch (e) {
    console.error(e);
    sel.options[0].textContent = 'データセットの一覧を取得できませんでした';
    return;
  }
  repos = repos.filter(r => (r.topics || []).includes('drgis') && !r.archived && !/^drgis-(template|workflows|editor)$/.test(r.name));
  const infos = await Promise.all(repos.map(async r => {
    try {
      const text = r.private
        ? (await getFile('metadata.yml', r.default_branch, r.name, DEFAULT_OWNER)).text
        : await fetch(`https://raw.githubusercontent.com/${DEFAULT_OWNER}/${r.name}/${r.default_branch}/metadata.yml`, { cache: 'no-store' })
            .then(x => x.ok ? x.text() : Promise.reject(new Error(x.status)));
      const m = jsyaml.load(text);
      return { name: r.name, title: m.title?.ja || r.name, editable: core.editableTables(m).length > 0 };
    } catch {
      return { name: r.name, title: r.name, editable: false };
    }
  }));
  infos.sort((a, b) => b.name.localeCompare(a.name));   // 新しい災害から
  const groupOf = (label, items, disabled) => {
    if (!items.length) return null;
    const g = document.createElement('optgroup');
    g.label = label;
    for (const i of items) {
      const o = new Option(i.title, i.name);
      o.title = i.name;
      o.disabled = disabled;
      g.append(o);
    }
    return g;
  };
  const keep = currentRepoValue;
  sel.replaceChildren(new Option('データセットを選んでください', ''));
  sel.options[0].disabled = true;
  const g1 = groupOf('地図で編集できるデータ', infos.filter(i => i.editable), false);
  const g2 = groupOf('編集対象なし（緯度経度の列を持つ表がありません）', infos.filter(i => !i.editable), true);
  for (const g of [g1, g2]) if (g) sel.append(g);
  if (keep) ensureRepoOption(keep); else sel.value = '';
}

// ---------- 表 ----------

let editingCell = null;

function toggleTable(open) {
  const panel = $('table-panel');
  panel.hidden = open === undefined ? !panel.hidden : !open;
  localStorage.setItem('drgis-table-open', panel.hidden ? '0' : '1');
  $('table-btn').classList.toggle('active', !panel.hidden);
  map.resize();
  renderTable(true);
}

function visibleRows() {
  const t = state.table;
  const q = $('search').value.trim().toLowerCase();
  const origByKey = new Map(state.origRows.map(r => [core.rowKey(r, t.key), r]));
  let rows = state.rows.map((r, i) => ({ r, i, o: origByKey.get(core.rowKey(r, t.key)) }));
  if (q) rows = rows.filter(({ r }) => state.fields.some(f => String(r[f]).toLowerCase().includes(q)));
  if ($('only-changed').checked) rows = rows.filter(({ r, o }) => !o || state.fields.some(f => (o[f] ?? '') !== (r[f] ?? '')));
  if (state.sort) {
    const { col, dir } = state.sort;
    const type = (t.columns || []).find(c => c.name === col)?.type;
    const numeric = ['integer', 'number'].includes(type);
    rows.sort((a, b) => {
      const x = a.r[col] ?? '', y = b.r[col] ?? '';
      if (x === '' && y !== '') return 1;
      if (y === '' && x !== '') return -1;
      const c = numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y), 'ja', { numeric: true });
      return c * dir;
    });
  }
  return rows;
}

function renderTable(scrollToSel) {
  if ($('table-panel').hidden || !state.table || editingCell) return;
  const t = state.table;
  const colMeta = new Map((t.columns || []).map(c => [c.name, c]));
  $('table-name').textContent = t.title || t.id;
  const thead = $('grid').tHead;
  thead.innerHTML = '<tr>' + state.fields.map(f => {
    const c = colMeta.get(f);
    const mark = state.sort?.col === f ? `<span class="sort">${state.sort.dir > 0 ? '▲' : '▼'}</span>` : '';
    return `<th data-f="${esc(f)}" title="${esc(c?.description || '')}">${esc(f)}${mark}</th>`;
  }).join('') + '</tr>';
  const rows = visibleRows();
  $('table-count').textContent = `${rows.length} / ${state.rows.length}行`;
  const html = rows.map(({ r, i, o }) => {
    const cls = [!o ? 'added' : '', r === state.selected ? 'sel' : ''];
    let changedRow = false;
    const tds = state.fields.map(f => {
      const c = colMeta.get(f) || {};
      const v = r[f] ?? '';
      const chg = o && (o[f] ?? '') !== v;
      if (chg) changedRow = true;
      const tdCls = [chg ? 'chg-cell' : '', core.checkValue(c, v) ? 'bad' : '',
        ['integer', 'number'].includes(c.type) ? 'num' : '', (o && t.key.includes(f)) ? 'ro' : ''].filter(Boolean).join(' ');
      return `<td data-f="${esc(f)}"${tdCls ? ` class="${tdCls}"` : ''}${chg ? ` title="変更前：${esc(o[f] || '（空欄）')}"` : ''}>${esc(v)}</td>`;
    }).join('');
    if (changedRow) cls.push('changedrow');
    return `<tr data-i="${i}" class="${cls.filter(Boolean).join(' ')}">${tds}</tr>`;
  }).join('');
  $('grid').tBodies[0].innerHTML = html;
  // 選択した行が見えるように縦だけスクロールする（横位置は変えない）
  const tr = scrollToSel && $('grid').querySelector('tbody tr.sel');
  if (tr) {
    const wrap = $('table-wrap');
    const head = $('grid').tHead.offsetHeight;
    const top = tr.offsetTop - head;
    if (top < wrap.scrollTop || tr.offsetTop + tr.offsetHeight > wrap.scrollTop + wrap.clientHeight) {
      wrap.scrollTop = Math.max(0, top - wrap.clientHeight / 3);
    }
  }
}

function startEdit(td) {
  const t = state.table;
  const tr = td.parentElement;
  const row = state.rows[Number(tr.dataset.i)];
  const f = td.dataset.f;
  if (!row || td.classList.contains('ro')) return;
  const before = row[f] ?? '';
  const prev = coordsOf(row);
  editingCell = td;
  td.classList.add('editing');
  const input = document.createElement('input');
  input.value = before;
  td.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const finish = commit => {
    if (done) return;
    done = true;
    editingCell = null;
    const v = input.value.trim();
    if (!commit || v === before) { renderTable(); return; }
    row[f] = v;
    if (f === t.lat_column || f === t.lon_column) {
      const lat = Number(row[t.lat_column]), lon = Number(row[t.lon_column]);
      if (row[t.lat_column] !== '' && row[t.lon_column] !== '' && isFinite(lat) && isFinite(lon)) {
        setCoords(row, lat, lon, prev);
        if (state.selected === row) select(row);
        return;
      }
    }
    if (state.selected === row) buildForm(row);
    refresh();
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

$('grid').tHead.addEventListener('click', e => {
  const th = e.target.closest('th');
  if (!th) return;
  const f = th.dataset.f;
  state.sort = state.sort?.col === f ? (state.sort.dir > 0 ? { col: f, dir: -1 } : null) : { col: f, dir: 1 };
  renderTable();
});
$('grid').tBodies[0].addEventListener('click', e => {
  if (e.target.closest('td.editing')) return;
  const tr = e.target.closest('tr');
  if (!tr) return;
  const row = state.rows[Number(tr.dataset.i)];
  if (row && row !== state.selected) select(row, true);
  else if (row) { const lat = Number(row[state.table.lat_column]), lon = Number(row[state.table.lon_column]); if (isFinite(lat) && isFinite(lon)) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 16) }); }
});
$('grid').tBodies[0].addEventListener('dblclick', e => {
  const td = e.target.closest('td');
  if (td && !td.classList.contains('editing')) startEdit(td);
});
$('table-btn').onclick = () => toggleTable();
$('table-close').onclick = () => toggleTable(false);
$('only-changed').addEventListener('change', () => renderTable());

// 表の高さをドラッグで変える
$('resizer').addEventListener('pointerdown', e => {
  e.preventDefault();
  const panel = $('table-panel');
  const work = $('work').getBoundingClientRect();
  const move = ev => {
    const h = Math.min(work.height - 120, Math.max(90, work.bottom - ev.clientY));
    panel.style.height = h + 'px';
    map.resize();
  };
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// ---------- その他 ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hasChanges() {
  return state.table && core.diffRows(state.origRows, state.rows, state.table.key, state.fields).count > 0;
}

$('repo-form').addEventListener('submit', e => e.preventDefault());
let currentRepoValue = '';
$('repo-select').addEventListener('change', () => {
  const v = $('repo-select').value;
  if (!v) return;
  if (hasChanges() && !confirm('保存していない変更は失われます。別のデータを読み込みますか？')) {
    $('repo-select').value = currentRepoValue; return;
  }
  load(v);
});
$('table-select').addEventListener('change', () => {
  if (hasChanges() && !confirm('保存していない変更は失われます。別の表を読み込みますか？')) {
    $('table-select').value = state.table.id; return;
  }
  load(currentRepoValue, $('table-select').value);
});
$('login-btn').onclick = () => openToken();
$('add-btn').onclick = () => setAddMode(!state.addMode);
$('delete-btn').onclick = deleteSelected;
$('revert-btn').onclick = () => state.selected && revertRow(core.rowKey(state.selected, state.table.key));
$('close-btn').onclick = () => select(null);
$('search').addEventListener('input', () => { renderList(); renderTable(); });
$('pr-btn').onclick = createPr;
$('pr-title').addEventListener('input', () => { $('pr-title').dataset.touched = '1'; });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (state.addMode) setAddMode(false);
  if (state.svMode) setSvMode(false);
});
window.addEventListener('beforeunload', e => { if (hasChanges()) e.preventDefault(); });

const loginResult = receiveAppLogin();
if (loginResult) openToken(loginResult);
updateLoginBtn();
if (localStorage.getItem('drgis-table-open') === '1') { $('table-panel').hidden = false; $('table-btn').classList.add('active'); }
const params = new URLSearchParams(location.search);
loadRepoList();
if (params.get('repo')) {
  load(params.get('repo'), params.get('table'));
} else {
  status('上のメニューから、編集するデータセットを選んでください。');
}
