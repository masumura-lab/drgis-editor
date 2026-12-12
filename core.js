// データの読み書き・差分・検証（DOMに依存しない部分）。Node でもテストできる。

/** metadata.yml から、地図で編集できる表（lat_column と lon_column を持つ表）を選ぶ */
export function editableTables(meta) {
  return (meta.tables || []).filter(t => t.lat_column && t.lon_column && t.path);
}

/** CSV テキストを読み込む。改行コード・BOM・列順を覚えておき、書き戻すときに使う */
export function parseCsv(Papa, text) {
  const bom = text.startsWith('﻿');
  if (bom) text = text.slice(1);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = text.endsWith('\n');
  const res = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: false });
  if (res.errors.length) {
    const e = res.errors[0];
    throw new Error(`CSVの読み込みに失敗しました（${e.row != null ? e.row + 2 + '行目: ' : ''}${e.message}）`);
  }
  const fields = res.meta.fields;
  const rows = res.data.map(r => {
    const o = {};
    for (const f of fields) o[f] = r[f] ?? '';
    return o;
  });
  return { fields, rows, format: { bom, eol, trailingNewline } };
}

/** CSV テキストに書き戻す（読み込んだときの改行コード・BOM・列順を保つ） */
export function serializeCsv(Papa, fields, rows, format) {
  const body = Papa.unparse({ fields, data: rows.map(r => fields.map(f => r[f] ?? '')) },
    { newline: format.eol, quotes: false });
  return (format.bom ? '﻿' : '') + body + (format.trailingNewline ? format.eol : '');
}

export function rowKey(row, keyCols) {
  return keyCols.map(k => row[k]).join('|');
}

/** 元の行と今の行を比べて、追加・削除・変更の一覧を返す */
export function diffRows(origRows, rows, keyCols, fields) {
  const before = new Map(origRows.map(r => [rowKey(r, keyCols), r]));
  const after = new Map(rows.map(r => [rowKey(r, keyCols), r]));
  const added = [], deleted = [], changed = [];
  for (const [k, r] of after) {
    const o = before.get(k);
    if (!o) { added.push({ key: k, row: r }); continue; }
    const cols = fields.filter(f => (o[f] ?? '') !== (r[f] ?? ''))
      .map(f => ({ name: f, before: o[f] ?? '', after: r[f] ?? '' }));
    if (cols.length) changed.push({ key: k, row: r, cols });
  }
  for (const [k, o] of before) if (!after.has(k)) deleted.push({ key: k, row: o });
  return { added, deleted, changed, count: added.length + deleted.length + changed.length };
}

const RE_INT = /^-?\d+$/;
const RE_NUM = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_URL = /^https?:\/\/\S+$/;

/** metadata.yml の列の型で値を検べる。空欄は可（必須の指定がないため） */
export function checkValue(col, v) {
  if (v === '' || v == null) return null;
  switch (col.type) {
    case 'integer': return RE_INT.test(v) ? null : '整数で入力してください';
    case 'number': return RE_NUM.test(v) ? null : '数値で入力してください';
    case 'date': {
      if (!RE_DATE.test(v)) return 'YYYY-MM-DD の形で入力してください';
      const d = new Date(v + 'T00:00:00Z');
      return (!isNaN(d) && d.toISOString().slice(0, 10) === v) ? null : '存在しない日付です';
    }
    case 'url': return RE_URL.test(v) ? null : 'http(s):// で始まるURLを入力してください';
    default: return null;
  }
}

