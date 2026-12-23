#!/usr/bin/env python3
"""Ghosted, a local web app. Run:  python3 server.py   then open http://localhost:4176"""
import base64, json, re, sys, threading, time, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import pipeline as p

PORT = 4176
WEB = Path(__file__).resolve().parent / "web"
DATA = Path(__file__).resolve().parent / "data"
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml",
         ".eml": "message/rfc822", ".csv": "text/csv; charset=utf-8"}
ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")
MAX_BODY = 256 * 1024
FILE = re.compile(r"^(?:L?[\w-]{1,80}\.eml|crm_updates\.csv)$")
LIVE = {}                      # run id -> list of events, kept in memory while the app is open
WAITING = {}                   # run id -> [threading.Event, decisions]
LOCK = threading.Condition()


def start(run_id):
    """Run the pipeline in the background. One at a time, so costs stay predictable."""
    with LOCK:
        if any(ev and ev[-1]["type"] not in ("done", "failed") for ev in LIVE.values()):
            raise p.PipelineError("A run is already going. Let it finish first.")
        LIVE[run_id] = [{"type": "queued"}]
    log = p.RUNS / run_id / "events.jsonl"
    log.write_text("")

    def emit(kind, **data):
        ev = dict(data, type=kind, t=round(time.time(), 2))
        with LOCK:
            LIVE[run_id].append(ev)
            LOCK.notify_all()
        with log.open("a") as fh:
            fh.write(json.dumps(ev, ensure_ascii=False, default=str) + "\n")

    def wait():
        gate = [threading.Event(), None]
        WAITING[run_id] = gate
        gate[0].wait()
        WAITING.pop(run_id, None)
        return gate[1]

    def work():
        try:
            p.execute(p.RUNS / run_id, emit, wait)
        except p.PipelineError as e:
            emit("failed", text=str(e), can_resume=e.retry)
        except Exception as e:  # keep the page informed whatever happens
            print("Unexpected:", repr(e), file=sys.stderr)
            emit("failed", text=f"Something broke: {type(e).__name__}. Details are in the terminal.", can_resume=True)
    threading.Thread(target=work, daemon=True).start()


def new_run(body):
    own = body.get("source") == "data"
    if own and not (DATA / "inbox.json").exists():
        raise p.PipelineError("Put inbox.json and crm.csv (and optionally call_notes.json and offer.md) in a folder named data/ next to server.py.", retry=False)
    folder = DATA if own else p.SAMPLE
    cfg = {"name": "Your inbox" if own else "Brightwire Automation", "sample": not own, "folder": str(folder)}
    run_id = f"{'inbox' if own else 'brightwire'}-{time.strftime('%m%d-%H%M%S')}"
    (p.RUNS / run_id).mkdir(parents=True)
    p.save(p.RUNS / run_id / "config.json", cfg)
    start(run_id)
    return run_id


def whole_run(run_id):
    r = p.RUNS / run_id
    events = [json.loads(line) for line in (r / "events.jsonl").read_text().splitlines() if line.strip()] \
        if (r / "events.jsonl").exists() else []
    return {"id": run_id, "config": p.load(r / "config.json"), "events": events}


def list_runs():
    out = []
    for f in p.RUNS.glob("*/result.json"):
        cfg, res = p.load(f.parent / "config.json"), p.load(f)
        out.append({"id": f.parent.name, "name": cfg["name"], "finished": res["summary"]["finished"],
                    "dead": res["summary"]["dead"], "saved": res["summary"]["saved"]})
    return sorted(out, key=lambda x: x["finished"], reverse=True)


