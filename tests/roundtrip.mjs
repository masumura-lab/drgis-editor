import Papa from 'papaparse';
import fs from 'fs';
import * as core from '/home/user/drgis-editor/core.js';
for (const f of process.argv.slice(2)) {
  const txt = fs.readFileSync(f, 'utf8');
  const p = core.parseCsv(Papa, txt);
  const out = core.serializeCsv(Papa, p.fields, p.rows, p.format);
  console.log(f, p.rows.length, out === txt ? 'ROUNDTRIP OK' : 'DIFF');
  if (out !== txt) { const a=txt.split('\n'), b=out.split('\n'); for (let i=0;i<a.length;i++) if(a[i]!==b[i]){console.log(a[i]);console.log(b[i]);break;} }
}
