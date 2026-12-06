// The relay's SyncRoom.alarm() end to end, with TradingView, the scanner and Durable Object storage faked. Run: node --test
// 6 Dec 2026: the check log deleted `log.src` before the follow debounce priced the crossed symbols again, so that second
// prices() call threw every minute and a crossed ETH follow pair never fired. This runs the whole path, debounce included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const src = readFileSync(new URL('../relay/worker.js', import.meta.url), 'utf8')
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
  .replace("'../core.js'", JSON.stringify(new URL('../core.js', import.meta.url).href));
const file = join(mkdtempSync(join(tmpdir(), 'relay-')), 'worker.mjs');
writeFileSync(file, src);

const ETH = 'BINANCE:ETHUSDT', NOW = Date.now(), m0 = Math.floor(NOW / 60000) * 60;
class FakeWS {   // quote sessions close at once; answers create_series with three 1m bars for cs_0 (ETH), symbol_error for the rest
  constructor() { this.l = {}; }
  accept() {}
  addEventListener(t, f) { (this.l[t] ||= []).push(f); }
  emit(o) { const j = JSON.stringify(o); setTimeout(() => (this.l.message || []).forEach(f => f({ data: '~m~' + j.length + '~m~' + j })), 1); }
  send(s) {
    const j = JSON.parse(s.replace(/^~m~\d+~m~/, ''));
    if (j.m === 'quote_create_session') return setTimeout(() => (this.l.close || []).forEach(f => f({ code: 1000 })), 1);   // quote socket: nothing, so the scanner prices
    if (j.m !== 'create_series') return;
    const cs = j.p[0];
    if (cs !== 'cs_0') return this.emit({ m: 'symbol_error', p: [cs, 'sym', 'invalid symbol'] });
    this.emit({ m: 'timescale_update', p: [cs, { ser: { s: [{ i: 0, v: [m0 - 120, 1440, 1445, 1420, 1430, 1] }, { i: 1, v: [m0 - 60, 1443, 1456.6, 1442, 1455, 1] }, { i: 2, v: [m0, 1455, 1458.5, 1450, 1456.6, 1] }] } }] });
    this.emit({ m: 'series_completed', p: [cs, 'ser', 's1'] });
  }
  close() {}
}
globalThis.WebSocketRequestResponsePair = class {};
globalThis.fetch = async u => {
  u = String(u);
  if (u.includes('data.tradingview')) return { status: 101, webSocket: new FakeWS() };
  if (u.includes('scanner')) return { ok: true, json: async () => ({ data: [{ s: ETH, d: [1456.48, null, null, null, null, 0.9, null, null] }] }) };
  throw new Error('unexpected fetch ' + u);
};

test('alarm: a follow pair crossed by the price fires after the debounce (second prices() call included)', { timeout: 20000 }, async () => {
  const { SyncRoom } = await import(file);
  const pair = [{ id: 'gl', g: 'g', s: 50, k: 'follow', t: 0, p: 1350.38, d: -1 }, { id: 'gh', g: 'g', s: 50, k: 'follow', t: 0, p: 1450.38, d: 1 }];
  const store = new Map(Object.entries({ doc: { updatedAt: 1, lines: { [ETH]: pair, 'FOO:BAR': [{ id: 'b', k: 'alert', p: 5, d: 1 }] } }, checkAt: NOW - 60000 }));
  const ctx = { storage: { get: async k => store.get(k), put: async (k, v) => store.set(k, v), setAlarm: async () => {}, getAlarm: async () => 1, delete: async k => store.delete(k) }, getWebSockets: () => [], setWebSocketAutoResponse() {} };
  const room = new SyncRoom(ctx, {}); room.notify = async () => {};
  const logs = [], orig = console.log; console.log = o => logs.push(o);
  try { await room.alarm(); } finally { console.log = orig; }
  const check = logs.find(o => o?.ev === 'check'), follow = logs.find(o => o?.ev === 'follow');
  assert.deepEqual(check.followHit, [ETH]);
  assert.equal(check.bars[ETH].src, 'scanner');
  assert.ok(follow && follow.fired >= 1, 'the follow step ran and fired');
  const doc = store.get('doc');
  assert.equal(doc.notifLog?.[0]?.kind, 'follow');
  assert.ok(doc.lines[ETH].filter(l => l.k === 'follow').every(l => l.p !== 1450.38 || l.d < 0), 'the pair re-centred');
});
