// Alert triggering, follow pairs and note text (core.js, shared by the page and the relay). Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import TVCore from '../core.js';

const { armLine, armed, crossed, checkLines, fireLine, followFire, followDue, followPair, logNote, noteText, oneFollow, fmtPrice, fmtStep, niceStep, usPhase, alertBucket } = TVCore;
const T0 = Date.UTC(2026, 11, 1, 15, 0);   // Tue 1 Dec 2026, 10:00 ET
const MIN = 60000;
const alert = (p, d, extra = {}) => ({ id: 'a' + p, t: 0, p, k: 'alert', d, ...extra });
const pair = (center, step, g = 'g1', extra = {}) => [
  { id: g + 'l', g, s: step, k: 'follow', t: 0, p: center - step, d: -1, ...extra },
  { id: g + 'h', g, s: step, k: 'follow', t: 0, p: center + step, d: 1, ...extra },
];

test('armLine waits for the crossing away from the current price', () => {
  assert.equal(armLine({ p: 100, k: 'alert' }, 90).d, 1);
  assert.equal(armLine({ p: 100, k: 'alert' }, 110).d, -1);
  assert.equal(armLine({ p: 100, k: 'alert' }, 100).d, 1, 'at the level: waits for up');
  assert.equal(armLine({ p: 100, k: 'alert' }, null).d, 1, 'no price: up');
  const ln = armLine({ p: 100, k: 'alert', d: -1, hit: 1, ack: 2, at: 99 }, 90);
  assert.deepEqual([ln.hit, ln.ack, ln.at, ln.d], [undefined, undefined, undefined, 1], 're-arm clears the fire');
  assert.equal('d' in armLine({ p: 100, d: 1 }, 90), false, 'a plain line has no direction');
});

test('armed / crossed', () => {
  assert.equal(armed(alert(100, 1)), true);
  assert.equal(armed(alert(100, 1, { hit: 1 })), false);
  assert.equal(armed({ p: 100, d: 1 }), false, 'no kind');
  assert.equal(armed({ p: 100, k: 'alert' }), false, 'no direction');
  assert.equal(crossed(alert(100, 1), 100), true, 'touching counts');
  assert.equal(crossed(alert(100, 1), 99.99), false);
  assert.equal(crossed(alert(100, -1), 100), true);
  assert.equal(crossed(alert(100, -1), 100.01), false);
});

test('an alert fires once when crossed and logs one note', () => {
  const doc = { lines: { 'TVC:VIX': [alert(20, 1)] } };
  assert.equal(checkLines(doc, { 'TVC:VIX': 19.9 }, { now: T0 }), 0, 'not crossed yet');
  assert.equal(doc.notifLog.length, 0);
  assert.equal(checkLines(doc, { 'TVC:VIX': 20.3 }, { now: T0, chg: () => 5.234 }), 1);
  const ln = doc.lines['TVC:VIX'][0];
  assert.equal(ln.hit, T0); assert.equal(ln.at, 20.3);
  assert.equal(doc.notifLog.length, 1);
  const e = doc.notifLog[0];
  assert.equal(e.key, 'l:TVC:VIX:a20');
  assert.deepEqual({ kind: e.kind, dir: e.dir, lvl: e.lvl, px: e.px, chg: e.chg, msg: e.msg, sub: e.sub },
    { kind: 'alert', dir: 1, lvl: 20, px: 20.3, chg: 5.23, msg: 'Alert: crossed above 20.00', sub: 'at 20.30' });
  assert.deepEqual(noteText(e), { title: 'VIX above 20', body: 'VIX 20.3 +5.2%' });
  assert.equal(checkLines(doc, { 'TVC:VIX': 25 }, { now: T0 + MIN }), 0, 'fired alerts stay passive');
  assert.equal(doc.notifLog.length, 1);
});

test('a downward alert and the price jumping past it', () => {
  const doc = { lines: { 'NASDAQ:NVDA': [alert(161.38, -1)] } };
  assert.equal(checkLines(doc, { 'NASDAQ:NVDA': 150 }, { now: T0 }), 1);
  assert.deepEqual(noteText(doc.notifLog[0]), { title: 'NVDA below 161.38', body: 'NVDA 150' });
});

