"""Builds live 1-minute candles from once-a-minute NSE snapshots and aggregates them to 5m / 15m.

A snapshot row is: [symbol, last price, cumulative day volume, day high, day low, day open, previous close, in_F&O (0/1), sector index]
Each snapshot covers the minute that has just ended, so it is filed under (snapshot time - 30 seconds), clamped into the session.
High and low are exact whenever the day's high or low moved during the minute (NSE reports them); otherwise they are the highest and lowest prices we sampled.
"""
import json, os, threading, time

IST = 19800
OPEN_TOD = 33300      # 09:15 IST in seconds after midnight
CLOSE_TOD = 55800     # 15:30 IST


class Book:
    def __init__(self, path="/tmp/live_book.json"):
        self.path = path
        self.lock = threading.Lock()
        self.reset(None)

    def reset(self, day):
        self.day = day
        self.bars = {}      # symbol -> {minute_epoch: [o, h, l, c, v]}
        self.last = {}      # symbol -> {"ltp", "vol", "hi", "lo"}
        self.info = {}      # symbol -> {"pc", "op", "fno", "sec"}
        self.indices = []
        self.first_t = None
        self.last_t = None
        self.n_ingests = 0

    def open_epoch(self):
        return self.day * 86400 - IST + OPEN_TOD

    def ingest(self, t, rows, secs=None, indices=None, force=False):
        day, tod = (t + IST) // 86400, (t + IST) % 86400
        if not force and not (OPEN_TOD - 60 <= tod <= CLOSE_TOD + 30):
            return {"ok": False, "reason": "outside market hours"}
        secs = secs or []
        with self.lock:
            if day != self.day:
                self.reset(day)
            o_ep = self.open_epoch()
            minute = ((t - 30) // 60) * 60
            minute = min(max(minute, o_ep), o_ep + (CLOSE_TOD - OPEN_TOD) - 60)
            n = 0
            for r in rows:
                try:
                    sym, ltp, vol, hi, lo, op, pc = r[0], float(r[1]), float(r[2] or 0), r[3], r[4], r[5], r[6]
                    fno = int(r[7]) if len(r) > 7 and r[7] is not None else 0
                    si = int(r[8]) if len(r) > 8 and r[8] is not None else -1
                except (TypeError, ValueError, IndexError):
                    continue
                if not (ltp > 0):
                    continue
                hi = float(hi) if hi else None
                lo = float(lo) if lo else None
                prev = self.last.get(sym)
                bars = self.bars.setdefault(sym, {})
                if prev is None:
                    first = minute == o_ep
                    o = float(op) if (first and op) else ltp
                    dv = vol if first else 0.0       # joined late: the volume so far cannot be split into minutes
                else:
                    o = prev["ltp"]
                    dv = max(0.0, vol - prev["vol"])
                c = bars.get(minute)
                if c is None:
                    c = [o, max(o, ltp), min(o, ltp), ltp, 0.0]
                    bars[minute] = c
                else:
                    c[1] = max(c[1], ltp)
                    c[2] = min(c[2], ltp)
                    c[3] = ltp
                if prev is not None:
                    if hi is not None and prev["hi"] is not None and hi > prev["hi"]:
                        c[1] = max(c[1], hi)         # a new day high was made inside this minute
                    if lo is not None and prev["lo"] is not None and lo < prev["lo"]:
                        c[2] = min(c[2], lo)
                c[4] += dv
                self.last[sym] = {"ltp": ltp, "vol": vol, "hi": hi, "lo": lo}
                self.info[sym] = {"pc": float(pc) if pc else None, "op": float(op) if op else None, "fno": fno,
                                  "sec": secs[si] if 0 <= si < len(secs) else "Other"}
                n += 1
            if indices:
                self.indices = indices
            if self.first_t is None:
                self.first_t = t
            self.last_t = t
            self.n_ingests += 1
            return {"ok": True, "rows": n, "minute": minute}

    def candles(self, sym, tf=1):
        """[[start_epoch, o, h, l, c, v], ...] for today, aggregated to tf minutes aligned to 09:15."""
        with self.lock:
            b = self.bars.get(sym, {})
            if self.day is None or not b:
                return []
            o_ep, out, cur = self.open_epoch(), [], None
            for m in sorted(b):
                k = (m - o_ep) // (tf * 60)
                start = o_ep + k * tf * 60
                o, h, l, c, v = b[m]
                if cur is None or cur[0] != start:
                    cur = [start, o, h, l, c, v]
                    out.append(cur)
                else:
                    cur[2] = max(cur[2], h)
                    cur[3] = min(cur[3], l)
                    cur[4] = c
                    cur[5] += v
            return [list(x) for x in out]

    def status(self):
        with self.lock:
            now = time.time()
            return {"day": self.day, "symbols": len(self.bars), "ingests": self.n_ingests,
                    "first": self.first_t, "last": self.last_t, "age": (now - self.last_t) if self.last_t else None,
                    "minutes": max((len(b) for b in self.bars.values()), default=0)}

    def live(self):
        """One line per symbol with the latest price and the day's figures."""
        with self.lock:
            out = []
            for s, l in self.last.items():
                i = self.info.get(s, {})
                pc, op = i.get("pc"), i.get("op")
                out.append({"sym": s, "ltp": l["ltp"], "vol": l["vol"], "hi": l["hi"], "lo": l["lo"], "pc": pc, "op": op,
                            "chg": (l["ltp"] / pc - 1) * 100 if pc else None, "fo": (l["ltp"] / op - 1) * 100 if op else None,
                            "fno": i.get("fno", 0), "sec": i.get("sec", "Other")})
            return out

    # --- a small safety copy so a quick restart does not lose today's candles ---
    def dump(self):
        try:
            with self.lock:
                data = {"day": self.day, "bars": {s: {str(m): v for m, v in b.items()} for s, b in self.bars.items()},
                        "last": self.last, "info": self.info, "indices": self.indices, "first_t": self.first_t,
                        "last_t": self.last_t, "n": self.n_ingests}
            with open(self.path + ".tmp", "w") as f:
                json.dump(data, f)
            os.replace(self.path + ".tmp", self.path)
        except Exception:
            pass

    def load(self):
        try:
            with open(self.path) as f:
                d = json.load(f)
            today = (int(time.time()) + IST) // 86400
            if d.get("day") != today:
                return False
            with self.lock:
                self.day = d["day"]
                self.bars = {s: {int(m): v for m, v in b.items()} for s, b in d["bars"].items()}
                self.last, self.info, self.indices = d["last"], d["info"], d.get("indices", [])
                self.first_t, self.last_t, self.n_ingests = d.get("first_t"), d.get("last_t"), d.get("n", 0)
            return True
        except Exception:
            return False