class App(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, body, status=200, kind="application/json", download=None):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, default=str).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def local(self):
        """Only pages served by this app may use it, because a run spends real credit."""
        hosts = {f"localhost:{self.server.server_port}", f"127.0.0.1:{self.server.server_port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (origin is None or urlparse(origin).netloc in hosts)

    def file(self, path, root, download=None):
        path = path.resolve()
        if root.resolve() in path.parents and path.is_file() and path.suffix in TYPES:
            return self.send(path.read_bytes(), kind=TYPES[path.suffix], download=download)
        self.send({"error": "Not found"}, 404)

    def do_GET(self):
        if not self.local():
            return self.send({"error": "Local use only"}, 403)
        path = urlparse(self.path).path
        parts = path.strip("/").split("/")
        try:
            if path == "/":
                return self.file(WEB / "index.html", WEB)
            if path in ("/style.css", "/app.js"):
                return self.file(WEB / path[1:], WEB)
            if parts[0] == "fonts" and len(parts) == 2:
                return self.file(WEB / "fonts" / parts[1], WEB)
            if parts[0] == "files" and len(parts) == 3 and ID.match(parts[1]) and FILE.match(parts[2]):
                run = p.RUNS / parts[1]
                where = run if parts[2] == "crm_updates.csv" else run / "outbox"
                return self.file(where / parts[2], run, download=parts[2])
            if path == "/api/runs":
                active = [k for k, ev in LIVE.items() if ev[-1]["type"] not in ("done", "failed")]
                return self.send({"runs": list_runs(), "active": active[0] if active else None})
            if len(parts) == 3 and ID.match(parts[2]) and (p.RUNS / parts[2]).is_dir():
                if parts[:2] == ["api", "run"]:
                    return self.send(whole_run(parts[2]))
                if parts[:2] == ["api", "events"]:
                    return self.stream(parts[2])
            self.send({"error": "Not found"}, 404)
        except p.PipelineError as e:
            self.send({"error": str(e)}, 502)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def stream(self, run_id):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        sent = int(self.headers.get("Last-Event-ID") or 0)
        while True:
            with LOCK:
                if len(LIVE.get(run_id, [])) <= sent:
                    LOCK.wait(15)
                batch = LIVE.get(run_id, [])[sent:]
            for ev in batch:
                sent += 1
                self.wfile.write(f"id: {sent}\ndata: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n".encode())
            if not batch:
                self.wfile.write(b": still here\n\n")
            self.wfile.flush()
            if (batch and batch[-1]["type"] in ("done", "failed")) or run_id not in LIVE:
                self.close_connection = True
                return

    def do_POST(self):
        if not self.local() or "application/json" not in (self.headers.get("Content-Type") or ""):
            self.close_connection = True      # the body was not read, so this connection cannot be reused
            return self.send({"error": "Local use only"}, 403)
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size > MAX_BODY:
                self.close_connection = True
                return self.send({"error": "That request is too big."}, 413)
            body = json.loads(self.rfile.read(size) or "{}")
            parts = urlparse(self.path).path.strip("/").split("/")
            if parts == ["api", "run"]:
                return self.send({"id": new_run(body)})
            ok_id = len(parts) == 3 and ID.match(parts[2]) and (p.RUNS / parts[2]).is_dir()
            if parts[:2] == ["api", "approve"] and ok_id:
                gate = WAITING.get(parts[2])
                if not gate:
                    raise p.PipelineError("This run isn't waiting for your approval.")
                gate[1] = {str(k): dict(v) for k, v in dict(body.get("decisions") or {}).items() if isinstance(v, dict)}
                gate[0].set()
                return self.send({"ok": True})
            if parts[:2] == ["api", "resume"] and ok_id:
                start(parts[2])
                return self.send({"id": parts[2]})
            self.send({"error": "Not found"}, 404)
        except p.PipelineError as e:
            self.send({"error": str(e)}, 400)
        except (ValueError, TypeError):
            self.send({"error": "That request did not make sense."}, 400)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else PORT
    p.RUNS.mkdir(exist_ok=True)
    srv = ThreadingHTTPServer(("127.0.0.1", port), App)
    srv.daemon_threads = True
    print(f"Ghosted is open at http://localhost:{port}   (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.6, webbrowser.open, [f"http://localhost:{port}"]).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
