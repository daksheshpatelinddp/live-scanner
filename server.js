const http = require("http"), fs = require("fs"), path = require("path");
const { Book } = require("./candles"), { History } = require("./history"), { computeStock, histStats, isStar, targets } = require("./engine");
const BOOK = new Book(); BOOK.load();
const KEY = process.env.INGEST_KEY || "", WORKER = process.env.WORKER_URL || "";
const nowSec = () => (process.env.TEST_NOW ? Number(process.env.TEST_NOW) : Date.now() / 1000);
const HIST = new History(WORKER, KEY, nowSec);
setInterval(() => BOOK.dump(), 120000);

// Earlier days' candles are loaded once a day, as soon as the live feed has told us which stocks exist (F&O stocks first).
function kick() {
  if (!WORKER || HIST.loading) return;
  const today = Math.floor((nowSec() + 19800) / 86400);
  if (HIST.day === today && HIST.data.size) return;
  const live = BOOK.live();
  if (!live.length) return;
  HIST.loadAll(live.sort((a, b) => b.fno - a.fno).map((x) => x.sym));
}
setInterval(kick, 30000); setTimeout(kick, 5000);

function cfgOf(u) {
  const g = (k) => u.searchParams.get(k), num = (k, d, lo, hi) => { const v = parseInt(g(k), 10); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  return { len: num("len", 20, 0, 200), k: num("k", 3, 1, 20), mode: g("mode") === "and" ? "and" : "or", win: g("win") === "10" ? 10 : 20 };
}
const calc = (sym, cfg, now) => { const l = BOOK.last.get(sym); return l ? computeStock(sym, HIST.data.get(sym), (tf) => BOOK.candles(sym, tf), cfg, now, l.ltp) : null; };

// ---- answers shaped like the current site's API, so its pages work unchanged ----
function intraday(syms, cfg) {
  const now = nowSec(), data = {};
  syms.slice(0, 500).forEach((s) => {
    const r = calc(s, cfg, now);
    data[s] = !r ? null : { asof: now, rb: r.rb, h3: r.ch.h3, h1: r.ch.h1, m15: r.ch.m15, m5: r.ch.m5, r1: r.r1, r3: r.r3, r5: r.r5, r15: r.r15, r30: r.r30, r60: r.r60, r4: r.r4, rd: r.rd,
      t1: r.t[0], t3: r.t[1], t5: r.t[2], t15: r.t[3], t60: r.t[4], t240: r.t[5], s15: r.s15, sg: r.sg, orbH: r.orb ? r.orb[0] : null, orbL: r.orb ? r.orb[1] : null };
  });
  return { ts: new Date(now * 1000).toISOString(), data };
}
function historyAnswer(syms, cfg) { // from the earlier days' daily candles already held by the server
  const now = nowSec(), data = {};
  syms.slice(0, 500).forEach((s) => { const l = BOOK.last.get(s); data[s] = histStats(HIST.data.get(s), cfg, l ? l.ltp : null, now); });
  return { ts: new Date(now * 1000).toISOString(), data };
}
const SEC = [["PSU Bank", /^NIFTY PSU BANK$/i], ["Realty", /^NIFTY REALTY$/i], ["Cons. Durables", /^NIFTY CONSUMER DURABLES$/i], ["FMCG", /^NIFTY FMCG$/i], ["Commodities", /^NIFTY COMMODITIES$/i], ["Infra", /^NIFTY INFRASTRUCTURE$/i], ["Healthcare", /^NIFTY HEALTHCARE( INDEX)?$/i], ["Consumption", /^NIFTY (INDIA )?CONSUMPTION$/i], ["Services", /^NIFTY SERVICES? SECTOR$/i], ["Metal", /^NIFTY METAL$/i], ["Private Bank", /^NIFTY PRIVATE BANK$/i], ["Auto", /^NIFTY AUTO$/i], ["Pharma", /^NIFTY PHARMA$/i], ["Energy", /^NIFTY ENERGY$/i], ["IT", /^NIFTY IT$/i], ["Oil & Gas", /^NIFTY OIL (&|AND) GAS$/i], ["PSE", /^NIFTY PSE$/i], ["Media", /^NIFTY MEDIA$/i], ["Defence", /^NIFTY (INDIA )?DEFENCE$/i]];
function strategy() {
  const secs = [], miss = [];
  SEC.forEach(([lbl, re]) => { const x = BOOK.indices.find((r) => re.test(r[0])); if (x && x[1] && x[3]) secs.push({ n: x[0], lbl, chg: x[2] ? (x[1] / x[2] - 1) * 100 : null, fo: (x[1] / x[3] - 1) * 100, adv: x[4], dec: x[5] }); else miss.push(lbl); });
  secs.sort((a, b) => (b.fo || 0) - (a.fo || 0));
  const bull = secs.filter((x) => x.fo > 0).length, bear = secs.filter((x) => x.fo < 0).length, call = bull >= 10 ? 1 : bear >= 10 ? -1 : 0, live = BOOK.live();
  const pick = (d, n) => live.filter((s) => s.fo != null && s.chg != null && s.chg * d > 0 && s.fo * d > 0 && s.vol >= 200000).sort((a, b) => Math.abs(b.fo) - Math.abs(a.fo)).slice(0, n).map((s) => ({ dir: d, sym: s.sym, sec: s.sec, ltp: s.ltp, chg: s.chg, fo: s.fo, vol: s.vol }));
  return { ts: new Date(nowSec() * 1000).toISOString(), call, bull, bear, n: secs.length, miss, secs, cands: [...pick(1, 12), ...pick(-1, 12)] };
}
function strategyCheck(syms, dir, cfg) {
  const now = nowSec(), data = {};
  syms.slice(0, 40).forEach((s) => {
    const r = calc(s, cfg, now);
    if (!r) { data[s] = { err: "no live data for this stock yet" }; return; }
    const sg = dir > 0 ? r.sigL : r.sigS, out = { rv: sg ? sg.rv : r.r15, r15: r.r15, r30: r.r30, r60: r.r60, r4: r.r4, rd: r.rd, orbH: r.orb ? r.orb[0] : null, orbL: r.orb ? r.orb[1] : null, sig: sg ? { entry: sg.en, sl: sg.sl, t: sg.t } : null };
    if (sg && sg.rv != null && sg.rv >= 2) {
      out.tf = { m15: r.t[3], h1: r.t[4], h4: r.t[5], d1: r.t[6] };
      out.trendOk = [3, 4, 5, 6].every((i) => r.t[i] === dir);
      out.tg = targets(dir, sg.en, sg.sl, r.levels());
    }
    data[s] = out;
  });
  return { ts: new Date(now * 1000).toISOString(), data };
}
let SCAN = { key: "", t: 0, body: null };
function scan(cfg) { // a compact overview of every stock (also handy for checking the engine)
  const key = JSON.stringify(cfg), now = nowSec();
  if (SCAN.body && SCAN.key === key && now - SCAN.t < 15) return SCAN.body;
  const stocks = BOOK.live().map((s) => { const r = calc(s.sym, cfg, now); return { sym: s.sym, sec: s.sec, fno: s.fno, ltp: s.ltp, vol: s.vol, chg: s.chg, fo: s.fo, t: r.t, rv15: r.r15, rvd: r.rd, s15: r.s15, orb: r.orb, sg: r.sg, star: isStar({ sg: r.sg, t: r.t }, s.chg, s.fo) }; });
  SCAN = { key, t: now, body: { t: now, status: BOOK.status(), history: HIST.status(), indices: BOOK.indices, stocks } };
  return SCAN.body;
}

const send = (res, code, body, type) => {
  res.writeHead(code, { "Content-Type": type || "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const PAGES = { "/": "index.html", "/index.html": "index.html", "/status": "status.html", "/status.html": "status.html", "/stock.html": "stock.html", "/strategy.html": "strategy.html", "/backtest.html": "backtest.html" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "X-Key, Content-Type" }); return res.end(); }
  if (req.method === "POST" && u.pathname === "/ingest") {
    if (!KEY) return send(res, 500, { ok: false, reason: "INGEST_KEY is not set on the server" });
    if (req.headers["x-key"] !== KEY) return send(res, 403, { ok: false, reason: "wrong key" });
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 8e6) req.destroy(); else chunks.push(c); });
    req.on("end", () => {
      let j; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { return send(res, 400, { ok: false, reason: "bad payload" }); }
      if (!j || j.t == null || !Array.isArray(j.rows)) return send(res, 400, { ok: false, reason: "bad payload" });
      const r = BOOK.ingest(Number(j.t), j.rows, j.secs, j.indices, !!j.force);
      setTimeout(kick, 100);
      send(res, 200, r);
    });
    return;
  }
  if (req.method !== "GET") return send(res, 405, { ok: false });
  try {
    if (u.pathname === "/api/status") return send(res, 200, { ...BOOK.status(), history: HIST.status() });
    if (u.pathname === "/api/candles") {
      const sym = (u.searchParams.get("symbol") || "").toUpperCase(), tfq = u.searchParams.get("tf") || "1";
      return send(res, 200, { symbol: sym, tf: ["1", "3", "5", "15", "30", "60"].includes(tfq) ? Number(tfq) : 1, candles: BOOK.candles(sym, ["1", "3", "5", "15", "30", "60"].includes(tfq) ? Number(tfq) : 1) });
    }
    if (u.pathname === "/api/live") return send(res, 200, { stocks: BOOK.live(), indices: BOOK.indices, status: BOOK.status() });
    const syms = (u.searchParams.get("symbols") || "").toUpperCase().split(",").map((x) => x.trim()).filter(Boolean);
    if (u.pathname === "/api/intraday") return send(res, 200, intraday(syms, cfgOf(u)));
    if (u.pathname === "/api/history") return send(res, 200, historyAnswer(syms, cfgOf(u)));
    if (u.pathname === "/api/strategy") return send(res, 200, strategy());
    if (u.pathname === "/api/strategy/check") return syms.length ? send(res, 200, strategyCheck(syms, u.searchParams.get("dir") === "-1" ? -1 : 1, cfgOf(u))) : send(res, 400, { error: "symbols missing" });
    if (u.pathname === "/api/scan") return send(res, 200, scan(cfgOf(u)));
    if (PAGES[u.pathname]) { const p = fs.readFileSync(path.join(__dirname, PAGES[u.pathname])); return send(res, 200, p, "text/html; charset=utf-8"); }
  } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
  send(res, 404, { ok: false, reason: "not found" });
});
if (require.main === module) server.listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("live scanner server on " + (process.env.PORT || 3000)));
module.exports = { server, BOOK, HIST };
