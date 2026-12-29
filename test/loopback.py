#!/usr/bin/env python3
"""macOS integration check for the bundled CLI's local desktop RPCs.

Both simulated Responses servers use loopback HTTP. These temporary endpoints
are configured only for this test and never enter the plugin's HTTPS menu.
"""

import json
import queue
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


CLI = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex")
SANDBOX = Path("/usr/bin/sandbox-exec")


def check(condition, message):
    if not condition:
        raise AssertionError(message)


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"models":[]}')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = body.get("model")
        effort = (body.get("reasoning") or {}).get("effort")
        authorized = self.headers.get("Authorization") == "Bearer " + self.server.key
        # Keep only the routing facts, never the request body or header values.
        self.server.events.put((self.server.provider, self.path, authorized, model, effort))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        uid = secrets.token_hex(8)
        response = {"id": "resp_" + uid, "object": "response", "model": model}
        item = {"id": "msg_" + uid, "type": "message", "role": "assistant",
                "status": "completed", "content": [{"type": "output_text", "text": "OK"}]}
        for event in [
            {"type": "response.created", "response": dict(response, status="in_progress")},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed",
             "response": dict(response, status="completed", output=[item])},
        ]:
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())


@contextmanager
def gateway(provider, events):
    with ThreadingHTTPServer(("127.0.0.1", 0), Gateway) as server:
        server.provider = provider
        server.key = secrets.token_hex(24)
        server.events = events
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        try:
            yield server
        finally:
            server.shutdown()


class Rpc:
    def __init__(self, process):
        self.process = process
        self.serial = 0
        self.messages = queue.Queue()
        self.completed = {}
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.process.stdout:
            self.messages.put(line)
        self.messages.put(None)

    def receive(self, deadline):
        try:
            line = self.messages.get(timeout=max(0, deadline - time.monotonic()))
        except queue.Empty:
            raise TimeoutError("Timed out waiting for the local CLI") from None
        check(line, "App server exited unexpectedly")
        event = json.loads(line)
        if event.get("method") == "turn/completed":
            result = event["params"]
            self.completed[result["turn"]["id"]] = result
        return event

    def call(self, method, params):
        self.serial += 1
        request = {"method": method, "params": params}
        if method != "initialized":
            request["id"] = self.serial
        self.process.stdin.write((json.dumps(request) + "\n").encode())
        self.process.stdin.flush()
        deadline = time.monotonic() + 15
        while "id" in request:
            message = self.receive(deadline)
            if message.get("id") == self.serial and "method" not in message:
                check("result" in message, f"{method} failed ({message.get('error', {}).get('code')})")
                return message["result"]

    def turn(self, thread_id):
        # Deliberately omit model, provider and effort to verify the CLI's binding.
        result = self.call("turn/start", {"threadId": thread_id,
                           "input": [{"type": "text", "text": "Synthetic loopback test"}]})
        turn_id = result["turn"]["id"]
        deadline = time.monotonic() + 15
        while turn_id not in self.completed:
            self.receive(deadline)
        event = self.completed.pop(turn_id)
        check(event["threadId"] == thread_id and event["turn"]["status"] == "completed",
              "Unexpected thread or incomplete turn")


@contextmanager
def app_server(args, project, env):
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, cwd=project, env=env) as process:
        try:
            rpc = Rpc(process)
            rpc.call("initialize", {"clientInfo": {"name": "loopback-test", "version": "1"},
                                    "capabilities": {"experimentalApi": True}})
            rpc.call("initialized", {})
            yield rpc
        finally:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()


