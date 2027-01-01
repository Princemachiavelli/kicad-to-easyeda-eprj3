'use strict';
// The sheet has the size that it has in KiCad.
const test = require('node:test');
const assert = require('node:assert/strict');
const { schematic, convert, near } = require('./helper');

const UNIT = 0.254; // mm
const sheet = paper => {
  const { of, output } = convert({ 'demo.kicad_sch': schematic('(text "T" (at 25.4 25.4 0))', paper) });
  const page = of('SCH_PAGE')[0];
  const points = page.of('POLY').flatMap(r => r.body.points);
  const xs = points.map(p => p.x * UNIT), ys = points.map(p => p.y * UNIT);
  const text = page.of('TEXT').find(r => r.body.value === 'T').body;
  return { output, text, width: Math.max(...xs) + Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) + 20, lowest: Math.max(...ys) };
};

test('a sheet of a user size has a frame of that size', () => {
  const { width, height, lowest, output } = sheet('"User" 515 297');
  assert.ok(near(width, 515, 0.01) && near(height, 297, 0.01), `${width} x ${height}`);
  assert.ok(Math.abs(lowest + 10) < 1.3, String(lowest)); // the origin is at the bottom of the sheet
  assert.ok(!output.includes('warn:'), output);
});
test('points on the 50 mil grid stay on the grid', () => {
  for (const paper of ['"User" 515 297', '"A4" portrait']) assert.ok(near(sheet(paper).text.y % 5, 0, 1e-6));
});
test('a portrait sheet is taller than wide', () => {
  const { width, height } = sheet('"A4" portrait');
  assert.ok(near(width, 210, 0.01) && near(height, 297, 0.01), `${width} x ${height}`);
});
test('an unknown paper gives a warning and an A4 sheet', () => {
  const { width, output } = sheet('"B7"');
  assert.ok(near(width, 297, 0.01));
  assert.match(output, /unknown paper "B7"/);
});
