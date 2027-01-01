'use strict';
// --cpl: the parts have the position and the rotation of the placement file, and nothing moves on the board.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const part = (ref, x, angle, layer = 'F') => `(footprint "L:U" (layer "${layer}.Cu") (at ${x} 10 ${angle})
  (property "Reference" "${ref}" (at 0 0) (layer "${layer}.SilkS")) (property "Value" "U" (at 0 0) (layer "${layer}.Fab"))
  (fp_line (start -2 -1) (end 2 -1) (stroke (width 0.1) (type solid)) (layer "${layer}.SilkS"))
  (fp_arc (start -1 2) (mid 0 1) (end 1 2) (stroke (width 0.1) (type solid)) (layer "${layer}.SilkS"))
  (fp_circle (center 1 0.5) (end 1.5 0.5) (stroke (width 0.1) (type solid)) (fill no) (layer "${layer}.SilkS"))
  (pad "1" smd rect (at -1 0.5 ${angle}) (size 1 0.5) (layers "${layer}.Cu" "${layer}.Mask" "${layer}.Paste") (net 1 "A"))
  (pad "2" smd rect (at 2 0 ${angle + 90}) (size 1 0.5) (layers "${layer}.Cu" "${layer}.Mask" "${layer}.Paste") (net 2 "B")))`;
const files = { 'demo.kicad_pcb': board(part('U1', 10, 0) + part('U2', 20, 90) + part('U3', 30, 30) + part('U4', 40, 0, 'B')) };
const cpl = `Designator,Mid X,Mid Y,Layer,Rotation
U1,10.5mm,-10.2mm,Top,270
U2,20,-10,Top,90
U4,41,-10,Bottom,90
`;

// Each part: its component, and its pads and paths in the coordinates of the board
function parts({ of }) {
  const pcb = of('PCB')[0], found = {};
  for (const { id, body } of pcb.of('COMPONENT')) {
    const attrs = pcb.attrs(id), footprint = of('FOOTPRINT').find(d => d.uuid === attrs.Footprint);
    const a = body.angle * Math.PI / 180;
    const place = (x, y) => [body.x + x * Math.cos(a) - y * Math.sin(a), body.y + x * Math.sin(a) + y * Math.cos(a)];
    const numbers = path => {
      if (path[0] === 'CIRCLE') return [...place(path[1], path[2]), path[3]];
      if (Array.isArray(path[0])) return path.flatMap(numbers);
      if (path[2] === 'ARC') return [...place(path[0], path[1]), path[3], ...place(path[4], path[5])];
      const points = path.filter(v => v !== 'L');
      return points.flatMap((v, i) => (i % 2 ? [] : place(v, points[i + 1])));
    };
    found[attrs.Designator] = {
      body, attrs, device: of('DEVICE').find(d => d.uuid === attrs.Device).of('META')[0].body.attributes,
      geometry: [
        ...footprint.of('PAD').flatMap(({ body: p }) => [...place(p.centerX, p.centerY), Math.cos((p.padAngle + body.angle) * Math.PI / 90)]),
        ...footprint.of('POLY').flatMap(({ body: p }) => numbers(p.path))
      ]
    };
  }
  return found;
}
const before = parts(convert(files));
const result = convert({ ...files, 'cpl.csv': cpl }, ['--cpl', '{src}/cpl.csv']);
const after = parts(result);

test('the component has the values of the placement file', () => {
  const { x, y, angle } = after.U1.body;
  assert.ok(near(x, 10.5 * MIL) && near(y, -10.2 * MIL));
  assert.equal(angle, 270);
});
test('nothing moves on the board', () => {
  for (const ref of Object.keys(before)) {
    assert.ok(before[ref].geometry.length > 10);
    after[ref].geometry.forEach((v, i) => assert.ok(near(v, before[ref].geometry[i], 0.02), `${ref} ${i}: ${v}`));
  }
});
test('parts with one footprint that need different changes get different copies', () => {
  assert.notEqual(after.U1.attrs.Footprint, after.U2.attrs.Footprint);
  assert.equal(after.U2.attrs.Footprint, after.U3.attrs.Footprint);
  for (const p of Object.values(after)) assert.equal(p.device.Footprint, p.attrs.Footprint);
});
test('a part on the bottom side is not changed, with a warning', () => {
  assert.deepEqual([after.U4.body.x, after.U4.body.angle], [before.U4.body.x, before.U4.body.angle]);
  assert.match(result.output, /warn: cpl: U4 is on the bottom side/);
});
test('a wrong placement file is an error', () => {
  const head = 'Designator,Mid X,Mid Y,Layer,Rotation\n';
  const convertWith = rows => () => convert({ ...files, 'cpl.csv': head + rows }, ['--cpl', '{src}/cpl.csv']);
  assert.throws(convertWith('U9,1,1,Top,0\n'), /not on the board: U9/);
  assert.throws(convertWith('U1,1,,Top,0\n'), /U1 has "" as y/);
  assert.throws(convertWith('U1,1,1,Top,0\nU1,1,1,Top,0\n'), /U1 is there two times/);
});
