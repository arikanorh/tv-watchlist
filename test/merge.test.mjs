// Three-way sync merge (core.js syncMerge): base = the version this device last saw, local = this device, remote = the
// room's copy. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import TVCore from '../core.js';

const { syncMerge, mergeList, m3, m3obj, m3ids, sameJ, stableJson, docPart } = TVCore;
const clone = x => structuredClone(x);
const list = (id, groups, extra = {}) => ({ id, name: id.toUpperCase(), summary: true, groups: groups.map(([name, symbols]) => ({ name, symbols })), ...extra });
const doc = (o = {}) => docPart({ lists: [list('abd', [['', ['NASDAQ:NVDA', 'NASDAQ:AAPL']], ['AI', ['NASDAQ:NBIS']]]), list('krip', [['', ['BINANCE:BTCUSDT']]])], ...o });
const syms = (d, id) => d.lists.find(l => l.id === id).groups.flatMap(g => g.symbols);
const edit = (d, fn) => { const x = clone(d); fn(x); return x; };
const abd = d => d.lists.find(l => l.id === 'abd');

test('helpers: stable JSON, m3 picks whichever side changed', () => {
  assert.equal(stableJson({ b: 1, a: { d: 1, c: 2 } }), stableJson({ a: { c: 2, d: 1 }, b: 1 }));
  assert.ok(sameJ(undefined, null));
  assert.equal(m3(1, 1, 2), 2, 'remote changed');
  assert.equal(m3(1, 3, 1), 3, 'local changed');
  assert.equal(m3(1, 3, 3), 3, 'same change');
  assert.equal(m3(1, 3, 4), 3, 'both: local by default');
  assert.equal(m3(1, 3, 4, (l, r) => r), 4, 'both: tie');
  assert.deepEqual(m3obj({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 }, { b: 2, d: 5 }), { b: 3, c: 4, d: 5 }, 'a dropped remotely, b changed locally, c / d added');
  const id = x => x.id;
  assert.deepEqual(m3ids([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 2 }, { id: 4 }], id).map(id), [2, 4, 3], "remote's order, local additions after, 1 removed remotely");
});

test('no local edits: the remote copy wins whole', () => {
  const b = doc(), r = edit(b, d => { abd(d).groups[0].symbols.push('NYSE:IBM'); d.flags = { 'NASDAQ:NVDA': 'red' }; d.sort = 'chg'; });
  const m = syncMerge(b, clone(b), r);
  assert.deepEqual(m.lists, r.lists);
  assert.deepEqual(m.flags, r.flags);
  assert.equal(m.sort, 'chg');
});

test('symbols added on both devices are all kept, each in its group', () => {
  const b = doc();
  const l = edit(b, d => abd(d).groups[1].symbols.push('NASDAQ:CRWV'));
  const r = edit(b, d => abd(d).groups[0].symbols.push('NYSE:IBM'));
  const m = syncMerge(b, l, r);
  assert.deepEqual(abd(m).groups, [{ name: '', symbols: ['NASDAQ:NVDA', 'NASDAQ:AAPL', 'NYSE:IBM'] }, { name: 'AI', symbols: ['NASDAQ:NBIS', 'NASDAQ:CRWV'] }]);
});

test('a symbol removed on one device stays removed while the other adds one (the v15.0 bug)', () => {
  const b = doc();
  const l = edit(b, d => { abd(d).groups[0].symbols = ['NASDAQ:NVDA']; });   // AAPL removed here
  const r = edit(b, d => abd(d).groups[1].symbols.push('NASDAQ:CRWV'));     // CRWV added on the other device
  const m = syncMerge(b, l, r);
  assert.deepEqual(syms(m, 'abd'), ['NASDAQ:NVDA', 'NASDAQ:NBIS', 'NASDAQ:CRWV']);
  const m2 = syncMerge(b, r, l);   // the same from the other device's side
  assert.deepEqual(new Set(syms(m2, 'abd')), new Set(syms(m, 'abd')));
});

