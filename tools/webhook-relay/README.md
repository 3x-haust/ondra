# Webhook relay

Run one Python 3.10+ process with a private, persistent `/data` directory for `queue.sqlite`. Only the HTTPS reverse proxy should reach port 8080. Limit request rates, header size, connections and timeouts there. Forward uncompressed JSON with `Content-Length`, preserve signed bytes, disable SSE buffering and allow idle intervals longer than 15 seconds. Keep request bodies and credentials out of proxy logs.

Inject `ROUTES_JSON` through a secret manager, replacing every example value. Use independent random secrets for each role and route. Keep slugs stable and never reassign a queue to another project.

```json
{
  "lib": {
    "repo": "example/lib", "project": "1", "survey": "00000000-0000-4000-8000-000000000001",
    "github": "replace-hook", "posthog": "replace-destination", "reader": "replace-reader"
  }
}
```

```sh
python3 relay.py
```

Under `/maintenance/v1/{slug}`:

- `POST /github` (4 MiB): configure the repository webhook with `application/json` and the `github` secret. Subscribe to issues, pull requests, issue comments, pull request reviews and pull request review comments. Signed pings and ignored actions return 204. Both delivery IDs and signed body hashes prevent replay. `object` is the issue, PR, review or comment ID, `number` is the parent issue or PR number, and `sender` is the actor ID.
- `POST /posthog` (8 KiB): send `Authorization: Bearer <posthog>` and JSON strings `project`, `uuid`, `event`. For `survey sent`, include `survey` matching the configured UUID. For `$exception`, omit `survey` or send an empty string. Alternatively, replace `survey` in the route with `"host":"example.org","pathPrefix":"/app"` and send `host` and `pathname` instead of `survey` for every event. This mode also accepts `feedback`. The path must be the prefix itself or a descendant. Event UUIDs deduplicate within a route.
- `GET /stream` and `POST /stream` (1 KiB): use `Authorization: Bearer <reader>`. Connect one consumer per route. SSE sends a heartbeat comment every 15 seconds while idle and one `data: ` JSON line for the oldest pending item. Deduplicate by `id` across reconnects. Once a task starts, POST `{"id":"<event id>","task":"<task id>"}` as JSON. Task IDs use 1–128 ASCII letters, digits, `_` or `-`. A successful acknowledgement (204) releases the next item on the open stream. Retrying the same acknowledgement is safe; conflicts return 409.

Test locally with `python3 -B -m unittest -v` in this directory.
