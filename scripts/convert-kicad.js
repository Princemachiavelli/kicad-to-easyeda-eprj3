#!/usr/bin/env node
'use strict';
/**
 * convert-kicad.js — Convert a KiCad project (.kicad_pro + .kicad_sch + .kicad_pcb)
 *                    into an eprj3 project.
 *
 * Usage:
 *   node scripts/convert-kicad.js convert <KiCadProjectDir> <eprj3Dir> [--project-name <name>]
 *
 * The converter emits:
 *   - <dst>/<name>.eprj3                    project index
 *   - <dst>/sch/<Schematic1>/{P1.esch2,<name>.ecfg,<name>.evar}
 *         .esch2 embeds one SYMBOL doc + one DEVICE doc per used lib_id, then the
 *         SCH_PAGE doc whose DOCHEAD uuid equals the index' sheet uuid
 *   - <dst>/pcb/<PCB1>.epcb2
 *         embeds FOOTPRINT + DEVICE docs per used footprint, then the PCB doc
 *         (uuid == index' pcb uuid)
 *
 * Primitive coverage (per KiCad file-format docs → EasyEDA file-format docs):
 *   Schematic: wire→WIRE+LINE, bus→BUS+LINE, bus_entry→BUSENTRY,
 *     junction→wire split only (no dot), no_connect→attribute of the pin,
 *     label→NET attr, global_label→net flag, hierarchical_label→net port,
 *     text/text_box→TEXT(+RECT), polyline/rectangle/circle/arc/bezier→POLY/RECT/
 *     CIRCLE/ARC/BEZIER, image→OBJ, hierarchical sheet→reuse block COMPONENT
 *     (SYMBOL docType 17) linked to the child schematic,
 *     symbol→COMPONENT(+ATTR)
 *   PCB: segment→LINE (copper track), arc(track)→ARC, via→VIA, footprint→FOOTPRINT doc
 *     + COMPONENT + PAD_NET, gr_line→LINE, gr_arc→ARC (Edge.Cuts arcs are
 *     flattened and chained into one outline), gr_rect/gr_poly/gr_circle/
 *     bezier/gr_curve→POLY (sampled; the host outline decoder rejects 'C'),
 *     gr_text→STRING, zone→POUR+POURED (keepout→REGION),
 *     dimension→DIMENSION, Edge.Cuts→POLY BOARD_OUTLINE
 * Not migrated: 3D models, net classes, SPICE models, custom rules; anything
 * unrecognized is skipped with a warning.
 *
 * The conversion flow lives in lib/convert-project.js (shared with the
 * browser/standalone build); this file is only the Node CLI wrapper.
 */

const { die } = require('./lib/utils');
const { cliProject, printProjectHelp } = require('./lib/cli-project');

async function main() {
  const sub = process.argv[2];
  if (!sub || sub === 'help') { printProjectHelp('convert-kicad.js'); process.exit(sub ? 0 : 1); }
  if (sub !== 'convert') die(`Unknown command: ${sub}`);
  await cliProject('convert-kicad.js', process.argv.slice(3));
}

main().catch(err => die(err.stack || err.message, 1));