test('a symbol moved to another group on one side and kept on the other', () => {
  const b = doc();
  const l = edit(b, d => { abd(d).groups[0].symbols = ['NASDAQ:NVDA']; abd(d).groups[1].symbols.push('NASDAQ:AAPL'); });
  const r = edit(b, d => abd(d).groups[0].symbols.push('NYSE:IBM'));
  const m = syncMerge(b, l, r);
  assert.deepEqual(abd(m).groups, [{ name: '', symbols: ['NASDAQ:NVDA', 'NYSE:IBM'] }, { name: 'AI', symbols: ['NASDAQ:NBIS', 'NASDAQ:AAPL'] }]);
});

test('a renamed list keeps the symbols the other device added', () => {
  const b = doc();
  const l = edit(b, d => { abd(d).name = 'USA'; });
  const r = edit(b, d => abd(d).groups[0].symbols.push('NYSE:IBM'));
  const m = syncMerge(b, l, r);
  assert.equal(abd(m).name, 'USA');
  assert.ok(syms(m, 'abd').includes('NYSE:IBM'));
});

test('a new section on one side, new symbols on the other', () => {
  const b = doc();
  const l = edit(b, d => abd(d).groups.push({ name: 'Section', symbols: ['NASDAQ:MSFT'] }));
  const r = edit(b, d => abd(d).groups[1].symbols.push('NASDAQ:CRWV'));
  const m = syncMerge(b, l, r);
  assert.deepEqual(abd(m).groups.map(g => g.name), ['', 'AI', 'Section']);
  assert.deepEqual(abd(m).groups[2].symbols, ['NASDAQ:MSFT']);
  assert.ok(abd(m).groups[1].symbols.includes('NASDAQ:CRWV'));
});

test('new lists from both devices, a deleted one, and a list deleted here but edited there', () => {
  const b = doc();
  const l = edit(b, d => { d.lists.push(list('mine', [['', ['A:X']]])); d.lists = d.lists.filter(x => x.id !== 'krip'); });
  const r = edit(b, d => d.lists.push(list('theirs', [['', ['A:Y']]])));
  assert.deepEqual(syncMerge(b, l, r).lists.map(x => x.id), ['abd', 'theirs', 'mine'], 'krip deleted here, untouched there: gone');
  const r2 = edit(b, d => d.lists.find(x => x.id === 'krip').groups[0].symbols.push('BINANCE:ETHUSDT'));
  assert.ok(syncMerge(b, l, r2).lists.some(x => x.id === 'krip'), 'deleted here, changed there: kept');
});

test('mergeList without a base keeps the local copy', () => {
  const l = list('x', [['', ['A:1']]]), r = list('x', [['', ['A:2']]]);
  assert.equal(mergeList(undefined, l, r), l);
});

test('flags and dismissed earnings merge key by key', () => {
  const b = doc({ flags: { 'A:1': 'red', 'A:2': 'blue' }, seen: { 'A:1': 100 } });
  const l = edit(b, d => { d.flags['A:1'] = 'green'; delete d.flags['A:2']; d.seen['A:3'] = 300; });
  const r = edit(b, d => { d.flags['A:4'] = 'red'; d.seen['A:1'] = 200; });
  const m = syncMerge(b, l, r);
  assert.deepEqual(m.flags, { 'A:1': 'green', 'A:4': 'red' });
  assert.deepEqual(m.seen, { 'A:1': 200, 'A:3': 300 });
});

test('alert lines merge per symbol and per line', () => {
  const ln = (id, p, x = {}) => ({ id, t: 1, p, k: 'alert', d: 1, ...x });
  const b = doc({ lines: { 'TVC:VIX': [ln('a', 20), ln('b', 25)], 'A:X': [ln('c', 5)] } });
  const l = edit(b, d => { d.lines['TVC:VIX'][0].hit = 111; d.lines['TVC:VIX'][0].at = 20.1; d.lines['A:Y'] = [ln('n', 9)]; });   // fired here, new line
  const r = edit(b, d => { d.lines['TVC:VIX'][1].p = 26; delete d.lines['A:X']; });   // moved there, removed there
  const m = syncMerge(b, l, r);
  assert.deepEqual(m.lines['TVC:VIX'].map(x => [x.id, x.p, x.hit]), [['a', 20, 111], ['b', 26, undefined]]);
  assert.equal(m.lines['A:X'], undefined);
  assert.deepEqual(m.lines['A:Y'].map(x => x.id), ['n']);
});