test('buy / sell points fire like alerts with their own note', () => {
  const doc = { lines: { 'NASDAQ:NBIS': [{ id: 'b', p: 132.96, k: 'buy', d: -1 }, { id: 's', p: 200, k: 'sell', d: 1 }] } };
  assert.equal(checkLines(doc, { 'NASDAQ:NBIS': 132.5 }, { now: T0, chg: () => -1.04 }), 1);
  const e = doc.notifLog[0];
  assert.equal(e.msg, 'Buy point reached 132.96');
  assert.deepEqual(noteText(e), { title: 'NBIS buy 132.96', body: 'NBIS 132.5 −1.0%' });
  assert.equal(doc.lines['NASDAQ:NBIS'][1].hit, undefined, 'the sell point is untouched');
});

test('symbols without a price, plain lines and missing lines are skipped', () => {
  const doc = { lines: { 'A:X': [alert(1, 1)], 'A:Y': [{ id: 'p', p: 1, d: 1 }], 'A:Z': null } };
  assert.equal(checkLines(doc, { 'A:Y': 5, 'A:Z': 5 }, { now: T0 }), 0);
  assert.equal(checkLines({}, { 'A:X': 5 }), 0, 'a doc without lines');
});

test("only: 'other' leaves follow pairs alone, only: 'follow' leaves alerts alone", () => {
  const mk = () => ({ lines: { 'TVC:VIX': [...pair(20, 0.5), alert(19, -1)] } });
  const a = mk();
  assert.equal(checkLines(a, { 'TVC:VIX': 18.9 }, { now: T0, only: 'other' }), 1);
  assert.equal(a.lines['TVC:VIX'][2].hit, T0);
  assert.deepEqual(a.lines['TVC:VIX'].slice(0, 2).map(x => x.p), [19.5, 20.5], 'pair not moved');
  const b = mk();
  assert.equal(checkLines(b, { 'TVC:VIX': 18.9 }, { now: T0, only: 'follow' }), 1);
  assert.equal(b.lines['TVC:VIX'][2].hit, undefined, 'alert not fired');
});

test('a follow pair re-centres on the crossed level', () => {
  const doc = { lines: { 'TVC:VIX': pair(20, 0.5) } };
  assert.equal(checkLines(doc, { 'TVC:VIX': 19.45 }, { now: T0 }), 1);
  const [lo, hi] = followPair(doc.lines['TVC:VIX'], 'g1');
  assert.deepEqual([lo.p, lo.d, hi.p, hi.d], [19, -1, 20, 1]);
  const e = doc.notifLog[0];
  assert.equal(e.key, `f:TVC:VIX:g1:${Math.round(19.5 / 0.5)}:${Math.floor(T0 / MIN)}`);
  assert.deepEqual({ kind: e.kind, dir: e.dir, lvl: e.lvl, px: e.px, lo: e.lo, hi: e.hi, note: e.note }, { kind: 'follow', dir: -1, lvl: 19.5, px: 19.45, lo: 19, hi: 20, note: true });
  assert.equal(e.msg, 'Follow ±0.5: crossed below 19.50');
  assert.equal(e.sub, 'at 19.45 · now 19.00 / 20.00');
  assert.deepEqual(noteText(e), { title: 'VIX below 19.5', body: 'VIX 19.45' });
  assert.equal(lo.na, T0); assert.equal(hi.na, T0);
});

test('a follow pair steps on past several levels at once', () => {
  const doc = { lines: { 'TVC:VIX': pair(20, 0.5) } };
  checkLines(doc, { 'TVC:VIX': 21.8 }, { now: T0 });   // crossed 20.5 up, then 21.0, 21.5 passed too
  assert.deepEqual(followPair(doc.lines['TVC:VIX'], 'g1').map(x => x.p), [21, 22]);
  assert.equal(doc.notifLog.length, 1, 'one note for the jump');
  assert.equal(doc.notifLog[0].lvl, 20.5);
});

test('steps keep clean prices (no float drift)', () => {
  const doc = { lines: { 'BINANCE:X': pair(1, 0.1) } };
  checkLines(doc, { 'BINANCE:X': 1.55 }, { now: T0 });
  assert.deepEqual(followPair(doc.lines['BINANCE:X'], 'g1').map(x => x.p), [1.4, 1.6]);
});

