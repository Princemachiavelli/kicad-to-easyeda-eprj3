'use strict';
/**
 * kicad-text.js — the texts of a board as lines, as KiCad draws them.
 *
 * EasyEDA has other fonts than KiCad, so a text gets a different width and can
 * touch pads or other texts. kicad-cli writes a Gerber file of a board that has
 * only the texts, and the lines and areas of this file go into the EasyEDA board.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { toMil } = require('./convert-util');

// What a text needs: title_block and property have values for ${...} in a text
const KEEP = new Set(['version', 'generator', 'generator_version', 'general', 'paper', 'title_block', 'layers', 'setup', 'property', 'gr_text']);

const quote = s => '"' + s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"';
const format = node => (Array.isArray(node) ? `(${node.map(format).join(' ')})` : node.t === 'str' ? quote(node.v) : node.v);

// Gerber text of one layer → { lines: [{ width, points }], areas: [points] }, in mil.
// Only what KiCad writes for texts; all other commands are an error.
function readGerber(text) {
  const lines = [], areas = [], apertures = new Map();
  let scale = null, aperture = null, at = null, area = null, newLine = true;
  const fail = word => { throw new Error(`Gerber file of the texts: "${word}" is not supported`); };
  const point = (x, y) => [toMil(x * scale), toMil(y * scale)];
  for (const raw of text.match(/%[^%]*%|[^%*]+\*/g) || []) {
    const word = raw.replace(/[%*\s]/g, '');
    let m;
    if ((m = /^FSLAX\d(\d)Y\d\1$/.exec(word))) scale = 10 ** -m[1];
    else if ((m = /^ADD(\d+)C,([\d.]+)$/.exec(word))) apertures.set(m[1], toMil(m[2]));
    else if ((m = /^D(\d{2,})$/.exec(word))) { aperture = m[1]; newLine = true; }
    else if (word === 'G36') area = [];
    else if (word === 'G37') { areas.push(...area.filter(p => p.length > 2)); area = null; newLine = true; }
    else if ((m = /^(?:G01)?X(-?\d+)Y(-?\d+)D0([12])$/.exec(word))) {
      const to = point(Number(m[1]), Number(m[2]));
      if (m[3] === '2') {
        // A line can continue where the one before it ended
        newLine = !(at && at[0] === to[0] && at[1] === to[1]) || newLine;
        if (area) area.push([to]);
      } else if (area) area[area.length - 1].push(to);
      else {
        if (!apertures.has(aperture)) fail(`D${aperture}`);
        if (newLine) lines.push({ width: apertures.get(aperture), points: [at] });
        lines[lines.length - 1].points.push(to);
        newLine = false;
      }
      at = to;
    } else if (!/^(G04.*|T[FAOD].*|MOMM|LPD|G01|G75|G90|M02)$/.test(word)) fail(word);
  }
  return { lines, areas };
}

// Layer name → readGerber() of all gr_text on this layer. `work` is an existing
// directory for temporary files.
function drawTexts(root, boardFile, kicadCli, work) {
  const only = root.filter(n => !Array.isArray(n) || KEEP.has(n[0].v));
  const layers = new Set(only.filter(n => Array.isArray(n) && n[0].v === 'gr_text')
    .map(n => n.find(it => Array.isArray(it) && it[0].v === 'layer')[1].v));
  const found = new Map();
  if (!layers.size) return found;
  const dir = fs.mkdtempSync(path.join(work, 'texts-'));
  try {
    const board = path.join(dir, 'texts.kicad_pcb');
    fs.writeFileSync(board, format(only));
    const project = boardFile.replace(/\.kicad_pcb$/i, '.kicad_pro');
    if (fs.existsSync(project)) fs.copyFileSync(project, path.join(dir, 'texts.kicad_pro'));
    for (const layer of layers) {
      const out = fs.mkdtempSync(path.join(dir, 'layer-'));
      execFileSync(kicadCli, ['pcb', 'export', 'gerbers', '--layers', layer, '-o', out + '/', board], { stdio: ['ignore', 'ignore', 'inherit'] });
      const files = fs.readdirSync(out).filter(f => !f.endsWith('.gbrjob'));
      if (files.length !== 1) throw new Error(`kicad-cli wrote ${files.length} Gerber files for the texts on ${layer}`);
      found.set(layer, readGerber(fs.readFileSync(path.join(out, files[0]), 'utf8')));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return found;
}

module.exports = { drawTexts, readGerber };
