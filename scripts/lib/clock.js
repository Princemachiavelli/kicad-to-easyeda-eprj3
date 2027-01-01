'use strict';
/**
 * clock.js — the time and the random IDs of a conversion.
 *
 * With the environment variable SOURCE_DATE_EPOCH (seconds since 1970, see
 * https://reproducible-builds.org/specs/source-date-epoch/) the same input files
 * give the same output files: all times are this time in UTC, and the IDs come
 * from the content of the input files.
 */
const crypto = require('crypto');

const epoch = typeof process === 'object' && process.env ? process.env.SOURCE_DATE_EPOCH : undefined;
const fixed = epoch !== undefined && epoch !== '';
if (fixed && !/^\d+$/.test(epoch)) throw new Error(`SOURCE_DATE_EPOCH is not a number of seconds: "${epoch}"`);

let seed = '', count = 0;

// contents: of all input files
function seedIds(contents) {
  if (!fixed) return;
  const hash = crypto.createHash('sha256');
  for (const c of contents) hash.update(crypto.createHash('sha256').update(c).digest());
  seed = hash.digest('hex');
  count = 0;
}

// `length` hexadecimal digits, at most 64
function randomHex(length) {
  if (!fixed) return crypto.randomBytes(length).toString('hex').slice(0, length);
  return crypto.createHash('sha256').update(`${seed} ${count++}`).digest('hex').slice(0, length);
}

// Milliseconds since 1970
const now = () => (fixed ? Number(epoch) * 1000 : Date.now());

// [year, month, day, hours, minutes, seconds]: local time, or UTC for a fixed time
function timeParts(ms = now()) {
  const d = new Date(ms);
  return fixed
    ? [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
    : [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
}

// ['2026-01-31', '23:59:59']
function dateAndTime(ms) {
  const parts = timeParts(ms).map(n => String(n).padStart(2, '0'));
  return [parts.slice(0, 3).join('-'), parts.slice(3).join(':')];
}

module.exports = { seedIds, randomHex, now, timeParts, dateAndTime };