def verify(args, project, env, events):
    provider, model, effort = "beta", "fixture-selected", "high"

    def check_binding(data):
        check(data["thread"]["id"] == thread_id, "Unexpected thread ID")
        check(data["thread"]["modelProvider"] == data["modelProvider"] == provider, "Wrong provider")
        check(data["model"] == model and data["reasoningEffort"] == effort, "Wrong model or effort")

    def check_turn(rpc, expected_model, expected_effort):
        rpc.turn(thread_id)
        expected = (provider, "/v1/responses", True, expected_model, expected_effort)
        check(events.get_nowait() == expected, "Wrong endpoint, authorization, model or effort")
        check(events.empty(), "More than one POST for a single turn")
        print(f"PASS one authenticated Responses POST to {provider}, {expected_model}, {expected_effort}")

    with app_server(args, project, env) as rpc:
        check(rpc.call("modelProvider/list", {})["defaultProviderId"] == "alpha", "Unexpected default")
        result = rpc.call("thread/start", {
            "modelProvider": provider, "model": model, "ephemeral": False,
            "config": {"model_provider": provider, "model": model, "review_model": model,
                       "model_reasoning_effort": effort},
            "allowProviderModelFallback": False, "cwd": str(project),
        })
        thread_id = result["thread"]["id"]
        check(result["thread"].get("cwd") == str(project), "Wrong working directory")
        check_binding(result)
        rpc.call("thread/name/set", {"threadId": thread_id, "name": "Loopback test"})
        # Persist settings after naming. A name alone can lose the model and
        # effort when a still-empty thread is loaded in a new app-server.
        rpc.call("thread/settings/update", {"threadId": thread_id, "model": model, "effort": effort})
        thread = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check(thread["id"] == thread_id and thread["modelProvider"] == provider, "Wrong saved thread")
        check(thread["model"] == model and thread["reasoningEffort"] == effort, "Wrong saved model or effort")
        check(thread.get("name") == "Loopback test", "Missing thread name")
        check_binding(rpc.call("thread/resume", {"threadId": thread_id, "excludeTurns": True}))
        check(events.empty(), "Unexpected inference before the first turn")
        print("PASS thread/start, name, settings, read and resume retained the selected route")

    # Empty threads may not be listed. Recover by ID and send the first
    # synthetic input only after restarting with the same isolated home.
    with app_server(args, project, env) as rpc:
        saved = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check(saved["id"] == thread_id and saved["modelProvider"] == provider and
              saved["model"] == model and saved["reasoningEffort"] == effort,
              "Empty thread lost its settings across restart")
        check_binding(rpc.call("thread/resume", {"threadId": thread_id, "excludeTurns": True}))
        check(events.empty(), "Unexpected inference while resuming an empty thread")
        print("PASS app-server restart before the first turn retained the selected route")
        check_turn(rpc, model, effort)

    with app_server(args, project, env) as rpc:
        listing = rpc.call("thread/list", {"modelProviders": []})["data"]
        check(any(t["id"] == thread_id for t in listing), "Missing thread after restart")
        check_binding(rpc.call("thread/resume", {"threadId": thread_id, "excludeTurns": True}))
        print("PASS app-server restart after a completed turn retained the selected route")
        rpc.call("thread/settings/update", {"threadId": thread_id, "model": "fixture-updated", "effort": "low"})
        updated = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check(updated["id"] == thread_id and updated["modelProvider"] == provider and
              updated["model"] == "fixture-updated" and updated["reasoningEffort"] == "low",
              "Thread did not reflect the updated selection")
        check_turn(rpc, "fixture-updated", "low")
        check(rpc.call("modelProvider/list", {})["defaultProviderId"] == "alpha", "Changed the default")
        fork = rpc.call("thread/fork", {
            "threadId": thread_id, "modelProvider": "alpha", "model": "fixture-fork",
            "excludeTurns": True, "ephemeral": False, "deferGoalContinuation": True,
            "config": {"model_provider": "alpha", "model": "fixture-fork",
                       "review_model": "fixture-fork", "model_reasoning_effort": "medium"},
        })
        child = fork["thread"]["id"]
        check(child != thread_id and fork["thread"]["forkedFromId"] == thread_id, "Invalid ancestry")
        check(fork["modelProvider"] == "alpha" and fork["model"] == "fixture-fork", "Fork route mismatch")
        def verify_branch():
            branch = rpc.call("thread/read", {"threadId": child, "includeTurns": True})["thread"]
            check(branch["modelProvider"] == "alpha" and branch["model"] == "fixture-fork" and
                  branch["reasoningEffort"] == "medium", "Wrong fork settings")
            check(len(branch["turns"]) == 2, "History not copied")
            parent = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
            check(parent["modelProvider"] == "beta" and parent["model"] == "fixture-updated", "Parent changed")
            check(events.empty(), "Unexpected inference on fork")
        verify_branch()
    with app_server(args, project, env) as rpc:
        rpc.call("thread/resume", {"threadId": child, "excludeTurns": True})
        verify_branch()
        rpc.turn(child)
        check(events.get_nowait() == ("alpha", "/v1/responses", True, "fixture-fork", "medium"),
              "Fork used a different endpoint, key, model or effort")
        print("PASS history copied with no inference; only the next explicit turn went to alpha after restart")
    check(events.empty(), "Unexpected extra inference requests")


def run(tmp, servers, events):
    home, scratch, project = tmp / "home", tmp / "tmp", tmp / "project"
    for folder in (home, scratch, project):
        folder.mkdir(mode=0o700)
    config = """
model_provider = "alpha"
model = "fixture-default"
model_reasoning_effort = "medium"
web_search = "disabled"
project_doc_max_bytes = 0
[features]
memories = false
plugins = false
"""
    profile = ('(version 1)(allow default)(deny network*)'
               '(deny file-read* file-write* (subpath "/Users"))')
    for server in servers:
        provider = server.provider
        port = server.server_port
        key = home / (provider + ".key")
        key.touch(mode=0o600, exist_ok=False)
        key.write_text(server.key + "\n", encoding="ascii")
        profile += f'(allow network-outbound (remote tcp "localhost:{port}"))'
        config += f"""
[model_providers.{provider}]
name = "{provider}"
base_url = "http://127.0.0.1:{port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[model_providers.{provider}.auth]
command = "/bin/cat"
args = ["{key}"]
"""
    (home / "config.toml").write_text(config, encoding="utf-8")
    proxy = "http://127.0.0.1:1"
    env = {"HOME": str(home), "CODEX_HOME": str(home), "TMPDIR": str(scratch),
           "PATH": "/usr/bin:/bin", "NO_PROXY": "127.0.0.1,localhost",
           "HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "ALL_PROXY": proxy}
    args = [str(SANDBOX), "-p", profile, str(CLI), "app-server", "--stdio", "--strict-config"]
    verify(args, project, env, events)


if __name__ == "__main__":
    if sys.platform != "darwin" or not SANDBOX.is_file() or not CLI.is_file():
        sys.exit("Requires macOS sandbox-exec and the ChatGPT bundled Codex CLI.")
    with tempfile.TemporaryDirectory(prefix="providers-", dir="/private/tmp") as root, ExitStack() as stack:
        events = queue.Queue()
        servers = [stack.enter_context(gateway(name, events)) for name in ("alpha", "beta")]
        run(Path(root), servers, events)
