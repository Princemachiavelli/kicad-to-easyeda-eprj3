'use strict';
// A project in one .epro2 file
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { board, schematic } = require('./helper');
const { readZip } = require('../scripts/lib/zip');
const { parseRecord } = require('../scripts/lib/eprj3');

const CLI = path.join(__dirname, '..', 'scripts', 'convert-kicad.js');
const SOURCES = {
  'demo.kicad_sch': schematic(`(lib_symbols (symbol "L:R" (property "Reference" "R") (symbol "R_1_1"
      (pin passive line (at 0 0 0) (length 1.27) (name "") (number "1")))))
    (symbol (lib_id "L:R") (at 50 50 0) (unit 1) (property "Reference" "R1" (at 0 0 0)) (property "Value" "10k" (at 0 0 0)))`),
  'demo.kicad_pcb': board(`(footprint "F:R" (layer "F.Cu") (at 10 10) (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
      (property "Value" "10k" (at 0 0) (layer "F.Fab"))
      (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "A")))`)
};

function pack(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-'));
  try {
    const src = path.join(tmp, 'demo'), out = path.join(tmp, 'new', 'demo.epro2');
    fs.mkdirSync(src);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(src, name), text);
    const r = spawnSync(process.execPath, [CLI, 'convert', src, out], { encoding: 'utf8' });
    const left = fs.readdirSync(path.join(tmp, 'new'));
    return { status: r.status, output: r.stdout + r.stderr, left, zip: fs.existsSync(out) ? readZip(fs.readFileSync(out)) : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const { status, output, left, zip } = pack(SOURCES);
const docs = [];
for (const line of zip[1].data.toString('utf8').trim().split('\n')) {
  const r = parseRecord(line);
  if (r.type === 'DOCHEAD') docs.push({ type: r.body.docType, uuid: r.body.uuid, records: [] });
  docs[docs.length - 1].records.push(r);
}
const meta = type => docs.find(d => d.type === type).records.find(r => r.type === 'META').body;

test('the output is one file', () => {
  assert.equal(status, 0);
  assert.deepEqual(left, ['demo.epro2']);
  assert.match(output, /Wrote .*demo\.epro2: \d+ documents/);
});
test('the ZIP has the project and its documents', () => {
  assert.deepEqual(zip.map(f => f.name), ['project2.json', 'demo.epru']);
  assert.equal(JSON.parse(zip[0].data.toString('utf8')).title, 'demo');
});
test('each document is there one time, in the order of EasyEDA', () => {
  assert.equal(new Set(docs.map(d => d.uuid)).size, docs.length);
  const order = ['CONFIG', 'FOOTPRINT', 'SYMBOL', 'DEVICE', 'BOARD', 'SCH', 'SCH_PAGE', 'PCB'];
  assert.deepEqual([...new Set(docs.map(d => d.type))], order);
});
test('the schematic and the PCB belong to the board', () => {
  const uuid = docs.find(d => d.type === 'BOARD').uuid;
  assert.equal(meta('SCH').board, uuid);
  assert.equal(meta('PCB').board, uuid);
  assert.equal(meta('SCH_PAGE').schematic, docs.find(d => d.type === 'SCH').uuid);
});
test('hierarchical sheets are an error, and nothing stays behind', () => {
  const r = pack({
    ...SOURCES,
    'demo.kicad_sch': schematic(`(sheet (at 50 50) (size 20 20) (uuid "22222222-2222-2222-2222-222222222222")
      (property "Sheetname" "A" (at 0 0 0)) (property "Sheetfile" "a.kicad_sch" (at 0 0 0)))`),
    'a.kicad_sch': schematic('').replace('1111-111111111111', '1111-333333333333')
  });
  assert.equal(r.status, 1);
  assert.match(r.output, /Hierarchical sheets in an \.epro2 file are not supported/);
  assert.deepEqual(r.left, []);
});
