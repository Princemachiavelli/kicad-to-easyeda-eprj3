'use strict';
// The symbol and the footprint of a part have one device and the same data.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, schematic, convert } = require('./helper');
const { randId } = require('../scripts/lib/eprj3');

const library = `(lib_symbols (symbol "L:R" (property "Reference" "R") (symbol "R_1_1"
  (pin passive line (at -2.54 0 0) (length 1.27) (name "") (number "1"))
  (pin passive line (at 2.54 0 180) (length 1.27) (name "") (number "2")))))`;
const symbol = (ref, value, y, flags = '') => `(symbol (lib_id "L:R") (at 50 ${y} 0) (unit 1) ${flags}
  (property "Reference" "${ref}" (at 0 0 0)) (property "Value" "${value}" (at 0 0 0))
  (property "Footprint" "F:R0402" (at 0 0 0)))`;
const part = (ref, value, x, attr = '') => `(footprint "F:R0402" (layer "F.Cu") (at ${x} 10) ${attr}
  (property "Reference" "${ref}" (at 0 0) (layer "F.SilkS")) (property "Value" "${value}" (at 0 0) (layer "F.Fab"))
  (pad "1" smd rect (at -0.5 0) (size 0.5 0.5) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "A"))
  (pad "2" smd rect (at 0.5 0) (size 0.5 0.5) (layers "F.Cu" "F.Mask" "F.Paste") (net 2 "B")))`;
const { docs, of } = convert({
  'demo.kicad_sch': schematic(library + symbol('R1', '10k', 20) + symbol('R2', '10k', 30)
    + symbol('R3', '1k', 40, '(in_bom no)') + symbol('R4', '10k', 50, '(dnp yes)')),
  'demo.kicad_pcb': board(part('R2', '10k', 10) + part('R1', '10k', 20) + part('R3', '1k', 30) + part('R4', '10k', 40)
    + part('H1', 'Hole', 50, '(attr exclude_from_bom)'))
});
const side = doc => {
  const found = {};
  doc.of('COMPONENT').forEach((c, i) => {
    const attrs = doc.attrs(c.id);
    if (attrs.Designator) found[attrs.Designator] = { ...attrs, channel: c.body.attrs['Channel ID'], number: i + 1 };
  });
  return found;
};
const sheet = side(of('SCH_PAGE')[0]), pcb = side(of('PCB')[0]);

test('the two sides of a part have the same data', () => {
  for (const ref of ['R1', 'R2', 'R3', 'R4']) {
    for (const key of ['Device', 'Footprint', 'Name', 'Value', 'Description', 'Convert to PCB', 'Add into BOM']) {
      assert.ok(pcb[ref][key] !== undefined, `${ref} ${key}`);
      assert.equal(sheet[ref][key], pcb[ref][key], `${ref} ${key}`);
    }
  }
  assert.equal(pcb.R1.Value, '10k');
});
test('the board refers to the number of the part in the schematic', () => {
  for (const ref of ['R1', 'R2', 'R3', 'R4']) assert.equal(pcb[ref].channel, `$1I${sheet[ref].number}`);
});
test('no ID looks like a short ID, which changes the number of the part in EasyEDA', () => {
  for (let i = 0; i < 50000; i++) assert.doesNotMatch(randId(), /^[a-z]+\d+$/);
});
test('equal parts have one device, which has the symbol and the footprint', () => {
  assert.equal(pcb.R1.Device, pcb.R2.Device);
  assert.notEqual(pcb.R1.Device, pcb.R3.Device);
  const device = of('DEVICE').find(d => d.uuid === pcb.R1.Device).of('META')[0].body.attributes;
  assert.equal(device.Symbol, sheet.R1.Symbol);
  assert.equal(device.Footprint, pcb.R1.Footprint);
  assert.equal(device.Designator, 'R?');
});
test('a part that is not for the BOM stays out of it', () => {
  assert.deepEqual(['R1', 'R3', 'R4', 'H1'].map(r => pcb[r]['Add into BOM']), ['yes', 'no', 'no', 'no']);
});
test('a part without a symbol stays when the board is updated', () => {
  assert.equal(pcb.H1['Convert to PCB'], 'no');
  assert.equal(pcb.H1.channel, '');
  assert.equal(pcb.R1['Convert to PCB'], 'yes');
});
test('each file has all documents that its parts use, and no others', () => {
  for (const [main, parts] of [[of('SCH_PAGE')[0], sheet], [of('PCB')[0], pcb]]) {
    const inFile = docs.filter(d => d.file === main.file).map(d => d.uuid);
    for (const p of Object.values(parts)) for (const key of ['Device', 'Footprint']) assert.ok(inFile.includes(p[key]));
    assert.equal(new Set(inFile).size, inFile.length);
  }
  assert.equal(docs.filter(d => d.file === of('PCB')[0].file && d.type === 'DEVICE').length, 4); // 10k, 1k, 10k not fitted, hole
});