test('a broken step does not hang the check', () => {
  for (const s of [0, -1]) {
    const doc = { lines: { 'A:X': pair(10, 1).map(x => ({ ...x, s })) } };
    checkLines(doc, { 'A:X': 50 }, { now: T0 });
    assert.equal(doc.notifLog.length, 1);
  }
});

test('the notify period keeps moves quiet, then sends the latest one', () => {
  const doc = { lines: { 'TVC:VIX': pair(20, 0.5, 'g1', { n: 5, na: T0 - MIN }) } };
  assert.equal(checkLines(doc, { 'TVC:VIX': 20.6 }, { now: T0 }), 1, 'the pair moved');
  assert.equal(doc.notifLog.length, 0, '…but no note inside the period');
  assert.deepEqual(followPair(doc.lines['TVC:VIX'], 'g1').map(x => x.p), [20, 21]);
  checkLines(doc, { 'TVC:VIX': 21.1 }, { now: T0 + MIN });
  assert.deepEqual(doc.lines['TVC:VIX'][0].nt, { lvl: 21, dir: 1, px: 21.1, c: 21 }, 'the latest trigger is kept');
  assert.equal(checkLines(doc, {}, { now: T0 + 2 * MIN }), 0, 'still inside the period');
  assert.equal(checkLines(doc, {}, { now: T0 + 4 * MIN, only: 'other' }), 0, "'other' never sends follow notes");
  assert.equal(checkLines(doc, {}, { now: T0 + 4 * MIN }), 1, 'period over: sent');
  assert.equal(doc.notifLog.length, 1);
  assert.equal(doc.notifLog[0].lvl, 21);
  assert.equal(doc.notifLog[0].px, 21.1);
  for (const x of doc.lines['TVC:VIX']) { assert.equal(x.nt, undefined); assert.equal(x.na, T0 + 4 * MIN); }
  assert.deepEqual(followDue(doc, { now: T0 + 60 * MIN }), [], 'nothing left to send');
});

test('a forced (debounced) follow line fires even when the price is back inside, once per pair', () => {
  const doc = { lines: { 'TVC:VIX': pair(20, 0.5) } };
  const force = new Set(['g1l', 'g1h']);
  assert.equal(checkLines(doc, { 'TVC:VIX': 19.8 }, { now: T0, only: 'follow', force }), 1);
  assert.equal(doc.notifLog.length, 1);
  assert.equal(doc.notifLog[0].lvl, 19.5, 'the first forced line (the lower one) fired');
  assert.deepEqual(followPair(doc.lines['TVC:VIX'], 'g1').map(x => x.p), [19, 20]);
});

test('a crossed line wins over a forced one of the same pair', () => {
  const doc = { lines: { 'TVC:VIX': pair(20, 0.5) } };
  checkLines(doc, { 'TVC:VIX': 20.7 }, { now: T0, only: 'follow', force: new Set(['g1l']) });
  assert.equal(doc.notifLog.length, 1);
  assert.equal(doc.notifLog[0].dir, 1, 'fired upwards on the crossed upper line');
});

test('followFire keeps the quiet trigger on both lines and reports the pair', () => {
  const doc = { lines: { 'A:X': pair(10, 1, 'g', { n: 60, na: T0 }) } };
  const ln = doc.lines['A:X'][1];
  const r = followFire(doc, 'A:X', ln, 11.2, { now: T0 + MIN });
  assert.equal(r.note, null);
  assert.equal(r.pair.length, 2);
  assert.ok(r.pair.every(x => x.nt && x.nt.lvl === 11));
});

test('fireLine marks the line and logs its note', () => {
  const doc = {}, ln = { id: 'z', p: 5, k: 'sell', d: 1 };
  const e = fireLine(doc, 'X:Y', ln, 5.5, { now: T0 });
  assert.equal(ln.hit, T0); assert.equal(ln.at, 5.5);
  assert.equal(doc.notifLog[0].key, 'l:X:Y:z');
  assert.equal(e.msg, 'Sell point reached 5.00');
});

