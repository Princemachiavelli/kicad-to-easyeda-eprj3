'use strict';
// SOURCE_DATE_EPOCH: the same input gives the same output
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const EXAMPLE = path.join(__dirname, '..', 'example', 'kicad', 'kicad-project');
const EPOCH = Date.UTC(2026, 0, 31, 23, 59, 58) / 1000;

// A converted project or library: file name → content
function run(script, source, target, env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-'));
  try {
    const dst = path.join(tmp, target);
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), 'convert', source, dst], { encoding: 'utf8', env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(r.stdout + r.stderr);
    return Object.fromEntries(fs.readdirSync(tmp, { recursive: true }).map(String).sort()
      .filter(f => fs.statSync(path.join(tmp, f)).isFile())
      .map(f => [f, fs.readFileSync(path.join(tmp, f)).toString('latin1')]));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const project = env => run('convert-kicad.js', EXAMPLE, 'out', env);
const fixed = { SOURCE_DATE_EPOCH: String(EPOCH), TZ: 'Asia/Shanghai' };
const first = project(fixed);

test('two conversions of a project are equal, in each time zone', () => {
  assert.ok(Object.keys(first).length >= 5);
  assert.deepEqual(project({ ...fixed, TZ: 'America/New_York' }), first);
});
test('all times are the given time', () => {
  const index = JSON.parse(Object.entries(first).find(([name]) => name.endsWith('.eprj3'))[1]);
  assert.equal(index.created_at, '2026-01-31 23:59:58');
  const sheet = Object.entries(first).find(([name]) => name.endsWith('.esch2'))[1];
  assert.ok(sheet.includes('"value":"2026-01-31"') && sheet.includes('"value":"23:59:58"'));
  const heads = Object.values(first).flatMap(text => text.match(/.*"docType":"(SCH|SCH_PAGE|PCB|FOOTPRINT)".*/g) || []);
  assert.ok(heads.length >= 4);
  for (const head of heads) assert.ok(head.includes(`"updateTime":${EPOCH * 1000},`), head);
});
test('other input has other IDs', () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-'));
  try {
    for (const f of fs.readdirSync(EXAMPLE)) fs.copyFileSync(path.join(EXAMPLE, f), path.join(copy, f));
    const pcb = fs.readdirSync(copy).find(f => f.endsWith('.kicad_pcb'));
    fs.appendFileSync(path.join(copy, pcb), '\n');
    const other = run('convert-kicad.js', copy, 'out', fixed);
    const owner = files => JSON.parse(Object.entries(files).find(([name]) => name.endsWith('.eprj3'))[1]).owner_uuid;
    assert.notEqual(owner(other), owner(first));
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});
test('without the variable, the IDs are random', () => {
  const env = { SOURCE_DATE_EPOCH: '' };
  assert.notDeepEqual(project(env), project(env));
});
test('a library is equal too', () => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-'));
  try {
    fs.writeFileSync(path.join(source, 'a.kicad_sym'), `(kicad_symbol_lib (version 20231120) (generator "x") (symbol "R" (property "Reference" "R" (at 0 0 0))
      (property "Value" "R" (at 0 0 0)) (symbol "R_1_1" (pin passive line (at 0 0 0) (length 1) (name "A") (number "1")))))`);
    const library = () => run('convert-kicad-lib.js', source, 'out.elibz2', fixed);
    assert.deepEqual(library(), library());
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
  }
});
test('a wrong value is an error', () => assert.throws(() => project({ SOURCE_DATE_EPOCH: 'today' }), /not a number of seconds/));
