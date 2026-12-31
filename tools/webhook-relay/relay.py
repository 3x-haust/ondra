import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


UUID = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
SLUG = r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}"
LIMITS = {"github": 4 * 1024 * 1024, "posthog": 8192, "stream": 1024}
OPEN = ("opened", "edited", "reopened")
GITHUB = {
    "issues": ("issue", None, OPEN),
    "pull_request": ("pull_request", None, OPEN + ("ready_for_review", "review_requested", "synchronize")),
    "issue_comment": ("issue", "comment", ("created", "edited")),
    "pull_request_review": ("pull_request", "review", ("submitted", "edited")),
    "pull_request_review_comment": ("pull_request", "comment", ("created", "edited")),
}


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def unique_keys(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError
    return data


def parse_object(raw):
    data = json.loads(raw, object_pairs_hook=unique_keys)
    if not isinstance(data, dict):
        raise ValueError
    return data


def parse_routes(raw):
    routes = parse_object(raw)
    if not routes:
        raise ValueError
    for slug, route in routes.items():
        if not matches(SLUG, slug) or not isinstance(route, dict):
            raise ValueError
        fields = {
            "repo": r"[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}",
            "project": r"[0-9]{1,18}",
            **dict.fromkeys(("github", "posthog", "reader"), r"[!-~]{1,512}"),
        }
        if "survey" in route:
            fields.update(survey=UUID)
        else:
            fields.update(host=r"[a-zA-Z0-9.-]{1,253}", pathPrefix=r"/[a-zA-Z0-9_./-]*")
        if route.keys() != fields.keys() or not all(matches(p, route[k]) for k, p in fields.items()):
            raise ValueError
    return routes


def positive(value):
    return type(value) is int and 0 < value < 2**53


def author(user):
    return (isinstance(user, dict) and matches(r"[a-zA-Z0-9_-]+(?:\[bot\])?", user.get("login"))
            and user["login"].lower() != "ghost")


def github_item(route, event, body):
    if event not in GITHUB:
        return None
    parent, child, actions = GITHUB[event]
    expected = {parent, child} if child else {parent}
    objects = body.keys() & {"issue", "pull_request", "comment", "review", "thread", "discussion"}
    if objects != expected or body.get("action") not in actions:
        return None
    sender = body.get("sender")
    root = body[parent]
    item = body[child] if child else root
    if not author(sender) or not positive(sender.get("id")):
        return None
    if not all(isinstance(obj, dict) and author(obj.get("user")) for obj in (root, item)):
        return None
    if not positive(root.get("number")) or not positive(item.get("id")):
        return None
    return dict(source="github", event=event, repo=route["repo"], action=body["action"],
                number=root["number"], object=item["id"], sender=sender["id"])


def posthog_item(route, body):
    fields = {"project", "uuid", "event"}
    if not all(isinstance(v, str) for v in body.values()) or not matches(UUID, body.get("uuid")):
        raise ValueError
    if body.get("project") != route["project"]:
        return None
    event = body.get("event")
    if "survey" in route:
        if body.keys() - fields - {"survey"}:
            raise ValueError
        if event == "survey sent":
            if body.get("survey", "").lower() != route["survey"].lower():
                return None
        elif event != "$exception" or body.get("survey"):
            return None
    else:
        if body.keys() != fields | {"host", "pathname"}:
            raise ValueError
        if event not in ("$exception", "survey sent", "feedback"):
            return None
        if not body["host"].isascii() or body["host"].lower() != route["host"].lower():
            return None
        path = body["pathname"]
        prefix = route["pathPrefix"].rstrip("/")
        if not path.startswith("/") or not (path == prefix or path.startswith(prefix + "/")):
            return None
        if re.search(r"[?#\\\x00-\x1f]|%(?:2e|2f|5c)|/\.{1,2}(?:/|$)", path, re.I):
            return None
    return dict(source="posthog", event=event, project=route["project"], uuid=body["uuid"].lower())


class Relay(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address, routes, path, heartbeat=15):
        self.routes = parse_routes(routes)
        self.heartbeat = heartbeat
        self.workers = threading.BoundedSemaphore(48)
        self.changed = threading.Condition()
        self.closed = False
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS queue (
                seq INTEGER PRIMARY KEY, slug TEXT NOT NULL, id TEXT UNIQUE NOT NULL,
                delivery TEXT, payload TEXT, task TEXT, UNIQUE(slug, delivery)
            );
            CREATE INDEX IF NOT EXISTS pending ON queue(slug, seq) WHERE task IS NULL;
        """)
        self.heads = {slug: self.head(slug) for slug in self.routes}
        super().__init__(address, Handler)

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], ConnectionError):
            print("Request failed", file=sys.stderr)

    def process_request(self, request, client_address):
        if not self.workers.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.workers.release()

    def server_close(self):
        with self.changed:
            self.closed = True
            self.changed.notify_all()
        super().server_close()
        self.db.close()

    def head(self, slug):
        return self.db.execute(
            "SELECT id, payload FROM queue WHERE slug=? AND task IS NULL ORDER BY seq LIMIT 1", (slug,)
        ).fetchone()

    def enqueue(self, slug, item, identity, delivery=None):
        key = f"{slug}:{item['source']}:{identity}"
        event_id = hashlib.sha256(key.encode()).hexdigest()
        payload = json.dumps(dict(id=event_id, **item), separators=(",", ":"))
        with self.changed:
            with self.db:
                row = self.db.execute(
                    "INSERT INTO queue(slug,id,delivery,payload) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
                    (slug, event_id, delivery, payload),
                )
            if not row.rowcount:
                return 204
            if self.heads[slug] is None:
                self.heads[slug] = event_id, payload
                self.changed.notify_all()
            return 202

    def acknowledge(self, slug, body):
        if (body.keys() != {"id", "task"} or not matches(r"[a-f0-9]{64}", body["id"])
                or not matches(r"[a-zA-Z0-9_-]{1,128}", body["task"])):
            raise ValueError
        with self.changed:
            head = self.heads[slug]
            if not head or head[0] != body["id"]:
                row = self.db.execute("SELECT task FROM queue WHERE slug=? AND id=?", (slug, body["id"])).fetchone()
                return 204 if row == (body["task"],) else 409
            with self.db:
                self.db.execute("UPDATE queue SET task=?, payload=NULL WHERE id=?", (body["task"], body["id"]))
                following = self.head(slug)
            self.heads[slug] = following
            self.changed.notify_all()
            return 204

    def frames(self, slug):
        sent = None
        while True:
            with self.changed:
                ready = self.changed.wait_for(
                    lambda: self.closed or self.heads[slug] not in (None, sent), self.heartbeat
                )
                if self.closed:
                    return
                if ready:
                    sent = self.heads[slug]
            yield b"data: " + sent[1].encode() + b"\n\n" if ready else b": heartbeat\n\n"


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self.reply(code)

    def reply(self, code):
        self.send_response_only(code)
        if code != 204:
            self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def header(self, key):
        values = self.headers.get_all(key, [])
        if len(values) > 1:
            raise ValueError
        return values[0] if values else ""

    def stream(self, slug):
        self.send_response_only(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache, no-store, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        for frame in self.server.frames(slug):
            self.wfile.write(frame)

    def dispatch(self):
        match = re.fullmatch(rf"/maintenance/v1/({SLUG})/(github|posthog|stream)", self.path)
        if not match or match[1] not in self.server.routes:
            return 404
        slug, endpoint = match.groups()
        route = self.server.routes[slug]
        if self.command == "GET" and endpoint != "stream":
            return 405
        if endpoint != "github":
            secret = route["reader" if endpoint == "stream" else "posthog"]
            if not hmac.compare_digest(self.header("Authorization").encode(), ("Bearer " + secret).encode()):
                return 401
        if "Transfer-Encoding" in self.headers or "Content-Encoding" in self.headers:
            return 400
        if self.command == "GET":
            if self.header("Content-Length") not in ("", "0"):
                return 400
            return self.stream(slug)
        if not self.header("Content-Type") or self.headers.get_content_type() != "application/json":
            return 415
        length = self.header("Content-Length")
        if not matches(r"[0-9]{1,10}", length):
            return 400
        if int(length) > LIMITS[endpoint]:
            return 413
        raw = self.rfile.read(int(length))
        if len(raw) != int(length):
            return 400
        if endpoint == "github":
            return self.github(slug, route, raw)
        body = parse_object(raw.decode())
        if endpoint == "stream":
            return self.server.acknowledge(slug, body)
        item = posthog_item(route, body)
        return self.server.enqueue(slug, item, item["uuid"]) if item else 403

    def github(self, slug, route, raw):
        signature = hmac.digest(route["github"].encode(), raw, "sha256").hex()
        if not hmac.compare_digest(self.header("X-Hub-Signature-256").encode(), b"sha256=" + signature.encode()):
            return 401
        body = parse_object(raw.decode())
        repo = body.get("repository")
        name = repo.get("full_name") if isinstance(repo, dict) else None
        if not isinstance(name, str) or not name.isascii() or name.lower() != route["repo"].lower():
            return 403
        item = github_item(route, self.header("X-GitHub-Event"), body)
        if not item:
            return 204
        delivery = self.header("X-GitHub-Delivery")
        if not matches(UUID, delivery):
            return 400
        return self.server.enqueue(slug, item, hashlib.sha256(raw).hexdigest(), delivery.lower())

    def do_POST(self):
        try:
            status = self.dispatch()
        except (ValueError, RecursionError):
            status = 400
        except sqlite3.Error:
            status = 503
        except OSError:
            return
        if status is not None:
            self.reply(status)

    do_GET = do_POST


if __name__ == "__main__":
    os.umask(0o077)
    path = Path("/data/queue.sqlite")
    path.parent.mkdir(exist_ok=True)
    try:
        server = Relay(("", 8080), os.environ.get("ROUTES_JSON", ""), path)
    except (ValueError, RecursionError):
        raise SystemExit("Invalid ROUTES_JSON") from None
    with server:
        server.serve_forever()
