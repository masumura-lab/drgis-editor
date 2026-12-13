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

function token() { return sessionStorage.getItem('drgis-token') || localStorage.getItem('drgis-token') || ''; }

async function gh(path, opts = {}) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  const res = await fetch(path.startsWith('http') ? path : API + path, { cache: 'no-store', ...opts, headers });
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

async function getFile(path, ref) {
  // 同じURLに Accept だけ変えて2回取ると、ブラウザのキャッシュが JSON を返すことがあるため、
  // JSON の content（base64）を使い、1MBを超えて空のときだけ raw を取り直す
  const q = `${repoPath()}/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`;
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
  Object.assign(state, { owner, repo, selected: null, addMode: false });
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

    const params = new URLSearchParams({ repo: owner === DEFAULT_OWNER ? repo : `${owner}/${repo}` });
    if (tables.length > 1) params.set('table', state.table.id);
    history.replaceState(null, '', '?' + params);
    document.title = `${state.meta.title?.ja || repo} - 編集`;

    status(`<strong>${esc(state.meta.title?.ja || repo)}</strong><br>
      <a href="https://github.com/${owner}/${repo}/blob/${state.branch}/${state.table.path}" target="_blank" rel="noopener">${esc(state.table.path)}</a>
      ・${state.rows.length}件${state.canPush ? '' : '<br><span class="warn">このトークンでは書き込みできません（閲覧のみ）。右上の「GitHubトークン」から設定してください。</span>'}`);
    $('tools').hidden = false;
    $('pr-title').value = '';
    refresh(true);
  } catch (e) {
    console.error(e);
    status(`読み込めませんでした：${esc(e.message)}`, 'error');
  }
}

// ---------- 地図 ----------

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sources: {
      gsi: {
        type: 'raster', tileSize: 256, maxzoom: 18,
        tiles: ['https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'],
        attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
      },
      photo: {
        type: 'raster', tileSize: 256, maxzoom: 18,
        tiles: ['https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg'],
      },
    },
    layers: [
      { id: 'gsi', type: 'raster', source: 'gsi' },
      { id: 'photo', type: 'raster', source: 'photo', layout: { visibility: 'none' } },
    ],
  },
  center: [137.5, 36.5], zoom: 5, hash: false,
});
map.addControl(new maplibregl.NavigationControl(), 'top-left');
map.addControl(new maplibregl.ScaleControl(), 'bottom-left');

class BaseToggle {
  onAdd() {
    const div = document.createElement('div');
    div.className = 'maplibregl-ctrl maplibregl-ctrl-group base-toggle';
    div.innerHTML = '<button type="button">写真</button>';
    div.firstChild.onclick = () => {
      const on = map.getLayoutProperty('photo', 'visibility') === 'visible';
      map.setLayoutProperty('photo', 'visibility', on ? 'none' : 'visible');
      div.firstChild.textContent = on ? '写真' : '地図';
    };
    return div;
  }
  onRemove() {}
}
map.addControl(new BaseToggle(), 'top-right');

