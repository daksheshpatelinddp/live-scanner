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
function swings(hi, lo, ts, N) { // swing highs and lows, same rule as the current scanner (needs N candles on each side)
  const H = [], L = [];
  for (let i = N; i < ts.length - N; i++) {
    let ph = hi[i] != null, pl = lo[i] != null;
    for (let k = 1; k <= N && (ph || pl); k++) {
      if (hi[i - k] == null || hi[i + k] == null || hi[i] <= hi[i - k] || hi[i] < hi[i + k]) ph = false;
      if (lo[i - k] == null || lo[i + k] == null || lo[i] >= lo[i - k] || lo[i] > lo[i + k]) pl = false;
    }
    if (ph) H.push([ts[i], hi[i]]);
    if (pl) L.push([ts[i], lo[i]]);
  }
  return { H, L };
}
const swingPack = (cs) => { const s = swings(cs.map((x) => x.h), cs.map((x) => x.l), cs.map((x) => x.s), 3); return { H: s.H.slice(-8), L: s.L.slice(-8) }; };
function targets(dir, entry, sl, dw) {
  const risk = Math.abs(entry - sl), lv = [];
  [dw.d, dw.h, dw.m].forEach((p) => { if (p) (dir > 0 ? p.H : p.L).forEach((x) => { if (dir > 0 ? x[1] > entry : x[1] < entry) lv.push(x[1]); }); });
  lv.sort((a, b) => (dir > 0 ? a - b : b - a));
  const u = []; lv.forEach((x) => { if (!u.length || Math.abs(x - u[u.length - 1]) / entry > 0.003) u.push(x); });
  const rr = (x) => (risk > 0 ? Math.abs(x - entry) / risk : null);
  if (u.length) return { src: "Dow levels", t: u.slice(0, 3).map((x) => ({ p: x, rr: rr(x) })) };
  return { src: "Risk:reward", t: [1, 2, 3].map((r) => ({ p: entry + dir * risk * r, rr: r })) };
}
// Everything that depends on earlier days only is worked out once per day and reused.
function prepHist(H, cfg, today) {
  const ck = JSON.stringify(cfg);
  if (H.prep && H.prep.day === today && H.prep.ck === ck) return H.prep;
  const hist15 = (H.m15 || []).filter((r) => dayOf(r[0]) < today), h15 = mk(hist15, 900);
  const byDay = new Map();
  hist15.forEach((r) => { const d = dayOf(r[0]); if (!byDay.has(d)) byDay.set(d, new Map()); byDay.get(d).set(todOf(r[0]), r[5] || 0); });
  const days = [...byDay.keys()].sort((a, b) => a - b).slice(-20), vols = days.map((d) => byDay.get(d));
  const avg = (a) => (a.length >= 3 ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const sumOf = (m, from, to) => { let s = 0, n = 0; for (let t = from; t <= to; t += 900) { if (m.has(t)) { s += m.get(t); n++; } } return n === (to - from) / 900 + 1 ? s : null; };
  const maps = { slot: new Map(), cum: new Map(), w2: new Map(), w4: new Map(), b4: new Map() };
  for (let tod = 33300; tod < 55800; tod += 900) {
    const b4from = tod < 47700 ? 33300 : 47700; // the 4-hour candles start at 09:15 and 13:15
    maps.slot.set(tod, avg(vols.map((m) => sumOf(m, tod, tod)).filter((x) => x != null)));
    maps.cum.set(tod, avg(vols.map((m) => sumOf(m, 33300, tod)).filter((x) => x != null)));
    maps.w2.set(tod, tod - 900 >= 33300 ? avg(vols.map((m) => sumOf(m, tod - 900, tod)).filter((x) => x != null)) : null);
    maps.w4.set(tod, tod - 2700 >= 33300 ? avg(vols.map((m) => sumOf(m, tod - 2700, tod)).filter((x) => x != null)) : null);
    maps.b4.set(tod, avg(vols.map((m) => sumOf(m, b4from, tod)).filter((x) => x != null)));
  }
  const dl = (H.d || []).filter((r) => dayOf(r[0]) < today), dc = mk(dl, 86400).slice(-TAIL);
  H.prep = { day: today, ck, h15: h15.slice(-TAIL), h60: aggTo(h15, 60).slice(-TAIL), h240: aggTo(h15, 240).slice(-TAIL), dTail: dc, td: candleTrend(dc, cfg), ...maps };
  return H.prep;
}

// H: this stock's earlier days { m15, d } (or undefined); getC(tf): today's live candles for tf minutes [[start,o,h,l,c,v]...]; ltp: latest price; now: epoch seconds
function computeStock(sym, H, getC, cfg, now, ltp) {
  const today = dayOf(now), P = prepHist(H || { m15: [], d: [] }, cfg, today), l15 = mk(getC(15), 900);
  const out = { t: [null, null, null, null, null, null, null], r15: null, r30: null, r60: null, r4: null, rd: null, s15: null, sg: null, sigL: null, sigS: null, orb: null, ch: { h3: null, h1: null, m15: null, m5: null }, rb: null };
  const ok = (a) => a.filter((x) => x.e <= now);
  out.t[0] = candleTrend(ok(mk(getC(1), 60)), cfg);
  out.t[1] = candleTrend(ok(mk(getC(3), 180)), cfg);
  out.t[2] = candleTrend(ok(mk(getC(5), 300)), cfg);
  out.t[3] = candleTrend(P.h15.concat(ok(l15)), cfg);
  out.t[4] = candleTrend(P.h60.concat(ok(aggTo(l15, 60))), cfg);
  out.t[5] = candleTrend(P.h240.concat(ok(aggTo(l15, 240))), cfg);
  out.t[6] = P.td;
  const one = getC(1);
  if (ltp > 0 && one.length) { // price change over the last 5, 15, 60 and 180 minutes
    const chg = (mins) => { const cut = now - mins * 60; let c = null; for (const r of one) { if (r[0] <= cut) c = r[4]; else break; } return c ? (ltp / c - 1) * 100 : null; };
    out.ch = { m5: chg(5), m15: chg(15), h1: chg(60), h3: chg(180) };
  }
  const todayFin = ok(l15);
  if (todayFin.length) {
    const last = todayFin[todayFin.length - 1], tod = todOf(last.s), ratio = (x, a) => (a ? x / a : null), sum = (arr) => arr.reduce((s, x) => s + x.v, 0);
    out.rb = last.e;
    out.r15 = ratio(last.v, P.slot.get(tod));
    out.r30 = todayFin.length >= 2 && todOf(todayFin[todayFin.length - 2].s) === tod - 900 ? ratio(last.v + todayFin[todayFin.length - 2].v, P.w2.get(tod)) : null;
    out.r60 = todayFin.length >= 4 && todOf(todayFin[todayFin.length - 4].s) === tod - 2700 ? ratio(sum(todayFin.slice(-4)), P.w4.get(tod)) : null;
    const b4from = tod < 47700 ? 33300 : 47700;
    out.r4 = ratio(sum(todayFin.filter((x) => todOf(x.s) >= b4from)), P.b4.get(tod));
    out.rd = ratio(sum(todayFin), P.cum.get(tod));
    out.s15 = streakOf(todayFin);
  }
  if (l15.length && todOf(l15[0].s) === 33300) {
    out.orb = [l15[0].h, l15[0].l];
    const Hh = l15[0].h, Ll = l15[0].l;
    for (let i = 1; i < l15.length - 1; i++) {
      const A = l15[i], B = l15[i + 1];
      if (A.e > now) break;                                  // the breakout candle must be finished
      const av = P.slot.get(todOf(A.s)), rv = av ? A.v / av : null;
      if (A.c > Hh && B.h > A.h) out.sigL = { dir: 1, t: B.s, a: A.s, en: A.h, sl: B.l, rv };
      if (A.c < Ll && B.l < A.l) out.sigS = { dir: -1, t: B.s, a: A.s, en: A.l, sl: B.h, rv };
    }
    out.sg = out.sigL && out.sigS ? (out.sigL.t >= out.sigS.t ? out.sigL : out.sigS) : out.sigL || out.sigS;
  }
  out.rv15 = out.r15; out.rvd = out.rd; // names used by /api/scan
  out.levels = () => ({ d: swingPack(P.dTail), h: swingPack(P.h60.concat(ok(aggTo(l15, 60)))), m: swingPack(P.h15.concat(ok(l15))) });
  return out;
}
// the ★★★ rule: breakout signal with RVol 2x+, stock agrees with the day's direction on both previous close and open, trend aligned on 15m, 1H, 4H and 1D
function isStar(r, chg, fo, minRv) {
  const s = r.sg; if (!s || s.rv == null || s.rv < (minRv || 2)) return false;
  const agree = s.dir > 0 ? chg > 0 && fo > 0 : chg < 0 && fo < 0;
  return agree && [3, 4, 5, 6].every((i) => r.t[i] === s.dir);
}
module.exports = { computeStock, isStar, targets, dwTrend, candleTrend, aggTo, mk, dayOf, todOf };
