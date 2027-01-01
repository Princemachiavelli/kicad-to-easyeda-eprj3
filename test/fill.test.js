'use strict';
// Filled shapes stay areas, and lines keep their exact width.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const style = (width, fill) => `(stroke (width ${width}) (type solid)) ${fill} (layer "F.SilkS")`;
const shapes = prefix => [
  ['rect', '(start 0 0) (end 2 1)'], ['circle', '(center 5 0) (end 6 0)'],
  ['poly', '(pts (xy 8 0) (xy 9 0) (xy 9 1))']
].map(([kind, geometry]) => fill => `(${prefix}_${kind} ${geometry} ${fill})`);
const convertShapes = (width, fill) => {
  const text = prefix => shapes(prefix).map(make => make(style(width, fill))).join(' ');
  const { of } = convert({
    'demo.kicad_pcb': board(`${text('gr')} (footprint "F" (layer "F.Cu") (at 10 10)
      (property "Reference" "U1" (at 0 0) (layer "F.SilkS")) ${text('fp')})`)
  });
  return [of('PCB')[0], of('FOOTPRINT')[0]];
};

test('a filled shape without line width is an area only', () => {
  for (const doc of convertShapes(0, '(fill yes)')) {
    assert.equal(doc.of('FILL').length, 3);
    assert.equal(doc.of('POLY').length, 0);
    for (const { body } of doc.of('FILL')) {
      assert.equal(body.layerId, 3);
      assert.ok(Array.isArray(body.path[0]));
    }
  }
});
test('a filled shape with a line width is an area and a line', () => {
  for (const doc of convertShapes(0.12, '(fill solid)')) {
    assert.equal(doc.of('FILL').length, 3);
    assert.equal(doc.of('POLY').length, 3);
  }
});
test('a shape that is not filled is a line with the exact width', () => {
  for (const doc of convertShapes(0.12, '(fill no)')) {
    assert.equal(doc.of('FILL').length, 0);
    assert.equal(doc.of('POLY').length, 3);
    for (const { body } of doc.of('POLY')) assert.ok(near(body.width, 0.12 * MIL), String(body.width));
  }
});
test('before KiCad 6 there is no fill: a polygon is filled', () => {
  for (const doc of convertShapes(0.12, '')) assert.equal(doc.of('FILL').length, 1);
});
