const http = require("http"), fs = require("fs"), path = require("path");
const { Book } = require("./candles"), { History } = require("./history"), { computeStock, isStar } = require("./engine");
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
let SCAN = { key: "", t: 0, body: null };
function scan(cfg) {
  const key = JSON.stringify(cfg), now = nowSec();
  if (SCAN.body && SCAN.key === key && now - SCAN.t < 15) return SCAN.body;
  const stocks = BOOK.live().map((s) => {
    const r = computeStock(s.sym, HIST.data.get(s.sym), BOOK.candles(s.sym, 15), cfg, now);
    return { sym: s.sym, sec: s.sec, fno: s.fno, ltp: s.ltp, vol: s.vol, chg: s.chg, fo: s.fo, t: r.t, rv15: r.rv15, rvd: r.rvd, s15: r.s15, orb: r.orb, sg: r.sg, star: isStar(r, s.chg, s.fo) };
  });
  SCAN = { key, t: now, body: { t: now, status: BOOK.status(), history: HIST.status(), indices: BOOK.indices, stocks } };
  return SCAN.body;
}

const send = (res, code, body, type) => {
  res.writeHead(code, { "Content-Type": type || "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const page = (name) => { try { return fs.readFileSync(path.join(__dirname, name)); } catch (e) { return null; } };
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
  if (u.pathname === "/api/status") return send(res, 200, { ...BOOK.status(), history: HIST.status() });
  if (u.pathname === "/api/candles") {
    const sym = (u.searchParams.get("symbol") || "").toUpperCase(), tfq = u.searchParams.get("tf") || "1";
    const tf = ["1", "3", "5", "15", "30", "60"].includes(tfq) ? Number(tfq) : 1;
    return send(res, 200, { symbol: sym, tf, candles: BOOK.candles(sym, tf) });
  }
  if (u.pathname === "/api/live") return send(res, 200, { stocks: BOOK.live(), indices: BOOK.indices, status: BOOK.status() });
  if (u.pathname === "/api/scan") return send(res, 200, scan(cfgOf(u)));
  if (u.pathname === "/" || u.pathname === "/home") {
    const p = page(u.pathname === "/" ? "index.html" : "home.html");
    return p ? send(res, 200, p, "text/html; charset=utf-8") : send(res, 500, "page missing", "text/plain");
  }
  send(res, 404, { ok: false, reason: "not found" });
});
if (require.main === module) server.listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("live scanner server on " + (process.env.PORT || 3000)));
module.exports = { server, BOOK, HIST };
