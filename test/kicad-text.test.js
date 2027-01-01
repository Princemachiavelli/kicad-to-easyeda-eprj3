'use strict';
// --kicad-cli: the texts of a board as the lines that KiCad draws. The test has its own small "kicad-cli".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { board, convert, MIL, near } = require('./helper');
const { readGerber } = require('../scripts/lib/kicad-text');

const HEAD = '%TF.GenerationSoftware,KiCad,Pcbnew,10.0.0*%\n%FSLAX46Y46*%\nG04 Gerber Fmt 4.6*\n%MOMM*%\n%LPD*%\nG01*\nG04 APERTURE LIST*\n'
  + '%ADD10C,0.150000*%\n%ADD11C,0.200000*%\nG04 APERTURE END LIST*\n';
const LINES = HEAD + 'D10*\nX1000000Y-2000000D02*\nX2000000Y-2000000D01*\nX2000000Y-3000000D01*\n'
  + 'X2000000Y-3000000D02*\nX4000000Y-3000000D01*\nX5000000Y-5000000D02*\nX5500000Y-5000000D01*\n'
  + 'D11*\nX5500000Y-5000000D02*\nX6000000Y-5000000D01*\nM02*\n';
const AREA = HEAD + 'G36*\nX0Y0D02*\nX1000000Y0D01*\nX1000000Y-1000000D01*\nX0Y0D01*\nG37*\nM02*\n';

test('a Gerber file becomes lines: joined where they continue with one width', () => {
  const { lines, areas } = readGerber(LINES);
  const mm = lines.map(l => [l.width / MIL, l.points.flat().map(v => Number((v / MIL).toFixed(4)))]);
  assert.deepEqual(mm.map(([, p]) => p), [[1, -2, 2, -2, 2, -3, 4, -3], [5, -5, 5.5, -5], [5.5, -5, 6, -5]]);
  assert.ok(near(mm[0][0], 0.15, 1e-4) && near(mm[2][0], 0.2, 1e-4));
  assert.deepEqual(areas, []);
});
test('a filled letter becomes an area', () => {
  const { lines, areas } = readGerber(AREA);
  assert.equal(lines.length, 0);
  assert.equal(areas.length, 1);
  assert.equal(areas[0].length, 4);
});
test('an unknown command is an error', () => {
  assert.throws(() => readGerber(HEAD + '%LPC*%\n'), /"LPC" is not supported/);
  assert.throws(() => readGerber(HEAD + 'D10*\nX0Y0D03*\n'), /"X0Y0D03" is not supported/);
  assert.throws(() => readGerber(HEAD + 'D12*\nX0Y0D02*\nX1Y0D01*\n'), /"D12" is not supported/);
});

test('the board has the lines in place of its texts', { skip: process.platform === 'win32' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k2e-cli-'));
  try {
    const cli = path.join(tmp, 'kicad-cli'), seen = path.join(tmp, 'seen.json');
    fs.writeFileSync(cli, `#!${process.execPath}
const fs = require('fs'), args = process.argv.slice(2), layer = args[args.indexOf('--layers') + 1];
const board = args[args.length - 1];
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, board: fs.readFileSync(board, 'utf8'),
  project: fs.existsSync(board.replace('_pcb', '_pro')) }) + '\\n');
const out = args[args.indexOf('-o') + 1];
fs.writeFileSync(out + 'texts.gbr', layer === 'F.SilkS' ? ${JSON.stringify(LINES)} : ${JSON.stringify(AREA)});
fs.writeFileSync(out + 'texts-job.gbrjob', '{}');
`, { mode: 0o755 });
    const { docs, of } = convert({
      'demo.kicad_pro': '{}',
      'demo.kicad_pcb': board(String.raw`(title_block (rev "2"))
        (gr_text "A \"${'$'}{REVISION}\"\nB" (at 1 2) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
        (gr_text "C" (at 1 2) (layer "B.SilkS") (effects (font (face "Arial") (size 1 1)) (justify mirror)))
        (segment (start 0 0) (end 5 0) (width 0.2) (layer "F.Cu") (net 1))`)
    }, ['--kicad-cli', cli]);
    const calls = fs.readFileSync(seen, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.ok(calls[0].project);
    assert.ok(calls[0].board.includes(String.raw`(gr_text "A \"${'$'}{REVISION}\"\nB" (at 1 2)`), calls[0].board);
    assert.ok(calls[0].board.includes('(title_block (rev "2"))'));
    assert.ok(!calls[0].board.includes('segment'));
    const pcb = of('PCB')[0];
    assert.equal(pcb.of('STRING').length, 0);
    assert.deepEqual(pcb.of('POLY').filter(r => r.body.layerId === 3).map(r => r.body.path.length), [9, 5, 5]);
    assert.deepEqual(pcb.of('FILL').map(r => r.body.layerId), [4]);
    assert.ok(docs.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
