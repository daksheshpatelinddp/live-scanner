// Collector: every minute during market hours, read NSE's live feed and send a compact snapshot to the Render server.
// Env: INGEST_KEY (secret, set in the Cloudflare dashboard; must equal the one on Render).
// Pages on this Worker's address: /status (what the last run did), /run (send one snapshot now), /run?force=1 (even outside market hours).
// Put your Render address between the quotes on the next line (no slash at the end). Nothing else needs editing.
const RENDER_URL_DEFAULT = "https://YOUR-SERVICE.onrender.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MW = "/api/NextApi/apiClient/marketWatchApi?functionName=getIndicesData&symbol=";
const SYMKEYS = ["symbol", "cmSymbol", "symbolName", "identifier"];
const jarStr = (j) => Object.entries(j).map(([k, v]) => k + "=" + v).join("; ");
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/,/g, "")); return isFinite(n) ? n : null; };
const pick = (r, keys) => { for (const k of keys) if (r[k] != null && r[k] !== "") return r[k]; return null; };
const csv = (t) => t.split(/\r?\n/).filter(Boolean).map((l) => l.split(",").map((x) => x.trim().replace(/^"|"$/g, "")));
function findRows(j) {
  if (Array.isArray(j)) return j;
  if (!j || typeof j !== "object") return [];
  for (const k of ["data", "dataList", "rows", "stocks"]) {
    const v = j[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") { const r = findRows(v); if (r.length) return r; }
  }
  return [];
}
async function getCookies() {
  const jar = {};
  for (const u of ["https://www.nseindia.com/", "https://www.nseindia.com/market-data/live-equity-market"]) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "text/html,*/*", "Accept-Language": "en-US,en;q=0.9", "Cookie": jarStr(jar) } });
      (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach((c) => { const kv = c.split(";")[0], i = kv.indexOf("="); if (i > 0) jar[kv.slice(0, i)] = kv.slice(i + 1); });
    } catch (e) {}
  }
  return jarStr(jar);
}
async function nse(path, ck, log, name) {
  try {
    const r = await fetch("https://www.nseindia.com" + path, { headers: { "User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/market-data/live-equity-market", "Cookie": ck, "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin" } });
    const t = await r.text(), e = { name, status: r.status };
    log.push(e);
    if (!r.ok) { e.head = t.slice(0, 80); return null; }
    const j = JSON.parse(t), rows = findRows(j);
    e.rows = rows.length;
    if (rows[0]) e.sample = JSON.stringify(rows[0]).slice(0, 400);
    return j;
  } catch (e) { log.push({ name, status: "error", head: String(e.message || e) }); return null; }
}
let STATIC = null, STATIC_T = 0;
async function getStatic(log) { // sector (NSE industry) and F&O membership, refreshed every 6 hours
  if (STATIC && Date.now() - STATIC_T < 6 * 3600e3) return STATIC;
  const get = async (u, name) => { try { const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "*/*" } }); log.push({ name, status: r.status }); return r.ok ? await r.text() : ""; } catch (e) { log.push({ name, status: "error" }); return ""; } };
  const [a, b, c] = await Promise.all([
    get("https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv", "Industry list"),
    get("https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv", "F&O list"),
    get("https://nsearchives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv", "Total market list"),
  ]);
  const ind = {}, fo = new Set();
  [a, c].forEach((txt) => { const A = csv(txt); if (A.length) { const hi = A[0].findIndex((x) => /industry/i.test(x)), hs = A[0].findIndex((x) => /^symbol/i.test(x)); A.slice(1).forEach((r) => { if (r[hs] && !ind[r[hs]]) ind[r[hs]] = r[hi]; }); } });
  const B = csv(b); if (B.length) { const hs = B[0].findIndex((x) => /^symbol/i.test(x)); B.slice(1).forEach((r) => { if (r[hs]) fo.add(r[hs]); }); }
  if (Object.keys(ind).length) { STATIC = { ind, fo }; STATIC_T = Date.now(); }
  return { ind, fo };
}
const LISTS = ["NIFTY 500", "NIFTY MIDCAP 150", "NIFTY SMALLCAP 250", "NIFTY MICROCAP 250", "NIFTY TOTAL MARKET", "SECURITIES IN F&O"]; // same lists the current scanner uses; stocks are merged
const GUESS = { "NIFTY SMALLCAP 250": "NIFTY SMLCAP 250", "NIFTY MICROCAP 250": "NIFTY MICROCAP250", "NIFTY TOTAL MARKET": "NIFTY TOTAL MKT" }; // NSE sometimes wants the short index symbol
async function snapshot(log) {
  const ck = await getCookies();
  const [st, ai] = await Promise.all([getStatic(log), nse("/api/allIndices", ck, log, "All indices")]);
  const symOf = {};
  findRows(ai).forEach((x) => { if (x.index && x.indexSymbol) symOf[String(x.index).toUpperCase()] = String(x.indexSymbol); });
  const lj = await Promise.all(LISTS.map(async (n) => {
    const alt = symOf[n] && symOf[n] !== n ? symOf[n] : GUESS[n] || null;
    let j = await nse(MW + encodeURIComponent(alt || n), ck, log, alt ? n + " as " + alt : n);
    if (alt && !findRows(j).length) j = await nse(MW + encodeURIComponent(n), ck, log, n + " (retry)");
    return j;
  }));
  const vj = await Promise.all(["gainers", "loosers"].map((k) => nse("/api/live-analysis-variations?index=" + k, ck, log, "NSE top " + k)));
  const secs = [], si = {}, rows = [], seen = new Set();
  lj.forEach((j) => findRows(j).forEach((x) => {
    const sym = pick(x, SYMKEYS), ltp = num(pick(x, ["lastPrice", "ltp", "lastTradedPrice", "last", "price"]));
    if (!sym || seen.has(sym) || x.priority === 1 || !(ltp > 0) || /^NIFTY|^SECURITIES|^INDIA VIX/.test(sym)) return;
    seen.add(sym);
    const pch = num(pick(x, ["pChange", "pchange", "perChange", "percentChange"]));
    let pc = num(pick(x, ["previousClose", "prevClose", "pClose", "previousClosePrice", "prevClosePrice"]));
    if (!pc && pch != null) pc = ltp / (1 + pch / 100);
    const op = num(pick(x, ["open", "openPrice", "dayOpen"])), vol = num(pick(x, ["totalTradedVolume", "tradedQuantity", "volume", "totalTradedQty", "tradedVolume"])) || 0;
    const hi = num(pick(x, ["dayHigh", "high", "highPrice"])), lo = num(pick(x, ["dayLow", "low", "lowPrice"]));
    const sec = st.ind[sym] || "Other";
    if (!(sec in si)) { si[sec] = secs.length; secs.push(sec); }
    rows.push([sym, ltp, vol, hi, lo, op > 0 ? op : null, pc, st.fo.has(sym) ? 1 : 0, si[sec]]);
  }));
  // NSE's own top gainers and losers lists cover every listed stock, so a stock that moves a lot is never missed even if it is outside the lists above
  let extra = 0;
  vj.forEach((j, idx) => {
    if (!j || typeof j !== "object") return;
    log.push({ name: "NSE top " + (idx ? "losers" : "gainers") + " lists", keys: Object.keys(j).join(",") });
    const arrs = [];
    Object.keys(j).forEach((k) => { const v = j[k]; if (Array.isArray(v)) arrs.push(v); else if (v && Array.isArray(v.data)) arrs.push(v.data); });
    arrs.forEach((a) => a.forEach((x) => {
      const sym = pick(x, ["symbol"]), ltp = num(pick(x, ["ltp", "lastPrice"]));
      if (!sym || seen.has(sym) || !(ltp > 0)) return;
      seen.add(sym);
      const op = num(pick(x, ["open_price", "open"])), hi = num(pick(x, ["high_price", "dayHigh"])), lo = num(pick(x, ["low_price", "dayLow"])), pc = num(pick(x, ["prev_price", "previousClose"])), vol = num(pick(x, ["trade_quantity", "totalTradedVolume"])) || 0;
      const sec = st.ind[sym] || "Other";
      if (!(sec in si)) { si[sec] = secs.length; secs.push(sec); }
      rows.push([sym, ltp, vol, hi, lo, op > 0 ? op : null, pc, st.fo.has(sym) ? 1 : 0, si[sec]]);
      extra++;
    }));
  });
  log.push({ name: "Extra stocks added from NSE top lists", rows: extra });
  const indices = [];
  findRows(ai).forEach((x) => { const n = x.index || x.indexSymbol, last = num(x.last); if (n && last > 0) indices.push([n, last, num(x.previousClose), num(x.open), num(x.advances), num(x.declines), x.key || ""]); });
  return { rows, secs, indices };
}
const istTod = () => (Math.floor(Date.now() / 1000) + 19800) % 86400;
let LAST = { note: "nothing has run yet" };
async function push(env, force) {
  const log = [], t0 = Date.now(), snap = await snapshot(log);
  const out = { time: new Date().toISOString(), stocks: snap.rows.length, indices: snap.indices.length, nse: log };
  if (!snap.rows.length) { out.result = "NSE returned no stock rows"; LAST = out; return out; }
  const base = (env.RENDER_URL || RENDER_URL_DEFAULT).replace(/\/$/, "");
  if (/YOUR-SERVICE/.test(base)) { out.result = "Render address not set: edit RENDER_URL_DEFAULT at the top of worker.js"; LAST = out; return out; }
  if (!env.INGEST_KEY) { out.result = "INGEST_KEY secret is not set in Cloudflare (Workers, your worker, Settings, Variables and Secrets, add a Secret named INGEST_KEY)"; LAST = out; return out; }
  try {
    const r = await fetch(base + "/ingest", { method: "POST", headers: { "Content-Type": "application/json", "X-Key": env.INGEST_KEY }, body: JSON.stringify({ t: Math.floor(Date.now() / 1000), rows: snap.rows, secs: snap.secs, indices: snap.indices, force: !!force }) });
    out.result = "server answered " + r.status + ": " + (await r.text()).slice(0, 200);
  } catch (e) { out.result = "could not reach the server: " + String(e.message || e); }
  out.ms = Date.now() - t0;
  LAST = out;
  return out;
}
export default {
  async scheduled(event, env, ctx) {
    const d = new Date(Date.now() + 19800000), wd = d.getUTCDay(), tod = istTod();
    if (wd === 0 || wd === 6 || tod < 33240 || tod > 55860) return; // 9:14 to 15:31 IST, Monday to Friday
    ctx.waitUntil(push(env, false));
  },
  async fetch(request, env, ctx) {
    const u = new URL(request.url), h = { "Content-Type": "application/json" };
    if (u.pathname === "/yahoo") { // earlier days' candles for the Render server (kept private by the same key)
      if (!env.INGEST_KEY || request.headers.get("X-Key") !== env.INGEST_KEY) return new Response("forbidden", { status: 403 });
      const sym = (u.searchParams.get("symbol") || "").toUpperCase().replace(/[^A-Z0-9&_^-]/g, ""), q = { "15m": "interval=15m&range=60d", "1d": "interval=1d&range=2y" }[u.searchParams.get("iv")];
      if (!sym || !q) return new Response("bad request", { status: 400 });
      const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + (sym[0] === "^" ? "" : ".NS") + "?" + q, { headers: { "User-Agent": UA, "Accept": "application/json" } });
      return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
    }
    if (u.pathname === "/run" && u.searchParams.get("async") === "1") { // for an outside timer (such as cron-job.org): answer at once, finish the work in the background
      const d = new Date(Date.now() + 19800000), wd = d.getUTCDay(), tod = istTod(), force = u.searchParams.get("force") === "1";
      if (!force && (wd === 0 || wd === 6 || tod < 33240 || tod > 55860)) return new Response(JSON.stringify({ started: false, reason: "market is closed" }), { headers: h });
      ctx.waitUntil(push(env, force));
      return new Response(JSON.stringify({ started: true }), { headers: h });
    }
    if (u.pathname === "/run") return new Response(JSON.stringify(await push(env, u.searchParams.get("force") === "1"), null, 1), { headers: h });
    return new Response(JSON.stringify({ about: "live scanner collector", last_run_in_this_instance: LAST, tip: "open /run?force=1 to send one snapshot now" }, null, 1), { headers: h });
  },
};
