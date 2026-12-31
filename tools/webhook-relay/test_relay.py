import hmac
import io
import json
import tempfile
import threading
import unittest
from contextlib import closing, redirect_stderr
from http.client import HTTPConnection
from pathlib import Path
from uuid import UUID

from relay import Relay


def uid(n):
    return str(UUID(int=n))


SURVEY = dict(repo="example/lib", github="hook", posthog="write", reader="read",
              project="1", survey=uid(12))
SITE = dict(repo="example/web", github="other", posthog="site", reader="client",
            project="2", host="example.org", pathPrefix="/app")
ROUTES = json.dumps({"lib": SURVEY, "web": SITE})
ERROR = dict(project="1", uuid=uid(1), event="$exception")
USER = dict(login="example", id=3)
ISSUE = dict(id=32, number=4, user=USER, title="private-title")
COMMENT = dict(id=98, user=USER, body="private-text")


def github_body(**fields):
    body = dict(repository={"full_name": "example/lib"}, sender=USER,
                action="created", issue=ISSUE, comment=COMMENT)
    return json.dumps({**body, **fields}, indent=1).encode()


class RelayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "queue.sqlite"
        self.start()

    def start(self):
        self.server = Relay(("127.0.0.1", 0), ROUTES, self.path, heartbeat=0.1)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def post(self, endpoint, body, token=None, slug="lib", **headers):
        if token:
            headers["Authorization"] = "Bearer " + token
        headers.setdefault("Content-Type", "application/json")
        with closing(HTTPConnection(*self.server.server_address, timeout=2)) as conn:
            conn.request("POST", f"/maintenance/v1/{slug}/{endpoint}", body, headers)
            response = conn.getresponse()
            self.assertEqual(response.read(), b"")
            return response.status

    def github(self, event="issue_comment", delivery=1, body=None, **fields):
        data = github_body(**fields) if body is None else body
        return self.post("github", data, **{
            "X-GitHub-Delivery": uid(delivery), "X-GitHub-Event": event,
            "X-Hub-Signature-256": "sha256=" + hmac.digest(b"hook", data, "sha256").hex(),
        })

    def stream(self, slug="lib", token="read", status=200):
        conn = HTTPConnection(*self.server.server_address, timeout=2)
        self.addCleanup(conn.close)
        conn.request("GET", f"/maintenance/v1/{slug}/stream",
                     headers={"Authorization": "Bearer " + token})
        response = conn.getresponse()
        self.addCleanup(response.close)
        self.assertEqual(response.status, status)
        if status == 200:
            self.assertEqual(response.getheader("Content-Type"), "text/event-stream")
        return response

    def frame(self, response):
        line = response.readline()
        self.assertEqual(response.readline(), b"\n")
        return line

    def event(self, response):
        for _ in range(10):
            line = self.frame(response)
            if not line.startswith(b":"):
                break
        self.assertTrue(line.startswith(b"data: "), line)
        data = json.loads(line[6:])
        self.assertRegex(data["id"], r"^[a-f0-9]{64}$")
        return data

    def ack(self, event, task="task-1", **kwargs):
        return self.post("stream", json.dumps(dict(id=event["id"], task=task)),
                         kwargs.pop("token", "read"), **kwargs)

    def test_stream_pushes_one_head_at_a_time_and_only_ack_advances(self):
        response = self.stream()
        self.assertTrue(self.frame(response).startswith(b":"))
        self.assertEqual(self.github(), 202)
        first = self.event(response)
        self.assertEqual(first, dict(id=first["id"], source="github", event="issue_comment",
                                     repo="example/lib", action="created", number=4, object=98, sender=3))
        self.assertEqual(self.post("posthog", json.dumps(ERROR), "write"), 202)
        self.assertEqual(self.ack(first, token="write"), 401)
        self.assertEqual(self.ack(first, slug="web", token="client"), 409)
        self.assertEqual(self.ack({"id": "0" * 64}), 409)
        for task in ("", "not a task", "a\n", None, True):
            self.assertEqual(self.ack(first, task), 400)
        self.assertTrue(self.frame(response).startswith(b":"))
        self.assertEqual(self.event(self.stream()), first)
        self.assertEqual(self.ack(first), 204)
        second = self.event(response)
        self.assertEqual(second, dict(id=second["id"], source="posthog", **ERROR))
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(self.ack(first), 204)
        self.assertEqual(self.ack(first, "different"), 409)
        self.assertEqual(self.event(self.stream()), second)

    def test_unconfirmed_head_and_deduplication_survive_restart(self):
        self.assertEqual(self.github(), 202)
        first = self.event(self.stream())
        self.server.shutdown()
        self.server.server_close()
        self.start()
        self.assertEqual(self.event(self.stream()), first)
        self.assertEqual(self.ack(first), 204)
        self.assertEqual(self.github(delivery=2), 204)
        self.assertEqual(self.github(action="edited"), 204)
        self.assertEqual(self.github(delivery=3, action="edited"), 202)
        edit = self.event(self.stream())
        self.assertEqual(edit["object"], first["object"])
        self.assertNotEqual(edit["id"], first["id"])

    def test_github_requires_signed_bytes_and_repository_even_for_ping(self):
        data = github_body()
        headers = {"X-Hub-Signature-256": "sha256=" + hmac.digest(b"hook", data, "sha256").hex(),
                   "X-GitHub-Event": "issue_comment", "X-GitHub-Delivery": uid(1)}
        self.assertEqual(self.post("github", data + b" ", **headers), 401)
        self.assertEqual(self.post("github", data), 401)
        self.assertEqual(self.github("ping", repository={"full_name": "other/lib"}), 403)
        self.assertEqual(self.github(repository={"full_name": None}), 403)
        self.assertEqual(self.github("ping", body=b'{"repository":{"full_name":"example/lib"}}'), 204)
        self.assertEqual(self.github(), 202)

    def test_github_ignores_unknown_authors_missing_parents_and_mismatched_shapes(self):
        for who in (None, {}, dict(login="Ghost", id=9)):
            for change in (dict(sender=who), dict(issue=dict(ISSUE, user=who)),
                           dict(comment=dict(COMMENT, user=who))):
                self.assertEqual(self.github(**change), 204, change)
        for change in (dict(issue=None), dict(comment=None), dict(sender={"login": "example"}),
                       dict(action="deleted"), dict(issue=dict(ISSUE, number=True)),
                       dict(comment=dict(COMMENT, id=-1)), dict(action="arbitrary"),
                       dict(pull_request=ISSUE), dict(event="pull_request_review_comment"),
                       dict(event="issues", action="edited"), dict(event="push")):
            self.assertEqual(self.github(**change), 204, change)
        self.assertEqual(self.github(), 202)

    def test_routes_github_types_and_pr_updates_with_distinct_ids(self):
        response = self.stream()
        for n, (event, action, obj, extra) in enumerate([
            ("issues", "opened", 32, {"issue": ISSUE}),
            ("pull_request_review", "submitted", 98, {"pull_request": ISSUE, "review": COMMENT}),
            ("pull_request_review_comment", "created", 98, {"pull_request": ISSUE, "comment": COMMENT}),
            *(("pull_request", action, 32, {"pull_request": ISSUE}) for action in
              ("ready_for_review", "review_requested", "synchronize", "reopened", "edited", "opened")),
        ], 1):
            payload = dict(repository={"full_name": "Example/Lib"}, sender=USER, action=action, **extra)
            self.assertEqual(self.github(event, n, json.dumps(payload).encode()), 202)
            item = self.event(response)
            self.assertEqual((item["event"], item["action"], item["object"]), (event, action, obj))
            self.assertEqual(self.ack(item), 204)

    def test_posthog_survey_requires_project_uuid_and_scoped_event(self):
        for change in (dict(project="2"), dict(project=1), dict(uuid="x"), dict(event="custom"),
                       dict(event="feedback"), dict(event="survey sent"), dict(event="survey sent", survey=uid(99)),
                       dict(host="elsewhere"), dict(message="private-text")):
            self.assertIn(self.post("posthog", json.dumps({**ERROR, **change}), "write"), (400, 403))
        survey = dict(ERROR, event="survey sent", survey=SURVEY["survey"])
        self.assertEqual(self.post("posthog", json.dumps(survey), "write"), 202)
        self.assertEqual(self.post("posthog", json.dumps(ERROR), "write"), 204)
        item = self.event(self.stream())
        self.assertEqual(item, dict(id=item["id"], source="posthog", project="1", uuid=uid(1), event="survey sent"))
        self.assertEqual(self.post("posthog", json.dumps(dict(ERROR, uuid=uid(2), survey="")), "write"), 202)

    def test_posthog_site_matches_path_segments_not_sibling_prefixes(self):
        def send(**fields):
            body = dict(project="2", uuid=uid(1), event="feedback", host="example.org", pathname="/app")
            return self.post("posthog", json.dumps({**body, **fields}), "site", "web")

        for change in (dict(host="bad.example.org"), dict(pathname="/apple"), dict(pathname="/app/../admin"),
                       dict(pathname=""), dict(survey=uid(12))):
            self.assertIn(send(**change), (400, 403))
        self.stream("web", status=401)
        response = self.stream("web", "client")
        for n, name in enumerate(("feedback", "survey sent", "$exception"), 1):
            self.assertEqual(send(event=name, uuid=uid(n), pathname="/app" if n == 1 else "/app/page"), 202)
            item = self.event(response)
            self.assertEqual(item, dict(id=item["id"], source="posthog", project="2", uuid=uid(n), event=name))
            self.assertEqual(self.ack(item, token="client", slug="web"), 204)
        self.assertTrue(self.frame(self.stream()).startswith(b":"))

    def test_limits_requests_and_does_not_echo_log_or_store_text(self):
        with redirect_stderr(io.StringIO()) as log:
            self.assertEqual(self.post("posthog", b"{}", "read"), 401)
            self.assertEqual(self.post("posthog", b"{}", "write", **{"Content-Type": "text/plain"}), 415)
            self.assertEqual(self.post("posthog", b"{}", "write", **{"Content-Length": "100000000"}), 413)
            self.assertEqual(self.post("posthog", b"{}", "write", **{"Transfer-Encoding": "chunked"}), 400)
            for body in (b"[]", b"\xff", b"{", b'{"project":"1","project":"1"}', b"[" * 2000):
                self.assertEqual(self.post("posthog", body, "write"), 400)
            self.assertEqual(self.post("private-text", b"{}"), 404)
            self.assertEqual(self.github(), 202)
            self.assertEqual(self.event(self.stream())["object"], 98)
        self.assertEqual(log.getvalue(), "")
        for text in (b"private-title", b"private-text"):
            self.assertNotIn(text, self.path.read_bytes())

    def test_rejects_invalid_configuration(self):
        for change in (dict(reader=""), dict(project=1), dict(repo="a/b\n"), dict(survey=""), dict(host="bad")):
            with self.assertRaises(ValueError):
                Relay(("127.0.0.1", 0), json.dumps({"lib": {**SURVEY, **change}}), self.path)
