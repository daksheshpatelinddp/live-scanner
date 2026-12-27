// Builds live 1-minute candles from once-a-minute NSE snapshots and aggregates them to 5m / 15m.
// A snapshot row is: [symbol, last price, cumulative day volume, day high, day low, day open, previous close, in F&O (0/1), sector index]
// Each snapshot covers the minute that has just ended, so it is filed under (snapshot time - 30 seconds), clamped into the session.
// High and low are exact whenever the day's high or low moved during the minute (NSE reports them); otherwise they are the highest and lowest prices we sampled.
const fs = require("fs");
const IST = 19800, OPEN_TOD = 33300, CLOSE_TOD = 55800; // 09:15 and 15:30 IST, seconds after midnight

class Book {
  constructor(path = "/tmp/live_book.json") { this.path = path; this.reset(null); }
  reset(day) {
    this.day = day;
    this.bars = new Map();   // symbol -> Map(minute epoch -> [o, h, l, c, v])
    this.last = new Map();   // symbol -> { ltp, vol, hi, lo }
    this.info = new Map();   // symbol -> { pc, op, fno, sec }
    this.indices = [];
    this.firstT = null; this.lastT = null; this.nIngests = 0;
  }
  openEpoch() { return this.day * 86400 - IST + OPEN_TOD; }

  ingest(t, rows, secs, indices, force) {
    const day = Math.floor((t + IST) / 86400), tod = (t + IST) % 86400;
    if (!force && !(tod >= OPEN_TOD - 60 && tod <= CLOSE_TOD + 30)) return { ok: false, reason: "outside market hours" };
    secs = secs || [];
    if (day !== this.day) this.reset(day);
    const oEp = this.openEpoch();
    let minute = Math.floor((t - 30) / 60) * 60;
    minute = Math.min(Math.max(minute, oEp), oEp + (CLOSE_TOD - OPEN_TOD) - 60);
    let n = 0;
    for (const r of rows) {
      if (!Array.isArray(r)) continue;
      const sym = r[0], ltp = Number(r[1]), vol = Number(r[2] || 0);
      if (!sym || !(ltp > 0) || !isFinite(vol)) continue;
      const hi = r[3] ? Number(r[3]) : null, lo = r[4] ? Number(r[4]) : null, op = r[5] ? Number(r[5]) : null, pc = r[6] ? Number(r[6]) : null;
      const fno = r[7] ? 1 : 0, si = r[8] == null ? -1 : Number(r[8]);
      const prev = this.last.get(sym);
      let bars = this.bars.get(sym);
      if (!bars) { bars = new Map(); this.bars.set(sym, bars); }
      let o, dv;
      if (!prev) { const first = minute === oEp; o = first && op ? op : ltp; dv = first ? vol : 0; } // joined late: the volume so far cannot be split into minutes
      else { o = prev.ltp; dv = Math.max(0, vol - prev.vol); }
      let c = bars.get(minute);
      if (!c) { c = [o, Math.max(o, ltp), Math.min(o, ltp), ltp, 0]; bars.set(minute, c); }
      else { c[1] = Math.max(c[1], ltp); c[2] = Math.min(c[2], ltp); c[3] = ltp; }
      if (prev) {
        if (hi != null && prev.hi != null && hi > prev.hi) c[1] = Math.max(c[1], hi); // a new day high was made inside this minute
        if (lo != null && prev.lo != null && lo < prev.lo) c[2] = Math.min(c[2], lo);
      }
      c[4] += dv;
      this.last.set(sym, { ltp, vol, hi, lo });
      this.info.set(sym, { pc, op, fno, sec: si >= 0 && si < secs.length ? secs[si] : "Other" });
      n++;
    }
    if (indices && indices.length) this.indices = indices;
    if (this.firstT == null) this.firstT = t;
    this.lastT = t;
    this.nIngests++;
    return { ok: true, rows: n, minute };
  }

  // [[start epoch, o, h, l, c, v], ...] for today, grouped into tf-minute candles aligned to 09:15
  candles(sym, tf) {
    tf = tf || 1;
    const b = this.bars.get(sym);
    if (this.day == null || !b || !b.size) return [];
    const oEp = this.openEpoch(), out = [];
    let cur = null;
    for (const m of [...b.keys()].sort((a, z) => a - z)) {
      const start = oEp + Math.floor((m - oEp) / (tf * 60)) * tf * 60, [o, h, l, c, v] = b.get(m);
      if (!cur || cur[0] !== start) { cur = [start, o, h, l, c, v]; out.push(cur); }
      else { cur[2] = Math.max(cur[2], h); cur[3] = Math.min(cur[3], l); cur[4] = c; cur[5] += v; }
    }
    return out.map((x) => x.slice());
  }

  status() {
    let minutes = 0;
    for (const b of this.bars.values()) minutes = Math.max(minutes, b.size);
    return { day: this.day, symbols: this.bars.size, ingests: this.nIngests, first: this.firstT, last: this.lastT, age: this.lastT ? Date.now() / 1000 - this.lastT : null, minutes };
  }

  live() {
    const out = [];
    for (const [s, l] of this.last) {
      const i = this.info.get(s) || {}, pc = i.pc, op = i.op;
      out.push({ sym: s, ltp: l.ltp, vol: l.vol, hi: l.hi, lo: l.lo, pc, op, chg: pc ? (l.ltp / pc - 1) * 100 : null, fo: op ? (l.ltp / op - 1) * 100 : null, fno: i.fno || 0, sec: i.sec || "Other" });
    }
    return out;
  }

  // a small safety copy so a quick restart does not lose today's candles
  dump() {
    try {
      const o = { day: this.day, bars: {}, last: Object.fromEntries(this.last), info: Object.fromEntries(this.info), indices: this.indices, firstT: this.firstT, lastT: this.lastT, n: this.nIngests };
      for (const [s, b] of this.bars) o.bars[s] = Object.fromEntries(b);
      fs.writeFileSync(this.path + ".tmp", JSON.stringify(o));
      fs.renameSync(this.path + ".tmp", this.path);
    } catch (e) {}
  }
  load(nowSec) {
    try {
      const d = JSON.parse(fs.readFileSync(this.path, "utf8")), today = Math.floor(((nowSec || Date.now() / 1000) + IST) / 86400);
      if (d.day !== today) return false;
      this.reset(d.day);
      for (const s in d.bars) { const m = new Map(); for (const k in d.bars[s]) m.set(Number(k), d.bars[s][k]); this.bars.set(s, m); }
      this.last = new Map(Object.entries(d.last)); this.info = new Map(Object.entries(d.info));
      this.indices = d.indices || []; this.firstT = d.firstT; this.lastT = d.lastT; this.nIngests = d.n || 0;
      return true;
    } catch (e) { return false; }
  }
}
module.exports = { Book, IST, OPEN_TOD, CLOSE_TOD };
