#!/usr/bin/env python3
"""Run Facebook Reels blocker checks in a throwaway headless Firefox.

Stages the packaged Custom New Tab extension plus harness.js, routes Firefox
through an offline local HTTP proxy that serves mock http://www.facebook.com/*
pages (no traffic leaves the machine), and verifies:
  - webRequest redirects /reel/*, /share/r/*, and sk=reels_tab before fetch
  - webRequest cancels Reels iframes and embedded video plugin iframes
  - non-Reels routes (/watch, /stories) are untouched
  - CSS + JS hide Reels shelves, posts, nav items, and tabs without hiding
    normal posts, Stories, comments' parent posts, or Messenger chats
  - capture-phase click guard stops freshly added Reel links
  - MutationObserver hides newly added Reels units and self-heals recycled nodes
  - page-world history.pushState('/reel/...') redirects back to home

    python3 tests/fb-reels/run.py
"""

import http.server
import json
import os
import shlex
import signal
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import package  # noqa: E402

HOME_HTML = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Mock Facebook</title></head>
<body>
  <div role="navigation">
    <ul>
      <li id="nav-friends"><a href="/friends">Friends</a></li>
      <li id="nav-reels-link"><a href="/reels/">Reels</a></li>
      <li id="nav-reels-btn"><div role="button">Reels</div></li>
    </ul>
  </div>

  <div role="main">
    <div role="tablist" aria-label="Stories and Reels">
      <div role="tab" id="tab-stories">Stories</div>
      <div role="tab" id="tab-reels">Reels</div>
    </div>

    <button id="trigger-spa-reel" type="button">SPA Reel</button>

    <div role="feed">
      <div id="unit-normal" aria-posinset="1">
        <div role="article">
          <h3>Alice</h3>
          <p>Bought a new fishing reel today!</p>
          <a href="/alice/posts/123">Permalink</a>
        </div>
      </div>

      <div id="unit-reel-shelf" aria-posinset="2">
        <h3>Reels and short videos</h3>
        <div aria-label="Reels">
          <a href="/reel/111111">Watch Reel</a>
          <video id="reel-shelf-video" width="160" height="90"></video>
        </div>
      </div>

      <div id="unit-reel-post" aria-posinset="3">
        <div role="article">
          <a href="/reel/222222?s=ifu_see_more">Short clip</a>
          <video id="reel-post-video" width="160" height="90"></video>
        </div>
      </div>

      <div id="unit-heading-only-shelf" aria-posinset="4">
        <h3>Reels</h3>
        <div role="button">JS-only reel card</div>
      </div>

      <div id="unit-normal-with-comment" aria-posinset="5">
        <div role="article">
          <h3>Bob</h3>
          <p>Great hike photos</p>
          <div role="article" aria-label="Comment by Charlie">
            <a id="comment-reel-link" href="/reel/333333">Check this reel</a>
          </div>
        </div>
      </div>
    </div>

    <div id="messenger-box" aria-label="Chat with Dana">
      <p>Hey there</p>
      <a id="chat-reel-link" href="/reel/444444">Look at this</a>
    </div>

    <iframe id="reel-iframe" src="http://www.facebook.com/reel/555555"></iframe>
    <iframe id="plugin-reel-iframe" src="http://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Freel%2F666666"></iframe>
  </div>

  <script>
    document.getElementById('trigger-spa-reel').addEventListener('click', function () {
      history.pushState({}, '', '/reel/999999');
    });
  </script>
