'use strict';
/**
 * cli-project.js — the "convert" command, for scripts/convert-kicad.js and for
 * the standalone build (scripts/browser/entry.js).
 */
const { parseArgs, printHelp, die } = require('./utils');
const { convertProject } = require('./convert-project');

const SCHEMA = [
  { name: 'project-name', hasValue: true, desc: 'Override project name' },
  { name: 'pour-fineness', hasValue: true, desc: 'Widest pen for copper pours in mil, 1-8 (default 8; always below the minimum width of the zone)' },
  { name: 'bom', hasValue: true, desc: 'BOM for JLCPCB (CSV: Designator, JLCPCB Part #, Manufacturer Part): adds the part numbers' },
  { name: 'cpl', hasValue: true, desc: 'Placement file for JLCPCB (CSV: Designator, Mid X, Mid Y, Layer, Rotation): uses its positions and rotations' },
  { name: 'kicad-cli', hasValue: true, desc: 'The kicad-cli program: converts the texts of the board to lines, in the font of KiCad' }
];
const ARGUMENTS = 'convert <KiCadProjectDir> <eprj3Dir | file.epro2> [options]';

const printProjectHelp = script => printHelp(`${script} ${ARGUMENTS}`, SCHEMA);

// argv: what follows "convert"
async function cliProject(script, argv) {
  const { opts, positional } = parseArgs(argv, SCHEMA);
  const [srcArg, dstArg] = positional;
  if (!srcArg || !dstArg) { printProjectHelp(script); die('Missing <KiCadProjectDir> or the output', 1); }
  const result = await convertProject(srcArg, dstArg, {
    projectName: opts['project-name'] ? String(opts['project-name']) : undefined,
    pourFineness: opts['pour-fineness'] === undefined ? 8 : Number(opts['pour-fineness']),
    bom: opts.bom,
    cpl: opts.cpl,
    kicadCli: opts['kicad-cli'],
    log: msg => console.log(msg)
  });
  if (result.warnings > 30) console.warn(`  warn: ... ${result.warnings} warnings total`);
  if (result.failures.length) {
    console.error(`\n${result.failures.length} PCB(s) failed; the remaining project was written.`);
    process.exitCode = 1;
  }
}

module.exports = { ARGUMENTS, cliProject, printProjectHelp };