/** 表全体を検べる（型・キーの重複と空欄・緯度経度の範囲） */
export function validate(table, rows) {
  const errors = [];
  const cols = new Map((table.columns || []).map(c => [c.name, c]));
  const keyCols = table.key || [];
  const seen = new Set();
  rows.forEach(r => {
    const k = rowKey(r, keyCols);
    const label = k || '(IDなし)';
    if (keyCols.some(c => !r[c])) errors.push(`${label}: ID（${keyCols.join(', ')}）が空欄です`);
    else if (seen.has(k)) errors.push(`${label}: IDが重複しています`);
    seen.add(k);
    for (const [name, col] of cols) {
      const msg = checkValue(col, r[name]);
      if (msg) errors.push(`${label} の ${name}: ${msg}（${r[name]}）`);
    }
    const lat = Number(r[table.lat_column]), lon = Number(r[table.lon_column]);
    if (r[table.lat_column] === '' || r[table.lon_column] === '') errors.push(`${label}: 緯度経度が空欄です`);
    else if (!(lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154)) errors.push(`${label}: 緯度経度が日本の範囲外です`);
  });
  return errors;
}

/** 新しい点のIDを、既存IDの「接頭辞＋連番」から作る（例 NB040 → NB041） */
export function nextId(rows, col) {
  // いちばん多く使われている接頭辞の、最大の番号の次
  const groups = new Map();
  for (const r of rows) {
    const m = /^(.*?)(\d+)$/.exec(r[col] || '');
    if (!m) continue;
    const g = groups.get(m[1]) || { prefix: m[1], count: 0, n: 0, width: m[2].length };
    g.count++; g.n = Math.max(g.n, parseInt(m[2], 10)); g.width = Math.max(g.width, m[2].length);
    groups.set(m[1], g);
  }
  const best = [...groups.values()].sort((a, b) => b.count - a.count)[0];
  if (!best) return 'NEW' + String(rows.length + 1).padStart(3, '0');
  const used = new Set(rows.map(r => r[col]));
  let n = best.n + 1, id;
  do { id = best.prefix + String(n++).padStart(best.width, '0'); } while (used.has(id));
  return id;
}

/** 全行で同じ値の列（災害コードなど）を、新しい行の初期値にする */
export function constantValues(rows, fields, exclude) {
  const out = {};
  if (!rows.length) return out;
  for (const f of fields) {
    if (exclude.includes(f)) continue;
    const v = rows[0][f];
    if (v !== '' && rows.every(r => r[f] === v)) out[f] = v;
  }
  return out;
}

/** 緯度経度の小数の桁数を、既存データに合わせる */
export function coordDigits(rows, col) {
  let d = 6;
  for (const r of rows.slice(0, 50)) {
    const m = /\.(\d+)$/.exec(r[col] || '');
    if (m) d = Math.max(d, m[1].length);
  }
  return Math.min(d, 8);
}

/** 地理院地図のURL（https://maps.gsi.go.jp/#z/lat/lon/）の座標だけを差し替える */
export function updateGsiUrl(url, lat, lon) {
  const m = /^(https:\/\/maps\.gsi\.go\.jp\/#)(\d+)\/[-\d.]+\/[-\d.]+\/(.*)$/.exec(url || '');
  if (!m) return null;
  return `${m[1]}${m[2]}/${Number(lat).toFixed(6)}/${Number(lon).toFixed(6)}/${m[3]}`;
}

/** PR本文に入れる変更点の一覧（Markdown） */
export function diffMarkdown(diff, table, labelCol) {
  const lines = [];
  const label = r => (labelCol && r[labelCol] ? `（${r[labelCol]}）` : '');
  const esc = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ') || '（空欄）';
  if (diff.added.length) {
    lines.push(`### 追加（${diff.added.length}件）`);
    for (const a of diff.added) lines.push(`- \`${a.key}\`${label(a.row)} ${a.row[table.lat_column]}, ${a.row[table.lon_column]}`);
    lines.push('');
  }
  if (diff.deleted.length) {
    lines.push(`### 削除（${diff.deleted.length}件）`);
    for (const d of diff.deleted) lines.push(`- \`${d.key}\`${label(d.row)}`);
    lines.push('');
  }
  if (diff.changed.length) {
    lines.push(`### 変更（${diff.changed.length}件）`);
    lines.push('', '| ID | 列 | 変更前 | 変更後 |', '|---|---|---|---|');
    for (const c of diff.changed) for (const col of c.cols) {
      lines.push(`| \`${c.key}\`${label(c.row)} | ${col.name} | ${esc(col.before)} | ${esc(col.after)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