test('logNote: once per key, newest first, capped, text trimmed', () => {
  const doc = {};
  assert.equal(logNote(doc, { key: 'a', msg: 'x'.repeat(200), sub: 'y'.repeat(200) }), true);
  assert.equal(logNote(doc, { key: 'a', msg: 'again' }), false);
  assert.equal(doc.notifLog[0].msg.length, 140); assert.equal(doc.notifLog[0].sub.length, 160);
  for (let i = 0; i < 120; i++) logNote(doc, { key: 'k' + i, msg: '' });
  assert.equal(doc.notifLog.length, 100);
  assert.equal(doc.notifLog[0].key, 'k119');
});

test('oneFollow keeps the newest pair of each symbol', () => {
  const old = (1000).toString(36), neu = (99999999).toString(36);
  const lines = { 'A:X': [...pair(10, 1, old), ...pair(12, 1, neu), alert(3, 1)], 'A:Y': pair(1, 0.1, old) };
  oneFollow(lines);
  assert.deepEqual([...new Set(lines['A:X'].filter(x => x.k === 'follow').map(x => x.g))], [neu]);
  assert.equal(lines['A:X'].length, 3, 'other lines stay');
  assert.equal(lines['A:Y'].length, 2);
});

test('noteText: every kind, trailing zeros, older entries, earnings', () => {
  assert.deepEqual(noteText({ sym: 'TVC:VIX', kind: 'follow', dir: 1, lvl: 88, px: 88.1, chg: 5.2 }), { title: 'VIX above 88', body: 'VIX 88.1 +5.2%' });
  assert.deepEqual(noteText({ sym: 'TVC:VIX', kind: 'alert', dir: -1, lvl: 20.5, px: 20.45, chg: 0 }), { title: 'VIX below 20.5', body: 'VIX 20.45 +0.0%' });
  assert.deepEqual(noteText({ sym: 'NASDAQ:NBIS', kind: 'sell', lvl: 1234.5, px: 1240 }), { title: 'NBIS sell 1,234.5', body: 'NBIS 1,240' });
  assert.deepEqual(noteText({ sym: 'BINANCE:PEPEUSDT', kind: 'alert', dir: 1, lvl: 0.0000123, px: 0.00001234 }), { title: 'PEPEUSDT above 0.0000123', body: 'PEPEUSDT 0.00001234' });
  // entries without the numbers as fields (before v15.5)
  assert.deepEqual(noteText({ sym: 'TVC:US10Y', kind: 'alert', msg: 'Alert: crossed above 4.87', sub: 'at 4.88' }), { title: 'US10Y above 4.87', body: 'US10Y 4.88' });
  assert.deepEqual(noteText({ sym: 'TVC:VIX', kind: 'follow', msg: 'Follow ±0.5: crossed below 26.68', sub: 'at 26.64 · now 26.18 / 27.18' }), { title: 'VIX below 26.68', body: 'VIX 26.64' });
  assert.deepEqual(noteText({ sym: 'NASDAQ:NBIS', msg: 'Buy point reached 1,132.96', sub: 'at 1,130.00' }), { title: 'NBIS buy 1,132.96', body: 'NBIS 1,130' });
  assert.deepEqual(noteText({ sym: 'NASDAQ:APP', kind: 'earn', msg: 'Earnings beat', sub: 'EPS 4.30 vs 4.03' }), { title: 'APP earnings beat', body: 'EPS 4.30 vs 4.03' });
  assert.deepEqual(noteText({ sym: 'X', msg: 'Something', sub: '' }), { title: 'X · Something', body: '' });
});

test('fmtPrice / fmtStep / niceStep', () => {
  assert.equal(fmtPrice(1234.5), '1,234.50');
  assert.equal(fmtPrice(0), '0.00');
  assert.equal(fmtPrice(0.0005436), '0.0005436');
  assert.equal(fmtPrice(0.0302), '0.03020');
  assert.equal(fmtPrice(3.2e12), '3.20T');
  assert.equal(fmtPrice(-4.5e9), '-4.50B');
  assert.equal(fmtPrice(null), '');
  assert.equal(fmtPrice(NaN), '');
  assert.equal(fmtStep(0.5), '0.5');
  assert.equal(fmtStep('0.30000000004'), '0.3');
  assert.deepEqual([0.5, 1.6, 3, 4, 8, 120].map(niceStep), [0.5, 2, 2.5, 5, 10, 100]);
});

