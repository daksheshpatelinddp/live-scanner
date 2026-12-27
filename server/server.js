const http = require("http"), fs = require("fs"), path = require("path");
const { Book } = require("./candles");
const BOOK = new Book();
BOOK.load();
setInterval(() => BOOK.dump(), 120000);
const KEY = process.env.INGEST_KEY || "";
const PAGE = path.join(__dirname, "static", "index.html");

const send = (res, code, body, type) => {
  res.writeHead(code, { "Content-Type": type || "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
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
      send(res, 200, BOOK.ingest(Number(j.t), j.rows, j.secs, j.indices, !!j.force));
    });
    return;
  }
  if (req.method !== "GET") return send(res, 405, { ok: false });
  if (u.pathname === "/api/status") return send(res, 200, BOOK.status());
  if (u.pathname === "/api/candles") {
    const sym = (u.searchParams.get("symbol") || "").toUpperCase(), tfq = u.searchParams.get("tf") || "1";
    const tf = ["1", "3", "5", "15", "30", "60"].includes(tfq) ? Number(tfq) : 1;
    return send(res, 200, { symbol: sym, tf, candles: BOOK.candles(sym, tf) });
  }
  if (u.pathname === "/api/live") return send(res, 200, { stocks: BOOK.live(), indices: BOOK.indices, status: BOOK.status() });
  if (u.pathname === "/") { try { return send(res, 200, fs.readFileSync(PAGE), "text/html; charset=utf-8"); } catch (e) { return send(res, 500, "page missing"); } }
  send(res, 404, { ok: false, reason: "not found" });
});
if (require.main === module) server.listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("live scanner server on " + (process.env.PORT || 3000)));
module.exports = { server, BOOK };
