'use strict';
/**
 * helper.js — shared by the test files that check one converter feature each:
 * convert a small KiCad project with the real CLI and read the result back.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readRecords } = require('../scripts/lib/eprj3');

const CLI = path.join(__dirname, '..', 'scripts', 'convert-kicad.js');

// Minimal .kicad_pcb / .kicad_sch around the given items.
const board = (items, setup = '') => `(kicad_pcb (version 20241229) (generator "pcbnew")
  (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
  ${setup}
  (net 0 "") (net 1 "A") (net 2 "B")
  ${items}
)`;
const schematic = (items, paper = '"A4"') => `(kicad_sch (version 20250114) (generator "eeschema")
  (uuid "11111111-1111-1111-1111-111111111111") (paper ${paper})
  ${items}
)`;

// Convert { 'name.kicad_pcb': text, ... }. Returns the output of the CLI and
// every document in the project as { type, uuid, file, records, of(...types) }.
function convert(files, args = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-'));
  try {
    const src = path.join(tmp, 'src'), dst = path.join(tmp, 'dst');
    fs.mkdirSync(src);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(src, name), text);
    const r = spawnSync(process.execPath,
      [CLI, 'convert', src, dst, '--project-name', 'demo', ...args.map(a => a.replace('{src}', src))],
      { encoding: 'utf8' });
    const output = (r.stdout || '') + (r.stderr || '');
    if (r.status !== 0) throw new Error(`convert failed (exit ${r.status})\n${output}`);
    const docs = [];
    for (const name of fs.readdirSync(dst, { recursive: true }).map(String).sort()) {
      if (!/\.(esch2|epcb2|ecfg)$/.test(name)) continue;
      for (const rec of readRecords(path.join(dst, name))) {
        if (rec.type === 'DOCHEAD') docs.push(makeDoc(name, rec));
        else docs[docs.length - 1].records.push(rec);
      }
    }
    return { output, docs, of: type => docs.filter(d => d.type === type) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function makeDoc(file, docHead) {
  const records = [];
  return {
    type: docHead.body.docType, uuid: docHead.body.uuid, file, records,
    of: (...types) => records.filter(r => types.includes(r.type)),
    attrs: parentId => Object.fromEntries(records
      .filter(r => r.type === 'ATTR' && r.body.parentId === parentId)
      .map(r => [r.body.key, r.body.value]))
  };
}

const MIL = 1 / 0.0254;
const near = (a, b, tolerance = 0.001) => Math.abs(a - b) <= tolerance;

module.exports = { board, schematic, convert, MIL, near };