const mapReady = new Promise(r => map.on('load', r));
mapReady.then(() => {
  map.addSource('points', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'points', type: 'circle', source: 'points',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 4, 14, 8],
      'circle-color': ['match', ['get', '_state'], 'added', '#1a9850', 'changed', '#f46d43', '#3366cc'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
    },
  });
  map.addLayer({
    id: 'labels', type: 'symbol', source: 'points', minzoom: 12,
    layout: { 'text-field': ['get', '_label'], 'text-font': ['Open Sans Semibold'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top' },
    paint: { 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
  });
  map.on('click', 'points', e => {
    if (state.addMode) return;
    const i = e.features[0].properties._i;
    select(state.rows[i]);
  });
  map.on('mouseenter', 'points', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'points', () => { map.getCanvas().style.cursor = state.addMode ? 'crosshair' : ''; });
  map.on('click', e => { if (state.addMode) addPoint(e.lngLat); });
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
      properties: { _i: i, _state: rowState(r, origByKey), _label: (state.labelCol && r[state.labelCol]) || core.rowKey(r, t.key) },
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
  if (!row) { $('editor').hidden = true; renderList(); return; }

  $('editor').hidden = false;
  $('editor-title').textContent = core.rowKey(row, t.key) + (state.labelCol && row[state.labelCol] ? ' ' + row[state.labelCol] : '');
  buildForm(row);

  const lat = Number(row[t.lat_column]), lon = Number(row[t.lon_column]);
  if (isFinite(lat) && isFinite(lon) && row[t.lat_column] !== '') {
    marker = new maplibregl.Marker({ draggable: true, color: '#d73027' }).setLngLat([lon, lat]).addTo(map);
    let prev = null;
    marker.on('dragstart', () => { prev = coordsOf(row); });
    marker.on('dragend', () => {
      const p = marker.getLngLat();
      setCoords(row, p.lat, p.lng, prev);
    });
    if (fly) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15) });
  }
  renderList();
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
    ? `<p class="error">修正が必要な箇所があります（${errors.length}件）</p><ul class="error">${errors.slice(0, 20).map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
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
    step('準備しています…');
    const user = await gh('/user');
    const base = await gh(`${repoPath()}/git/ref/heads/${encodeURIComponent(state.branch)}`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
    const branch = `edit/${stamp}-${user.login}`.toLowerCase();
    step('ブランチを作成しています…');
    await gh(`${repoPath()}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: base.object.sha }) });
    step('コミットしています…');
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
        throw new Error('読み込んだ後に、GitHub上のファイルが更新されています。いまの変更を控えてから読み込み直してください。');
      }
      throw e;
    }
    step('プルリクエストを作成しています…');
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
    status(`プルリクエストを作成しました：<a href="${pr.html_url}" target="_blank" rel="noopener">#${pr.number} ${esc(pr.title)}</a><br>
      確認してマージすると、データに反映されます。続けて編集する場合は読み込み直してください。`, 'ok');
    state.origRows = state.rows.map(r => ({ ...r }));   // 二重送信を防ぐ
    $('pr-title').dataset.touched = '';
    $('pr-note').value = '';
    select(null);
    refresh();
  } catch (e) {
    console.error(e);
    status(`プルリクエストを作成できませんでした：${esc(e.message)}`, 'error');
  } finally {
    btn.textContent = 'プルリクエストを作成';
    btn.disabled = false;
    refresh();
  }
}

// ---------- トークン ----------

async function openToken() {
  const dlg = $('token-dialog');
  $('token-input').value = token();
  $('token-user').textContent = '';
  if (token()) gh('/user').then(u => { $('token-user').textContent = `${u.login} としてログイン中`; })
    .catch(() => { $('token-user').textContent = 'このトークンは使えません（期限切れなど）'; });
  dlg.showModal();
}

$('token-dialog').addEventListener('close', () => {
  const v = $('token-dialog').returnValue;
  if (v === 'save') {
    const tk = $('token-input').value.trim();
    localStorage.removeItem('drgis-token'); sessionStorage.removeItem('drgis-token');
    if (tk) ($('token-remember').checked ? localStorage : sessionStorage).setItem('drgis-token', tk);
  } else if (v === 'clear') {
    localStorage.removeItem('drgis-token'); sessionStorage.removeItem('drgis-token');
  } else return;
  updateLoginBtn();
  if (state.repo) load(`${state.owner}/${state.repo}`, state.table?.id);
});

function updateLoginBtn() { $('login-btn').textContent = token() ? 'GitHubトークン（設定済み）' : 'GitHubトークン'; }

// ---------- その他 ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hasChanges() {
  return state.table && core.diffRows(state.origRows, state.rows, state.table.key, state.fields).count > 0;
}

$('repo-form').addEventListener('submit', e => {
  e.preventDefault();
  const r = $('repo-input').value.trim();
  if (!r) return;
  if (hasChanges() && !confirm('保存していない変更は失われます。読み込み直しますか？')) return;
  load(r, $('table-select').hidden ? null : $('table-select').value);
});
$('table-select').addEventListener('change', () => $('repo-form').requestSubmit());
$('login-btn').onclick = openToken;
$('add-btn').onclick = () => setAddMode(!state.addMode);
$('delete-btn').onclick = deleteSelected;
$('revert-btn').onclick = () => state.selected && revertRow(core.rowKey(state.selected, state.table.key));
$('close-btn').onclick = () => select(null);
$('search').addEventListener('input', renderList);
$('pr-btn').onclick = createPr;
$('pr-title').addEventListener('input', () => { $('pr-title').dataset.touched = '1'; });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.addMode) setAddMode(false); });
window.addEventListener('beforeunload', e => { if (hasChanges()) e.preventDefault(); });

updateLoginBtn();
const params = new URLSearchParams(location.search);
if (params.get('repo')) {
  $('repo-input').value = params.get('repo');
  load(params.get('repo'), params.get('table'));
} else {
  status('編集するリポジトリ名を上の欄に入れて「読み込む」を押してください。');
}