</body>
</html>
"""


class MockServerState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.requested_fb_paths: list[str] = []
        self.result = None
        self.received = threading.Event()


STATE = MockServerState()


class MockProxyAndResultHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path == "/result":
            length = int(self.headers.get("Content-Length", 0))
            STATE.result = json.loads(self.rfile.read(length))
            self.send_response(204)
            self.end_headers()
            STATE.received.set()
            return
        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        parsed = urlsplit(self.path)
        host = (parsed.hostname or self.headers.get("Host", "")).split(":")[0].lower()
        if host != "www.facebook.com":
            self.send_response(502)
            self.end_headers()
            return

        req_path = parsed.path + (f"?{parsed.query}" if parsed.query else "")
        with STATE.lock:
            STATE.requested_fb_paths.append(req_path)

        if parsed.path == "/":
            body = HOME_HTML.encode("utf-8")
        elif parsed.path.startswith("/watch"):
            body = b"<!doctype html><html><body><h1>Watch Video</h1></body></html>"
        elif parsed.path.startswith("/stories"):
            body = b"<!doctype html><html><body><h1>Friend Story</h1></body></html>"
        else:
            body = f"<!doctype html><html><body><h1>Page {req_path}</h1></body></html>".encode("utf-8")

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_CONNECT(self):
        self.send_response(502)
        self.end_headers()

    def log_message(self, *args):
        pass


def build_test_extension(dest: Path, server_port: int) -> None:
    package.stage_files(ROOT, dest)
    harness = (HERE / "harness.js").read_text().replace("__RESULT_PORT__", str(server_port))
    (dest / "harness.js").write_text(harness)
    manifest = json.loads((dest / "manifest.json").read_text())
    manifest["background"]["scripts"].append("harness.js")
    manifest["permissions"].append("http://127.0.0.1/*")
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2))


def isolation_prefs(proxy_port: int) -> list[str]:
    prefs = {
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": proxy_port,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": proxy_port,
        "network.proxy.no_proxies_on": "127.0.0.1",
        "network.trr.mode": 5,
        "network.dns.disablePrefetch": "true",
        "network.prefetch-next": "false",
        "network.http.speculative-parallel-limit": 0,
        "network.captive-portal-service.enabled": "false",
        "network.connectivity-service.enabled": "false",
        "network.stricttransportsecurity.preloadlist": "false",
        "dom.security.https_only_mode": "false",
        "dom.security.https_first": "false",
        "dom.push.enabled": "false",
        "browser.safebrowsing.malware.enabled": "false",
        "browser.safebrowsing.phishing.enabled": "false",
        "datareporting.policy.dataSubmissionEnabled": "false",
        "toolkit.telemetry.enabled": "false",
        "app.normandy.enabled": "false",
        "services.settings.server": f"http://127.0.0.1:{proxy_port}/",
        "extensions.background.idle.timeout": 600000,
    }
    return [f"--pref={name}={value}" for name, value in prefs.items()]


def run_firefox(log_path: Path) -> dict | None:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockProxyAndResultHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    web_ext = shlex.split(os.environ.get("WEB_EXT", "npx --yes web-ext"))
    with tempfile.TemporaryDirectory(prefix="meh-tabs-fb-reels-test-") as tmp:
        ext = Path(tmp) / "extension"
        build_test_extension(ext, port)
        cmd = [
            *web_ext, "run", "--source-dir", str(ext),
            "--firefox", os.environ.get("FIREFOX", "firefox"),
            "--no-reload", "--no-input", *isolation_prefs(port),
        ]
        env = {**os.environ, "MOZ_HEADLESS": "1", "NO_UPDATE_NOTIFIER": "1"}
        with log_path.open("w") as log:
            proc = subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT,
                                    start_new_session=True)
            try:
                STATE.received.wait(timeout=120)
            finally:
                os.killpg(proc.pid, signal.SIGINT)
                try:
                    proc.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
    server.shutdown()
    return STATE.result


def check(r: dict) -> int:
    failures: list[str] = []

    def expect(label: str, ok: bool, detail: object = "") -> None:
        print(f"{'PASS' if ok else 'FAIL'}  {label}")
        if not ok:
            if detail != "":
                print(f"      got: {detail}")
            failures.append(label)

    if r.get("error"):
        print(f"FAIL  harness error: {r['error']}\n{r.get('stack', '')}")
        return 1

    expect("/reel/123456 redirected to home", r["reelRedirectUrl"] == "http://www.facebook.com/", r["reelRedirectUrl"])
    expect("/share/r/abcXYZ redirected to home", r["shareRedirectUrl"] == "http://www.facebook.com/", r["shareRedirectUrl"])
    expect("sk=reels_tab redirected to home", r["skRedirectUrl"] == "http://www.facebook.com/", r["skRedirectUrl"])
    expect("/watch/?v=999 stays on Watch", r["watchUrl"] == "http://www.facebook.com/watch/?v=999", r["watchUrl"])
    expect("/stories/42 stays on Stories", r["storiesUrl"] == "http://www.facebook.com/stories/42", r["storiesUrl"])

    with STATE.lock:
        seen = list(STATE.requested_fb_paths)
    for blocked_path in (
        "/reel/123456",
        "/share/r/abcXYZ",
        "/profile.php?id=100&sk=reels_tab",
        "/reel/555555",
        "/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Freel%2F666666",
    ):
        expect(f"Server never fetched {blocked_path}", blocked_path not in seen, seen)

    dom = r["dom"]
    init = dom["initial"]
    expect("Normal feed post remains visible",
           init["normalPost"]["hiddenAttr"] is None and init["normalPost"]["height"] > 0, init["normalPost"])
    expect("Inline Reels shelf is collapsed",
           init["reelShelf"]["hiddenAttr"] == "feed" and init["reelShelf"]["height"] == 0, init["reelShelf"])
    expect("Single Reel feed post is collapsed",
           init["reelPost"]["hiddenAttr"] == "feed" and init["reelPost"]["height"] == 0, init["reelPost"])
    expect("Heading-only Reels shelf is collapsed",
           init["headingOnlyShelf"]["hiddenAttr"] == "feed" and init["headingOnlyShelf"]["height"] == 0, init["headingOnlyShelf"])
    expect("Normal post with Reel comment stays visible",
           init["normalWithComment"]["hiddenAttr"] is None and init["normalWithComment"]["height"] > 0, init["normalWithComment"])
    expect("Reel link inside comment is hidden",
           init["commentReelLink"]["hiddenAttr"] == "hide" and init["commentReelLink"]["display"] == "none", init["commentReelLink"])
    expect("Friends nav item stays visible",
           init["navFriends"]["hiddenAttr"] is None and init["navFriends"]["display"] != "none", init["navFriends"])
    expect("Reels nav link item is hidden",
           init["navReelsLink"]["hiddenAttr"] == "hide" and init["navReelsLink"]["display"] == "none", init["navReelsLink"])
    expect("JS-only Reels nav button item is hidden",
           init["navReelsBtn"]["hiddenAttr"] == "hide" and init["navReelsBtn"]["display"] == "none", init["navReelsBtn"])
    expect("Stories tab stays visible",
           init["tabStories"]["hiddenAttr"] is None and init["tabStories"]["display"] != "none", init["tabStories"])
    expect("Reels tab is hidden",
           init["tabReels"]["hiddenAttr"] == "hide" and init["tabReels"]["display"] == "none", init["tabReels"])
    expect("Messenger chat box stays visible",
           init["messengerBox"]["hiddenAttr"] is None and init["messengerBox"]["height"] > 0, init["messengerBox"])
    expect("Reel link inside Messenger chat is hidden",
           init["chatReelLink"]["hiddenAttr"] == "hide" and init["chatReelLink"]["display"] == "none", init["chatReelLink"])
    expect("Videos inside hidden Reels containers are muted",
           init["shelfVideoMuted"] is True and init["postVideoMuted"] is True,
           (init["shelfVideoMuted"], init["postVideoMuted"]))
    expect("Capture-phase click listener prevents fresh Reel link click",
           dom["freshClickPrevented"] is True, dom["freshClickPrevented"])
    expect("MutationObserver collapses dynamically appended Reels unit",
           dom["dynamicAfter"]["hiddenAttr"] == "feed" and dom["dynamicAfter"]["height"] == 0, dom["dynamicAfter"])
    expect("Self-healing clears hidden attr on recycled container",
           dom["dynamicSelfHealed"]["hiddenAttr"] is None and dom["dynamicSelfHealed"]["height"] > 0, dom["dynamicSelfHealed"])
    expect("SPA history.pushState('/reel/999999') redirects back to home",
           r["afterSpaUrl"] == "http://www.facebook.com/", r["afterSpaUrl"])

    print()
    if failures:
        print(f"{len(failures)} check(s) failed.")
        return 1
    print("All Facebook Reels blocker checks passed.")
    return 0


def main() -> int:
    log_path = Path(tempfile.gettempdir()) / "meh-tabs-fb-reels-test-web-ext.log"
    result = run_firefox(log_path)
    if result is None:
        print(f"FAIL  no result from harness within 120 s; log: {log_path}")
        print(log_path.read_text()[-4000:])
        return 1
    return check(result)


if __name__ == "__main__":
    sys.exit(main())
