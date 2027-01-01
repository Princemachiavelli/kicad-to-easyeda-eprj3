'use strict';
// --bom: the part numbers of LCSC
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, schematic, convert } = require('./helper');
const { parseCsv } = require('../scripts/lib/part-tables');

const symbol = (ref, y) => `(symbol (lib_id "L:R") (at 50 ${y} 0) (unit 1)
  (property "Reference" "${ref}" (at 0 0 0)) (property "Value" "10k" (at 0 0 0)))`;
const part = (ref, x) => `(footprint "F:R0402" (layer "F.Cu") (at ${x} 10)
  (property "Reference" "${ref}" (at 0 0) (layer "F.SilkS")) (property "Value" "10k" (at 0 0) (layer "F.Fab"))
  (pad "1" smd rect (at 0 0) (size 0.5 0.5) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "A")))`;
const pcb = { 'demo.kicad_pcb': board(part('R1', 10) + part('R2', 20) + part('R3', 30)) };
const files = {
  ...pcb,
  'demo.kicad_sch': schematic(`(lib_symbols (symbol "L:R" (property "Reference" "R") (symbol "R_1_1"
    (pin passive line (at 0 0 0) (length 1.27) (name "") (number "1")))))` + symbol('R1', 20) + symbol('R2', 30) + symbol('R3', 40)),
  'bom.csv': 'Comment,Designator,Footprint,JLCPCB Part #,Manufacturer Part\r\n"10k, 1 %","R1,R3",0402,C25744,0402WGF1002TCE\r\n'
};
const parts = doc => Object.fromEntries(doc.of('COMPONENT').map(c => doc.attrs(c.id)).filter(a => a.Designator).map(a => [a.Designator, a]));

test('the two sides and the device of a part have its numbers', () => {
  const { of } = convert(files, ['--bom', '{src}/bom.csv']);
  for (const side of [parts(of('SCH_PAGE')[0]), parts(of('PCB')[0])]) {
    for (const ref of ['R1', 'R3']) {
      assert.equal(side[ref].Supplier, 'LCSC');
      assert.equal(side[ref]['Supplier Part'], 'C25744');
      assert.equal(side[ref]['Manufacturer Part'], '0402WGF1002TCE');
      assert.equal(side[ref]['Add into BOM'], 'yes');
    }
    assert.equal(side.R2['Add into BOM'], 'no');
    assert.equal(side.R2['Supplier Part'], undefined);
    assert.notEqual(side.R1.Device, side.R2.Device);
    const device = of('DEVICE').find(d => d.uuid === side.R1.Device).of('META')[0].body;
    assert.equal(device.title, '0402WGF1002TCE');
    assert.equal(device.attributes['Supplier Part'], 'C25744');
  }
});
test('a board without a schematic gets the numbers too', () => {
  const { of } = convert({ ...pcb, 'bom.csv': files['bom.csv'] }, ['--bom', '{src}/bom.csv']);
  assert.equal(parts(of('PCB')[0]).R1['Supplier Part'], 'C25744');
});
test('a wrong BOM is an error', () => {
  const convertWith = bom => () => convert({ ...files, 'bom.csv': bom }, ['--bom', '{src}/bom.csv']);
  assert.throws(convertWith('Designator,LCSC\nR9,C1\n'), /not on the board: R9/);
  assert.throws(convertWith('Designator,Value\nR1,C1\n'), /no column "JLCPCB Part #"/);
  assert.throws(convertWith('Designator,LCSC\nR1,C1\n"R2, R1",C2\n'), /R1 is there two times/);
});
test('CSV: quotes, line breaks and empty lines', () => {
  assert.deepEqual(parseCsv('\uFEFFa,"b ""c"", d"\r\n\r\n"1\n2",\r\n'), [['a', 'b "c", d'], ['1\n2', '']]);
});
