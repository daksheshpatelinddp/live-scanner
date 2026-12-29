// Loads earlier days' 15-minute and daily candles from Yahoo, through the Cloudflare Worker (/yahoo), so the server never calls Yahoo itself.
const IST = 19800;
class History {
  constructor(workerUrl, key, nowFn) {
    this.nowFn = nowFn || (() => Date.now() / 1000);
    this.w = (workerUrl || "").replace(/\/$/, ""); this.key = key || "";
    this.data = new Map();           // symbol -> { m15: [[t,o,h,l,c,v]...], d: [...] }
    this.tried = new Set(); this.day = null; this.loading = false; this.done = 0; this.total = 0; this.fail = 0; this.lastError = "";
  }
  async fetch1(sym, iv) {
    const r = await fetch(this.w + "/yahoo?symbol=" + encodeURIComponent(sym) + "&iv=" + iv, { headers: { "X-Key": this.key } });
    if (!r.ok) throw new Error("status " + r.status);
    const j = await r.json(), c = j.chart && j.chart.result && j.chart.result[0];
    if (!c) throw new Error("no data");
    const q = (c.indicators && c.indicators.quote && c.indicators.quote[0]) || {}, out = [];
    (c.timestamp || []).forEach((t, i) => { if (q.close && q.close[i] != null && q.high[i] != null && q.low[i] != null && q.open[i] != null) out.push([t, q.open[i], q.high[i], q.low[i], q.close[i], (q.volume && q.volume[i]) || 0]); });
    return out;
  }
  async loadMore(symbols) { // stocks that showed up after the daily load (for example a big mover from NSE's top lists)
    const add = symbols.filter((s) => !this.tried.has(s));
    if (this.loading || !this.w || !add.length) return;
    add.forEach((s) => this.tried.add(s));
    this.loading = true; this.total += add.length;
    const queue = add.slice(), work = async () => { while (queue.length) { const s = queue.shift(); try { const [m15, d] = await Promise.all([this.fetch1(s, "15m"), this.fetch1(s, "1d")]); this.data.set(s, { m15, d }); } catch (e) { this.fail++; this.lastError = s + ": " + (e.message || e); } this.done++; } };
    try { await Promise.all([work(), work(), work()]); } finally { this.loading = false; }
  }
  async loadAll(symbols) {
    if (this.loading || !this.w) return;
    this.tried = new Set(symbols);
    this.loading = true; this.total = symbols.length; this.done = 0; this.fail = 0; this.lastError = "";
    const queue = symbols.slice(), today = Math.floor((this.nowFn() + IST) / 86400);
    const work = async () => {
      while (queue.length) {
        const s = queue.shift();
        try { const [m15, d] = await Promise.all([this.fetch1(s, "15m"), this.fetch1(s, "1d")]); this.data.set(s, { m15, d }); }
        catch (e) { this.fail++; this.lastError = s + ": " + (e.message || e); }
        this.done++;
      }
    };
    try { await Promise.all([work(), work(), work()]); this.day = today; } finally { this.loading = false; }
  }
  status() { return { loaded: this.data.size, total: this.total, done: this.done, fail: this.fail, loading: this.loading, error: this.lastError, day: this.day }; }
}
module.exports = { History };