test('the same line changed on both: the remote copy, unless only ours fired', () => {
  const ln = (x = {}) => ({ id: 'a', t: 1, p: 20, k: 'alert', d: 1, ...x });
  const b = doc({ lines: { 'TVC:VIX': [ln()] } });
  const moved = edit(b, d => { d.lines['TVC:VIX'][0].p = 21; });
  const fired = edit(b, d => { d.lines['TVC:VIX'][0].hit = 5; d.lines['TVC:VIX'][0].at = 20.2; });
  const moved2 = edit(b, d => { d.lines['TVC:VIX'][0].p = 22; });
  assert.equal(syncMerge(b, moved, moved2).lines['TVC:VIX'][0].p, 22, 'both moved: remote');
  assert.equal(syncMerge(b, fired, moved).lines['TVC:VIX'][0].hit, 5, 'only ours fired: ours');
  assert.equal(syncMerge(b, moved, fired).lines['TVC:VIX'][0].hit, 5, 'only theirs fired: theirs');
});

test('follow pairs moved on both devices: the remote move wins per line', () => {
  const f = (id, p, d) => ({ id, g: 'g', s: 0.5, k: 'follow', t: 1, p, d });
  const b = doc({ lines: { 'TVC:VIX': [f('gl', 19.5, -1), f('gh', 20.5, 1)] } });
  const l = edit(b, d => { d.lines['TVC:VIX'][0].p = 19; d.lines['TVC:VIX'][1].p = 20; });
  const r = edit(b, d => { d.lines['TVC:VIX'][0].p = 20; d.lines['TVC:VIX'][1].p = 21; });
  assert.deepEqual(syncMerge(b, l, r).lines['TVC:VIX'].map(x => x.p), [20, 21]);
});

test('notification history: union by key, dismissals kept, cleared on one side = cleared', () => {
  const n = (key, t, x = {}) => ({ key, t, sym: 'TVC:VIX', kind: 'alert', msg: key, ...x });
  const b = doc({ notifLog: [n('old', 1), n('kept', 2)] });
  const l = edit(b, d => { d.notifLog = [n('mine', 5), n('kept', 2, { ack: 9 })]; });     // 'old' cleared here, 'kept' dismissed
  const r = edit(b, d => { d.notifLog = [n('theirs', 4), ...d.notifLog]; });
  const m = syncMerge(b, l, r);
  assert.deepEqual(m.notifLog.map(e => e.key), ['mine', 'theirs', 'kept']);
  assert.equal(m.notifLog.find(e => e.key === 'kept').ack, 9);
  const many = edit(b, d => { d.notifLog = Array.from({ length: 150 }, (_, i) => n('k' + i, i)); });
  assert.equal(syncMerge(b, many, b).notifLog.length, 100, 'capped at 100, newest kept');
  assert.equal(syncMerge(b, many, b).notifLog[0].key, 'k149');
});

test('sort and pins: whichever side changed them', () => {
  const b = doc({ sort: null, pins: null });
  const l = edit(b, d => { d.sort = 'ext'; });
  const r = edit(b, d => { d.pins = ['TVC:VIX']; });
  const m = syncMerge(b, l, r);
  assert.equal(m.sort, 'ext');
  assert.deepEqual(m.pins, ['TVC:VIX']);
});

test('the merge leaves its inputs alone', () => {
  const b = doc(), l = edit(b, d => abd(d).groups[0].symbols.push('A:1')), r = edit(b, d => abd(d).groups[1].symbols.push('A:2'));
  const snap = stableJson([b, l, r]);
  syncMerge(b, l, r);
  assert.equal(stableJson([b, l, r]), snap);
});
