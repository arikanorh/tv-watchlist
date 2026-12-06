// Weekend / holiday closure and the stock-perp helpers (core.js). Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import TVCore from '../core.js';

const { usClosed, nyDate, perpCandidates, perpMatches, perpChange } = TVCore;
const et = (y, mo, d, h, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h + 5, mi));   // EST (UTC-5): Nov–Mar dates below

test('weekend: Fri 20:00 ET to Sun 20:00 ET', () => {
  assert.equal(usClosed(et(2026, 12, 4, 19, 59)), false, 'Fri post-market');
  assert.equal(usClosed(et(2026, 12, 4, 20, 0)), true, 'Fri 20:00');
  assert.equal(usClosed(et(2026, 12, 5, 12)), true, 'Sat');
  assert.equal(usClosed(et(2026, 12, 6, 19, 59)), true, 'Sun before 20:00');
  assert.equal(usClosed(et(2026, 12, 6, 20, 0)), false, 'Sun 20:00 overnight opens');
  assert.equal(usClosed(et(2026, 12, 8, 12)), false, 'Tue');
});

test('holidays close from 20:00 ET the evening before to 20:00 ET on the day', () => {
  assert.equal(nyDate(et(2026, 12, 25, 12)), '2026-12-25');
  assert.equal(usClosed(et(2026, 12, 24, 19, 59)), false, 'Christmas Eve post-market');
  assert.equal(usClosed(et(2026, 12, 24, 20, 0)), true, 'Christmas Eve 20:00 (overnight for the 25th)');
  assert.equal(usClosed(et(2026, 12, 25, 3)), true);
  assert.equal(usClosed(et(2026, 12, 25, 12)), true, 'Christmas Day');
  assert.equal(usClosed(et(2027, 1, 17, 21)), true, 'Sunday night before MLK day');
  assert.equal(usClosed(et(2027, 1, 18, 19, 59)), true, 'MLK day');
  assert.equal(usClosed(et(2027, 1, 18, 20, 0)), false, 'MLK evening: overnight for Tuesday');
  assert.equal(usClosed(et(2026, 12, 23, 21)), false, 'an ordinary weekday night');
});

test('perp candidates and the price sanity check', () => {
  assert.deepEqual(perpCandidates('NVDA'), ['BINANCE:NVDAUSDT.P', 'OKX:NVDAUSDT.P', 'BITGET:NVDAUSDT.P']);
  assert.equal(perpMatches(178.4, 180.6), true);
  assert.equal(perpMatches(178.4, 0.42), false, 'a crypto token sharing the ticker');
  assert.equal(perpMatches(100, 125), false);
  assert.equal(perpMatches(null, 100), false);
  assert.equal(perpChange(200, 202).toFixed(2), '1.00');
  assert.equal(perpChange(0, 202), null);
});
