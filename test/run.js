#!/usr/bin/env node
'use strict';
// Run every test/*.test.js in its own process; fail when one of them fails.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const failed = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort().filter(f => {
  console.log(`\n== ${f}`);
  return spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: 'inherit' }).status !== 0;
});
if (failed.length) {
  console.error(`\nFailed: ${failed.join(', ')}`);
  process.exit(1);
}
