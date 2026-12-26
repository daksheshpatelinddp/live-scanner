import os, threading, time
from flask import Flask, jsonify, request, send_from_directory
from candles import Book

app = Flask(__name__, static_folder="static")
BOOK = Book()
BOOK.load()
KEY = os.environ.get("INGEST_KEY", "")


def _saver():
    while True:
        time.sleep(120)
        BOOK.dump()


threading.Thread(target=_saver, daemon=True).start()


@app.post("/ingest")
def ingest():
    if not KEY:
        return jsonify(ok=False, reason="INGEST_KEY is not set on the server"), 500
    if request.headers.get("X-Key", "") != KEY:
        return jsonify(ok=False, reason="wrong key"), 403
    j = request.get_json(silent=True) or {}
    if "t" not in j or "rows" not in j:
        return jsonify(ok=False, reason="bad payload"), 400
    res = BOOK.ingest(int(j["t"]), j["rows"], j.get("secs"), j.get("indices"), force=bool(j.get("force")))
    return jsonify(res)


@app.get("/api/status")
def status():
    return jsonify(BOOK.status())


@app.get("/api/candles")
def candles():
    sym = (request.args.get("symbol") or "").upper()
    tf = request.args.get("tf", "1")
    tf = int(tf) if tf in ("1", "3", "5", "15", "30", "60") else 1
    return jsonify(symbol=sym, tf=tf, candles=BOOK.candles(sym, tf))


@app.get("/api/live")
def live():
    return jsonify(stocks=BOOK.live(), indices=BOOK.indices, status=BOOK.status())


@app.get("/")
def home():
    return send_from_directory(app.static_folder, "index.html")
