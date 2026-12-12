// Shared logic of the page (index.html) and the relay (relay/worker.js): price / note formatting, the US session phase,
// alert and follow-pair firing, and the three-way sync merge. One copy, so the page and the room fire and word alerts
// the same way. Pure: no DOM, no network, no storage; time only through `now` arguments (default Date.now()).
// Loaded by the page as a classic <script src="core.js?v=…"> (global `TVCore`), imported by the worker
// (`import TVCore from '../core.js'`, bundled by wrangler) and by the tests (`node --test test/`).
// Plain script, no import / export: the browser runs it as is and Node / esbuild treat it as CommonJS.
(function (root) {
  'use strict';

  // ---- Formatting ----
  const NF2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Prices: 2 decimals from 1 up; market-cap style T/B above a billion; four significant digits below 1 (0.0005436, 0.03020).
  function fmtPrice(p) {
    if (p == null || isNaN(p)) return '';
    const a = Math.abs(p);
    if (a >= 1e12) return (p / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return (p / 1e9).toFixed(2) + 'B';
    if (a >= 1 || a === 0) return NF2.format(p);
    return p.toFixed(Math.min(10, 3 - Math.floor(Math.log10(a))));
  }
  const fmtStep = v => String(+(+v).toPrecision(6));   // 0.5, not 0.5000
  const short = sym => sym.includes(':') ? sym.split(':')[1] : sym;
  // A round step near v: 1 / 2 / 2.5 / 5 × 10^n (the follow alert's default step is niceStep(price × 2.5%)).
  const niceStep = v => { const e = 10 ** Math.floor(Math.log10(v)), m = v / e; return +((m < 1.5 ? 1 : m < 2.2 ? 2 : m < 3.5 ? 2.5 : m < 7.5 ? 5 : 10) * e).toPrecision(6); };

  // ---- US session (New York time) ----
  // { wd: 'Mon'…, m: minutes since midnight } in New York.
  function nyParts(date = new Date()) {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(date);
    const g = t => p.find(x => x.type === t).value;
    return { wd: g('weekday'), m: (+g('hour') % 24) * 60 + +g('minute') };
  }
  // pre 04:00–09:30, open 09:30–16:00, post 16:00–20:00, overnight 20:00–04:00 (Sun 20:00 → Fri 20:00), closed otherwise.
  function usPhase(date = new Date()) {
    const { wd, m } = nyParts(date);
    if (wd === 'Sat' || (wd === 'Sun' && m < 1200) || (wd === 'Fri' && m >= 1200)) return 'closed';
    return m < 240 || m >= 1200 ? 'night' : m < 570 ? 'pre' : m < 960 ? 'open' : 'post';
  }

  // NYSE / Nasdaq full-day holidays (early closes not listed). Extend the list each year.
  const US_HOLIDAYS = new Set([
    '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
    '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  ]);
  const nyDate = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  // No US session at all: the weekend (Fri 20:00 → Sun 20:00 ET) or an exchange holiday. A holiday closes from the evening
  // before (20:00 ET, where its overnight session would start, since that session trades for the holiday's date) to 20:00
  // ET on the day (the next trade date's overnight session).
  function usClosed(date = new Date()) {
    if (usPhase(date) === 'closed') return true;
    const { m } = nyParts(date);
    return m < 1200 ? US_HOLIDAYS.has(nyDate(date)) : US_HOLIDAYS.has(nyDate(new Date(+date + 12 * 3600000)));
  }
  // Weekend prices from stock perpetuals (BINANCE:NVDAUSDT.P …): a candidate counts only if its price sits within 25% of the
  // stock's close, so a crypto token that happens to share the ticker (TE, NET…) is never shown as the stock.
  const PERP_VENUES = ['BINANCE', 'OKX', 'BITGET'];
  const perpCandidates = ticker => PERP_VENUES.map(v => `${v}:${ticker}USDT.P`);
  const perpMatches = (close, perp) => close > 0 && perp > 0 && Math.abs(perp / close - 1) < 0.25;
  const perpChange = (close, perp) => close > 0 && perp > 0 ? (perp / close - 1) * 100 : null;

  // Oil pins while oil is closed (weekends, the daily break): Brent / WTI perpetuals (BZUSDT / CLUSDT on Binance, OKX,
  // Bitget) trade 24/7. A pinned oil CFD or future maps to its perp base; the move is taken against the CFD's last price,
  // minus the perp's premium over the CFD measured while both were live (`basis` = perp / CFD), so a contango gap of a few
  // tenths of a percent doesn't show up as a weekend move.
  const OIL_PERP = { UKOIL: 'BZ', BRENT: 'BZ', UKOUSD: 'BZ', BCOUSD: 'BZ', XBRUSD: 'BZ', 'BRN1!': 'BZ', 'BB1!': 'BZ', 'BZ1!': 'BZ',
    USOIL: 'CL', WTI: 'CL', USOUSD: 'CL', XTIUSD: 'CL', WTICOUSD: 'CL', 'CL1!': 'CL', 'MCL1!': 'CL' };
  const oilPerpBase = sym => OIL_PERP[String(sym || '').split(':').pop().toUpperCase()] || null;
  const oilBasisOk = b => b > 0.95 && b < 1.05;
  const oilMove = (close, perp, basis) => perpMatches(close, perp) ? ((perp / (close * (oilBasisOk(basis) ? basis : 1))) - 1) * 100 : null;
  // Is the oil CFD itself closed? TradingView's session flag when it has one, otherwise no tick for 20 minutes (a live CFD
  // ticks every few seconds).
  const oilClosed = (session, lpTimeSec, now = Date.now()) => (session != null && session !== 'market') || (lpTimeSec > 0 && now - lpTimeSec * 1000 > 20 * 60000);

  // ---- Notification text ----
  // One format for every alert (page notes, system notifications and the relay's push): title
  // "<TICKER> above|below|buy|sell <limit>", body "<TICKER> <price> <±change %>" (VIX above 88 / VIX 88.1 +5.2%); numbers
  // without trailing zeros. iOS cuts titles short, so the numbers go in the body. Entries from v15.5 carry the numbers as
  // fields (lvl, px, dir, chg); older ones are parsed from msg / sub.
  function noteText(e) {
    const s = short(e.sym), n = v => String(fmtPrice(+v)).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    const num = v => typeof v === 'number' ? n(v) : String(v).replace(/,/g, '') === '' ? '' : n(+String(v).replace(/,/g, ''));
    const body = (px, chg) => px == null ? '' : `${s} ${num(px)}${chg != null && isFinite(chg) ? ` ${chg >= 0 ? '+' : '−'}${Math.abs(chg).toFixed(1)}%` : ''}`;
    if ((e.kind === 'follow' || e.kind === 'alert') && e.lvl != null) return { title: `${s} ${e.dir > 0 ? 'above' : 'below'} ${num(e.lvl)}`, body: body(e.px, e.chg) };
    if ((e.kind === 'buy' || e.kind === 'sell') && e.lvl != null) return { title: `${s} ${e.kind} ${num(e.lvl)}`, body: body(e.px, e.chg) };
    const m = /^(?:Follow ±[\d.]+|Alert): crossed (above|below) (\S+)$/.exec(e.msg || '');   // older entries
    if (m) { const a = /^at (\S+)/.exec(e.sub || ''); return { title: `${s} ${m[1]} ${num(m[2])}`, body: a ? body(a[1]) : '' }; }
    const pt = /^(Buy|Sell) point reached (\S+)$/.exec(e.msg || '');
    if (pt) { const a = /^at (\S+)/.exec(e.sub || ''); return { title: `${s} ${pt[1].toLowerCase()} ${num(pt[2])}`, body: a ? body(a[1]) : '' }; }
    if (/^Earnings /.test(e.msg || '')) return { title: `${s} earnings ${e.msg.slice(9)}`, body: e.sub || '' };
    return { title: `${s} · ${e.msg}`, body: e.sub || '' };
  }

  // ---- Alerts ----
  // Lines live in doc.lines[sym] = [{ id, t, p, k?, d?, hit?, at?, ack?, … }]. k: 'alert' (fires once when the price
  // crosses it), 'buy' / 'sell' (points: fire once when reached), 'follow' (a pair with the same group g and step s that
  // re-centres on every crossing). d = the crossing to wait for: +1 up, −1 down. Every check runs once per wall-clock
  // minute (alertBucket), on the page (no sync code) or in the relay's room (with one).
  const ALERT_KINDS = ['follow', 'alert', 'buy', 'sell'];
  const alertBucket = (now = Date.now()) => Math.floor(now / 60000);
  const armed = ln => !!(ln && ln.k && !ln.hit && ln.d);
  const crossed = (ln, p) => ln.d > 0 ? p >= ln.p : p <= ln.p;
  // (Re)arm a line against the current price p: it waits for the crossing away from where the price is now (no price:
  // upward). Clears a previous fire. A plain line (no kind) has nothing to wait for. `ar` = when it was armed (ms), so a
  // wick from before that minute (bar high / low, `wickOf`) can't fire it.
  function armLine(ln, p, now = Date.now()) {
    delete ln.hit; delete ln.ack; delete ln.at;
    if (!ln.k) { delete ln.d; delete ln.ar; return ln; }
    ln.d = p == null || p <= ln.p ? 1 : -1; ln.ar = now;
    return ln;
  }
  // Wicks between two checks: the checks see one price a minute, so a spike through a line that is back inside by the next
  // check would never fire (6 Dec 2026: ETH wicked above a follow line at 1,450.38 for under a minute, no note). bars =
  // [[time s, high, low], …] of 1-minute bars; only bars from the minute of the previous check (`since`, ms) on count, and
  // not the minute the line was armed in (`ar`: that bar may hold prices from before). Returns the extreme past the line
  // (high for an up line, low for a down one) or null.
  const MIN_MS = 60000;
  function wickOf(ln, bars, since) {
    if (!Array.isArray(bars) || since == null || !armed(ln)) return null;
    const from = Math.max(Math.floor(since / MIN_MS) * MIN_MS, ln.ar ? (Math.floor(ln.ar / MIN_MS) + 1) * MIN_MS : 0);
    let x = null;
    for (const b of bars) {
      if (!Array.isArray(b) || b[0] * 1000 < from) continue;
      const v = ln.d > 0 ? b[1] : b[2]; if (typeof v !== 'number' || !isFinite(v)) continue;
      if (x == null || (ln.d > 0 ? v > x : v < x)) x = v;
    }
    return x != null && crossed(ln, x) ? x : null;
  }
  // Notification history (doc.notifLog, newest first, `max` kept): every note once, by key. Plain text only (it syncs).
  function logNote(doc, e, max = 100) {
    const L = Array.isArray(doc.notifLog) ? doc.notifLog : [];
    if (L.some(x => x.key === e.key)) return false;
    doc.notifLog = [{ ...e, msg: String(e.msg).slice(0, 140), sub: String(e.sub || '').slice(0, 160) }, ...L].slice(0, max);
    return true;
  }
  // ctx: { now, chg(sym) } — chg is the % change that goes with the price used (day change in the regular session, vs the
  // close in pre / post, BOATS vs the close overnight); notes carry it rounded as `chg`.
  const chgOf = (ctx, sym) => { const c = ctx && ctx.chg ? ctx.chg(sym) : null; return c != null && isFinite(c) ? { chg: +(+c).toFixed(2) } : {}; };
  const nowOf = ctx => ctx && ctx.now != null ? ctx.now : Date.now();
  // An alert / buy / sell line reached at price p: marks it fired and logs its note (key l:<sym>:<id>, the same on every device).
  function fireLine(doc, sym, ln, p, ctx) {
    const now = nowOf(ctx);
    ln.hit = now; ln.at = p;
    const what = ln.k === 'buy' ? 'Buy point reached' : ln.k === 'sell' ? 'Sell point reached' : `Alert: crossed ${ln.d > 0 ? 'above' : 'below'}`;
    const e = { key: 'l:' + sym + ':' + ln.id, t: now, sym, kind: ln.k, dir: ln.d, lvl: ln.p, px: p, ...chgOf(ctx, sym), msg: `${what} ${fmtPrice(ln.p)}`, sub: `at ${fmtPrice(p)}` };
    logNote(doc, e);
    return e;
  }

  // ---- Follow pairs ----
  // VIX 20 ±0.5 → lines 19.50 / 20.50; crossing 19.50 → 19.00 / 20.00, stepping on while the price is already past further
  // levels. Each pair has a notify period (n minutes on its lines, 0 = every move): a move within n of the last note (na)
  // stays quiet and is kept as the latest trigger (nt = { lvl, dir, px, c }), sent as one note once the period is over.
  const followPair = (lines, g) => (lines || []).filter(l => l.k === 'follow' && l.g === g).sort((a, b) => a.p - b.p);
  // Re-centre the pair of `ln` (crossed at price p) on the level it crossed, stepping on past further levels. Only the
  // prices and directions change. Returns the trigger { lvl, dir, px, c }.
  function followMove(pair, ln, p) {
    const s = +ln.s, lvl = ln.p, up0 = ln.d > 0; let c = lvl;
    if (s > 0) { if (up0) while (p >= c + s) c += s; else while (p <= c - s) c -= s; }   // a broken step (0, negative) must not spin
    for (const x of pair) { const up = x === ln ? up0 : x.p > lvl; x.p = +(up ? c + s : c - s).toPrecision(10); x.d = up ? 1 : -1; }
    return { lvl, dir: up0 ? 1 : -1, px: p, c };
  }
  // One follow note (dedupe across devices: same pair, same level, same minute); starts the pair's notify period.
  function followNote(doc, sym, pair, s, trig, ctx) {
    const now = nowOf(ctx), a = pair[0], { lvl, dir, px, c } = trig;
    for (const x of pair) { x.na = now; delete x.nt; }
    const e = { key: `f:${sym}:${a.g}:${Math.round(c / s)}:${Math.floor(now / 60000)}`, t: now, sym, kind: 'follow', note: true, dir, lvl, px, ...chgOf(ctx, sym), lo: +(c - s).toPrecision(10), hi: +(c + s).toPrecision(10), ...(a.snd ? { snd: a.snd } : {}),
      msg: `Follow ±${fmtStep(s)}: crossed ${dir > 0 ? 'above' : 'below'} ${fmtPrice(lvl)}`, sub: `at ${fmtPrice(px)} · now ${fmtPrice(c - s)} / ${fmtPrice(c + s)}` };
    logNote(doc, e);
    return e;
  }
  // The follow line `ln` of `sym` crossed at price p: move its pair, then note it — or, inside the pair's notify period,
  // keep it as the pair's latest quiet trigger. Returns { pair, trig, note } (note null while quiet).
  function followFire(doc, sym, ln, p, ctx) {
    const pair = followPair(doc.lines && doc.lines[sym], ln.g), trig = followMove(pair, ln, p);
    if (+ln.n && nowOf(ctx) - (ln.na || 0) < ln.n * 60000) { for (const x of pair) x.nt = trig; return { pair, trig, note: null }; }
    return { pair, trig, note: followNote(doc, sym, pair, ln.s, trig, ctx) };
  }
  // Follow pairs whose notify period is over and that kept a quiet trigger: send it now. Returns the notes.
  function followDue(doc, ctx) {
    const now = nowOf(ctx), out = [];
    for (const [sym, lines] of Object.entries(doc.lines || {})) {
      if (!Array.isArray(lines)) continue;
      for (const g of new Set(lines.filter(x => x.k === 'follow' && x.nt).map(x => x.g))) {
        const pair = followPair(lines, g), a = pair.find(x => x.nt);
        if (now - (a.na || 0) >= (+a.n || 0) * 60000) out.push(followNote(doc, sym, pair, a.s, a.nt, ctx));
      }
    }
    return out;
  }
  // One follow pair per symbol (since v16.7): keep the newest group (ids are base-36 creation times), drop the rest.
  function oneFollow(lines) {
    for (const sym of Object.keys(lines)) {
      const L = lines[sym]; if (!Array.isArray(L)) continue;
      const gs = [...new Set(L.filter(x => x.k === 'follow').map(x => x.g))]; if (gs.length < 2) continue;
      const keep = gs.sort((a, b) => b.length - a.length || (a < b ? 1 : -1))[0];
      lines[sym] = L.filter(x => x.k !== 'follow' || x.g === keep);
    }
    return lines;
  }
  // One check of every armed line against `prices` (sym → price). Mutates doc: hits, follow moves, notifLog entries.
  // only: 'follow' (pairs + their quiet-period notes) or 'other' (alerts, buy / sell points); both when left out.
  // force: follow line ids crossed 5 s ago (debounce) that fire on this price even when it is back inside (re-centred on
  // that level), unless their pair already fired here. bars / since: 1-minute bars per symbol and the previous check's
  // time (`wickOf`): a line a wick crossed since then counts as crossed — an alert / point fires at the wick's extreme, a
  // follow pair re-centres on the crossed level at the current price. Returns how many lines fired / notes were sent.
  function checkLines(doc, prices, { only, force, now, chg, bars, since } = {}) {
    const ctx = { now: now != null ? now : Date.now(), chg };
    if (!Array.isArray(doc.notifLog)) doc.notifLog = [];
    let fired = only === 'other' ? 0 : followDue(doc, ctx).length;
    const movedG = new Set();
    for (const [sym, lines] of Object.entries(doc.lines || {})) {
      const p = prices[sym]; if (p == null || !Array.isArray(lines)) continue;
      const wick = new Map();
      if (bars && bars[sym]) for (const ln of lines) { if (armed(ln) && !crossed(ln, p)) { const x = wickOf(ln, bars[sym], since); if (x != null) wick.set(ln, x); } }
      const cand = lines.filter(ln => armed(ln) && (crossed(ln, p) || wick.has(ln)));
      for (const ln of lines) if (force && force.has(ln.id) && ln.k === 'follow' && !cand.some(x => x.g === ln.g)) cand.push(ln);   // back inside: still the crossed line
      for (const ln of cand) {
        if (only && (only === 'follow') !== (ln.k === 'follow')) continue;
        if (ln.k === 'follow') { if (movedG.has(ln.g)) continue; movedG.add(ln.g); followFire(doc, sym, ln, p, ctx); }
        else fireLine(doc, sym, ln, wick.has(ln) ? wick.get(ln) : p, ctx);
        fired++;
      }
    }
    return fired;
  }

  // ---- Sync: three-way merge ----
  // Every PUT carries `base` = the stored version the device last saw; when another device wrote since, the room answers
  // 409 + its copy and the device merges base / local / remote here, then pushes the merge.
  const stableJson = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
  const sameJ = (a, b) => stableJson(a ?? null) === stableJson(b ?? null);
  // The synced fields of a doc, defaults filled in.
  const docPart = d => ({ lists: d.lists, flags: d.flags || {}, sort: d.sort ?? null, lines: d.lines || {}, seen: d.seen || {}, pins: d.pins ?? null, notifLog: d.notifLog || [] });
  // one value: whichever side changed it; both → `tie(l, r)`
  const m3 = (b, l, r, tie = (l, r) => l) => sameJ(l, b) ? r : sameJ(r, b) || sameJ(l, r) ? l : tie(l, r);
  // objects key by key (flags, seen, lines per symbol); a key gone on one side and untouched on the other is gone
  function m3obj(b = {}, l = {}, r = {}, tie) {
    const out = {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) { const v = m3(b[k], l[k], r[k], tie); if (v !== undefined && v !== null) out[k] = v; }
    return out;
  }
  // arrays of items with an id: added on either side kept, removed on either side dropped, changed on both → tie; order: remote's, local additions after
  function m3ids(b = [], l = [], r = [], id, tie) {
    const B = new Map(b.map(x => [id(x), x])), L = new Map(l.map(x => [id(x), x])), R = new Map(r.map(x => [id(x), x])), out = [];
    for (const k of [...R.keys(), ...[...L.keys()].filter(k => !R.has(k))]) {
      const v = m3(B.get(k), L.get(k), R.get(k), (lx, rx) => !lx || !rx ? lx || rx : tie(lx, rx));   // gone on one side, changed on the other: keep it
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  // a list edited on both sides: symbols added / removed per side; groups by name (remote's layout, local new groups after)
  function mergeList(b, l, r) {
    if (!b) return l;   // can't tell (same new id on both): keep local
    const out = { ...r, name: m3(b.name, l.name, r.name), summary: m3(b.summary, l.summary, r.summary) };
    const syms = x => new Set(x.groups.flatMap(g => g.symbols)), bs = syms(b), ls = syms(l), rs = syms(r);
    const gone = new Set([...bs].filter(x => !ls.has(x) || !rs.has(x)));
    const groups = (sameJ(l.groups.map(g => g.name), b.groups.map(g => g.name)) ? r : l).groups.map(g => ({ name: g.name, symbols: [] }));
    const order = (sameJ(l.groups, b.groups) ? r : l).groups;   // whose arrangement to start from
    const placed = new Set();
    const put = (gname, sym, gi) => { if (gone.has(sym) || placed.has(sym)) return; const g = groups.find(x => x.name === gname) || groups[Math.min(gi, groups.length - 1)]; if (g) { g.symbols.push(sym); placed.add(sym); } };
    order.forEach((g, gi) => g.symbols.forEach(sym => put(g.name, sym, gi)));
    for (const side of [l, r]) side.groups.forEach((g, gi) => g.symbols.forEach(sym => { if (!bs.has(sym)) put(g.name, sym, gi); }));   // new on either side
    out.groups = groups;
    return out;
  }
  function mergeLines(b = {}, l = {}, r = {}, tie) {   // per symbol, then per line id
    const out = {};
    for (const sym of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) {
      const v = m3(b[sym], l[sym], r[sym], (L, R) => m3ids(b[sym] || [], L || [], R || [], x => x.id, tie));
      if (v && v.length) out[sym] = v;
    }
    return out;
  }
  // base / local / remote → the merged synced fields (lists per id, per list symbol adds / removals, flags / seen per key,
  // lines per symbol then per line id, notes unioned by key with dismissals kept).
  function syncMerge(b, l, r) {
    const lineTie = (lx, rx) => lx.hit && !rx.hit ? lx : rx;   // a line changed on both: the remote copy, unless only ours fired
    const notes = new Map();
    for (const e of [...(r.notifLog || []), ...(l.notifLog || [])]) { const o = notes.get(e.key); notes.set(e.key, o ? { ...o, ...(e.ack || o.ack ? { ack: e.ack || o.ack } : {}) } : e); }
    const bNotes = new Set((b.notifLog || []).map(e => e.key)), lNotes = new Set((l.notifLog || []).map(e => e.key)), rNotes = new Set((r.notifLog || []).map(e => e.key));
    for (const k of bNotes) if (!lNotes.has(k) || !rNotes.has(k)) notes.delete(k);   // cleared on one side
    return {
      lists: m3(b.lists, l.lists, r.lists, (L, R) => m3ids(b.lists, L, R, x => x.id, (lx, rx) => mergeList(b.lists.find(x => x.id === lx.id), lx, rx))),
      flags: m3obj(b.flags, l.flags, r.flags),
      seen: m3obj(b.seen, l.seen, r.seen),
      sort: m3(b.sort, l.sort, r.sort),
      pins: m3(b.pins, l.pins, r.pins),
      lines: mergeLines(b.lines, l.lines, r.lines, lineTie),
      notifLog: [...notes.values()].sort((a, c) => (c.t || 0) - (a.t || 0)).slice(0, 100),
    };
  }

  const TVCore = {
    fmtPrice, fmtStep, short, niceStep, nyParts, usPhase, noteText,
    US_HOLIDAYS, nyDate, usClosed, perpCandidates, perpMatches, perpChange,
    oilPerpBase, oilBasisOk, oilMove, oilClosed,
    ALERT_KINDS, alertBucket, armed, crossed, armLine, wickOf, logNote, fireLine,
    followPair, followMove, followNote, followFire, followDue, oneFollow, checkLines,
    stableJson, sameJ, docPart, m3, m3obj, m3ids, mergeList, mergeLines, syncMerge,
  };
  root.TVCore = TVCore;
  if (typeof module === 'object' && module.exports) module.exports = TVCore;
})(typeof globalThis !== 'undefined' ? globalThis : this);
