// Turns candles (earlier days from Yahoo + today's live candles) into trends, RVol, runs and the strategy signal.
// Same rules as the current scanner: Dow candle structure on the last N finished candles, combined with SMA direction.
const IST = 19800;
const dayOf = (t) => Math.floor((t + IST) / 86400);
const todOf = (t) => (t + IST) % 86400;
const dayClose = (t) => dayOf(t) * 86400 - IST + 55800;
const mk = (rows, secs) => rows.map((r) => ({ s: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] || 0, e: Math.min(r[0] + secs, dayClose(r[0])) }));

function dwTrend(cs) {
  const P = [];
  for (const c of cs) {
    let skip = false;
    while (P.length) {
      const a = P[P.length - 1];
      if (c.h <= a.h && c.l >= a.l) { skip = true; break; }       // inside bar: keep the first candle
      if (c.h > a.h && c.l < a.l) { P.pop(); continue; }           // engulfing: keep the last candle
      break;
    }
    if (!skip) P.push(c);
  }
  if (P.length < 2) return 0;
  const pts = [{ k: "L", v: P[0].l }];
  for (let i = 1; i < P.length; i++) pts.push(P[i].h > P[i - 1].h ? { k: "H", v: P[i].h } : { k: "L", v: P[i].l });
  const H = [], L = [];
  pts.forEach((p, i) => { const nx = pts[i + 1]; if (p.k === "H" && (!nx || nx.k === "L")) H.push(p.v); if (p.k === "L" && (!nx || nx.k === "H")) L.push(p.v); });
  const h = H.slice(-2), l = L.slice(-2);
  if (h.length === 2 && l.length === 2) return h[1] > h[0] && l[1] > l[0] ? 1 : h[1] < h[0] && l[1] < l[0] ? -1 : 0;
  let ups = 0; for (let i = 1; i < P.length; i++) if (P[i].h > P[i - 1].h) ups++;
  return ups === P.length - 1 ? 1 : ups === 0 ? -1 : 0;
}
function candleTrend(cs, cfg, win) {
  if (!cs || cs.length < 3) return null;
  const st = dwTrend(cs.slice(-(win || cfg.win))), n = cfg.len, k = cfg.k;
  if (!(n > 0)) return st;
  const cl = cs.map((x) => x.c), av = (a) => a.reduce((p, q) => p + q, 0) / a.length, have = cl.length >= n + k;
  const sm = have ? av(cl.slice(-n)) : null, sp = have ? av(cl.slice(cl.length - n - k, cl.length - k)) : null, ris = have && sm > sp, fal = have && sm < sp;
  if (cfg.mode === "and") return st > 0 && ris ? 1 : st < 0 && fal ? -1 : 0;
  if (st !== 0) return st;
  return ris ? 1 : fal ? -1 : 0;
}
function aggTo(c15, mins) { // 15-minute candles -> 60 or 240 minute candles aligned to 09:15
  const out = []; let key = null;
  for (const b of c15) {
    const x = b.s + IST, dy = Math.floor(x / 86400), bk = Math.floor(((x % 86400) - 33300) / (mins * 60)), k = dy * 1000 + bk;
    if (k === key) { const o = out[out.length - 1]; o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c; o.v += b.v; }
    else { const s0 = dy * 86400 - IST + 33300 + bk * mins * 60; out.push({ s: s0, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, e: Math.min(s0 + mins * 60, dayClose(b.s)) }); key = k; }
  }
  return out;
}
function streakOf(cs) { // consecutive green (+) or red (-) 15-minute candles today
  if (!cs.length) return null;
  const last = cs[cs.length - 1], arr = cs.filter((x) => dayOf(x.e - 1) === dayOf(last.e - 1));
  let n = 0, dir = 0;
  for (let i = arr.length - 1; i >= 0; i--) { const d = arr[i].c > arr[i].o ? 1 : arr[i].c < arr[i].o ? -1 : 0; if (!d) break; if (!dir) dir = d; if (d !== dir) break; n++; }
  return dir * n;
}