test('usPhase follows New York time, DST included', () => {
  const at = (iso, want) => assert.equal(usPhase(new Date(iso)), want, iso);
  // Tue 1 Dec 2026 (EST, UTC−5)
  at('2026-12-01T08:59Z', 'night'); at('2026-12-01T09:00Z', 'pre'); at('2026-12-01T14:29Z', 'pre'); at('2026-12-01T14:30Z', 'open');
  at('2026-12-01T20:59Z', 'open'); at('2026-12-01T21:00Z', 'post'); at('2026-12-02T00:59Z', 'post'); at('2026-12-02T01:00Z', 'night');
  // weekend: Fri 20:00 ET → Sun 20:00 ET closed
  at('2026-12-05T00:59Z', 'post'); at('2026-12-05T01:00Z', 'closed'); at('2026-12-06T15:00Z', 'closed'); at('2026-12-07T00:59Z', 'closed'); at('2026-12-07T01:00Z', 'night');
  // summer (EDT, UTC−4)
  at('2026-07-01T13:30Z', 'open'); at('2026-07-01T13:29Z', 'pre');
  assert.equal(alertBucket(T0 + 59999), alertBucket(T0));
  assert.equal(alertBucket(T0 + 60000), alertBucket(T0) + 1);
});

// ---- Wicks between checks (6 Dec 2026: ETH wicked above a follow line for under a minute, no note) ----
const { wickOf } = TVCore;
const S = ms => ms / 1000;   // bar times are seconds

test('armLine records when the line was armed', () => {
  assert.equal(armLine({ p: 100, k: 'alert' }, 90, T0).ar, T0);
  assert.equal('ar' in armLine({ p: 100, ar: T0 }, 90, T0), false, 'a plain line has no arm time');
});

test('wickOf: the extreme past the line in bars since the previous check', () => {
  const up = alert(100, 1), dn = alert(90, -1);
  const bars = [[S(T0 - 2 * MIN), 101, 95], [S(T0), 100.5, 89], [S(T0 + MIN), 99, 92]];
  assert.equal(wickOf(up, bars, T0 + 10000), 100.5, 'the bar of the previous check counts, older ones not');
  assert.equal(wickOf(dn, bars, T0 + 10000), 89);
  assert.equal(wickOf(up, bars, T0 + MIN), null, 'nothing past the line since then');
  assert.equal(wickOf(up, bars, null), null, 'no previous check: no wicks');
  assert.equal(wickOf(alert(100, 1, { ar: T0 + 5000 }), bars, T0 - 5 * MIN), null, 'not the minute it was armed in, nor before');
  assert.equal(wickOf(alert(100, 1, { hit: 1 }), bars, T0), null, 'fired lines are passive');
});

test('checkLines fires an alert on a wick at its extreme, the price back below', () => {
  const doc = { lines: { 'BINANCE:ETHUSDT': [alert(1450.38, 1)] } };
  const bars = { 'BINANCE:ETHUSDT': [[S(T0), 1440, 1420], [S(T0 + MIN), 1455.2, 1425]] };
  assert.equal(checkLines(doc, { 'BINANCE:ETHUSDT': 1428.91 }, { now: T0 + 2 * MIN }), 0, 'the snapshot alone misses it');
  assert.equal(checkLines(doc, { 'BINANCE:ETHUSDT': 1428.91 }, { now: T0 + 2 * MIN, bars, since: T0 + 30000 }), 1);
  const ln = doc.lines['BINANCE:ETHUSDT'][0];
  assert.equal(ln.at, 1455.2);
  assert.equal(doc.notifLog[0].px, 1455.2);
});

test('a wick through a follow line re-centres the pair on that level at the current price', () => {
  const doc = { lines: { 'BINANCE:ETHUSDT': pair(1400.38, 50) } };
  const bars = { 'BINANCE:ETHUSDT': [[S(T0 + MIN), 1455.2, 1425]] };
  assert.equal(checkLines(doc, { 'BINANCE:ETHUSDT': 1428.91 }, { now: T0 + 2 * MIN, bars, since: T0 }), 1);
  assert.deepEqual(doc.lines['BINANCE:ETHUSDT'].map(x => [x.p, x.d]), [[1400.38, -1], [1500.38, 1]]);
  assert.equal(doc.notifLog[0].kind, 'follow');
  assert.equal(doc.notifLog[0].lvl, 1450.38);
});