const TAIL = 120; // only the most recent candles matter for the trend, so only those are kept
// Everything that depends on earlier days only is worked out once per day and reused.
function prepHist(H, cfg, today) {
  const ck = JSON.stringify(cfg);
  if (H.prep && H.prep.day === today && H.prep.ck === ck) return H.prep;
  const hist15 = (H.m15 || []).filter((r) => dayOf(r[0]) < today), h15 = mk(hist15, 900);
  const byDay = new Map();
  hist15.forEach((r) => { const d = dayOf(r[0]); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(r); });
  const days = [...byDay.keys()].sort((a, b) => a - b).slice(-20);
  const avg = (a) => (a.length >= 3 ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const slot = new Map(), cum = new Map();
  for (let tod = 33300; tod < 55800; tod += 900) {
    slot.set(tod, avg(days.map((d) => { const r = byDay.get(d).find((x) => todOf(x[0]) === tod); return r ? r[5] || 0 : null; }).filter((x) => x != null)));
    cum.set(tod, avg(days.map((d) => { let s = 0, has = false; byDay.get(d).forEach((r) => { if (todOf(r[0]) <= tod) { s += r[5] || 0; has = true; } }); return has ? s : null; }).filter((x) => x != null)));
  }
  const dl = (H.d || []).filter((r) => dayOf(r[0]) < today);
  H.prep = { day: today, ck, h15: h15.slice(-TAIL), h60: aggTo(h15, 60).slice(-TAIL), h240: aggTo(h15, 240).slice(-TAIL), td: candleTrend(mk(dl, 86400).slice(-TAIL), cfg), slot, cum };
  return H.prep;
}

// H: this stock's earlier days { m15, d } (or undefined); live15: today's candles from the live book [[start,o,h,l,c,v]...]; now: epoch seconds
function computeStock(sym, H, live15, cfg, now) {
  const today = dayOf(now), P = prepHist(H || { m15: [], d: [] }, cfg, today), l15 = mk(live15, 900);
  const out = { t: [null, null, null, null, null, null, null], rv15: null, rvd: null, s15: null, sg: null, orb: null };
  const ok = (a) => a.filter((x) => x.e <= now);
  out.t[3] = candleTrend(P.h15.concat(ok(l15)), cfg);
  out.t[4] = candleTrend(P.h60.concat(ok(aggTo(l15, 60))), cfg);
  out.t[5] = candleTrend(P.h240.concat(ok(aggTo(l15, 240))), cfg);
  out.t[6] = P.td;
  const todayFin = ok(l15);
  if (todayFin.length) {
    const last = todayFin[todayFin.length - 1], tod = todOf(last.s), a = P.slot.get(tod), c = P.cum.get(tod);
    out.rv15 = a ? last.v / a : null;
    out.rvd = c ? todayFin.reduce((s, x) => s + x.v, 0) / c : null;
    out.s15 = streakOf(todayFin);
  }
  if (l15.length && todOf(l15[0].s) === 33300) {
    out.orb = [l15[0].h, l15[0].l];
    const Hh = l15[0].h, Ll = l15[0].l; let sig = null;
    for (let i = 1; i < l15.length - 1; i++) {
      const A = l15[i], B = l15[i + 1];
      if (A.e > now) break;                                  // the breakout candle must be finished
      if (A.c > Hh && B.h > A.h) sig = { dir: 1, t: B.s, a: A.s, en: A.h, sl: B.l };
      if (A.c < Ll && B.l < A.l) sig = { dir: -1, t: B.s, a: A.s, en: A.l, sl: B.h };
    }
    if (sig) { const A = l15.find((x) => x.s === sig.a), av = P.slot.get(todOf(A.s)); sig.rv = av ? A.v / av : null; out.sg = sig; }
  }
  return out;
}
// the ★★★ rule: breakout signal with RVol 2x+, stock agrees with the day's direction on both previous close and open, trend aligned on 15m, 1H, 4H and 1D
function isStar(r, chg, fo, minRv) {
  const s = r.sg; if (!s || s.rv == null || s.rv < (minRv || 2)) return false;
  const agree = s.dir > 0 ? chg > 0 && fo > 0 : chg < 0 && fo < 0;
  return agree && [3, 4, 5, 6].every((i) => r.t[i] === s.dir);
}
module.exports = { computeStock, isStar, dwTrend, candleTrend, aggTo, mk, dayOf, todOf };
