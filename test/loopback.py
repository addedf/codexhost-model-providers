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
SOURCE_TEXT = "Synthetic source message"
HANDOFF = "Reviewed synthetic summary"
FOLLOWUP = "Synthetic follow-up message"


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
        self.wfile.write(getattr(self.server, "catalog", b'{"models":[]}'))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = body.get("model")
        self.server.tool_search = any(t.get("type") == "tool_search" and t.get("execution") == "client"
                                      for t in body.get("tools", []))
        effort = (body.get("reasoning") or {}).get("effort")
        authorized = self.headers.get("Authorization") == "Bearer " + self.server.key
        # Keep only routing facts and fixture marker counts, never bodies or keys.
        history = json.dumps(body.get("input", []))
        markers = tuple(history.count(text) for text in (SOURCE_TEXT, HANDOFF, FOLLOWUP))
        self.server.events.put((self.server.provider, self.path, authorized, model, effort, markers,
                                bool(body.get("previous_response_id") or body.get("conversation"))))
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
             "response": dict(response, status="completed", output=[item],
                              usage=dict(input_tokens=100, output_tokens=10, total_tokens=110))},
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
        self.fallbacks = 0
        self.windows = {}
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
        if event.get("method") == "thread/tokenUsage/updated":
            self.windows[event["params"]["turnId"]] = event["params"]["tokenUsage"]["modelContextWindow"]
        if event.get("method") == "warning" and "fallback metadata" in event["params"].get("message", ""):
            self.fallbacks += 1
        if event.get("method") == "turn/completed":
            result = event["params"]
            self.completed[result["turn"]["id"]] = result
        return event

    def call(self, method, params, *, expected_error=None):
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
                if expected_error is not None:
                    check(message.get("error", {}).get("code") == expected_error,
                          f"{method} should fail with {expected_error}")
                    return
                check("result" in message, f"{method} failed ({message.get('error', {}).get('code')})")
                return message["result"]

    def turn(self, thread_id, text=SOURCE_TEXT):
        # Deliberately omit model, provider and effort to verify the CLI's binding.
        result = self.call("turn/start", {"threadId": thread_id,
                           "input": [{"type": "text", "text": text}]})
        turn_id = result["turn"]["id"]
        deadline = time.monotonic() + 15
        while turn_id not in self.completed:
            self.receive(deadline)
        event = self.completed.pop(turn_id)
        check(event["threadId"] == thread_id and event["turn"]["status"] == "completed",
              "Unexpected thread or incomplete turn")
        return self.windows.get(turn_id)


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


def verify(args, project, env, events, *, workspace_root=None):
    provider, model, effort = "beta", "fixture-selected", "high"
    # A projectless thread must recover its own cwd, not the server's cwd.
    server_cwd = workspace_root or project

    def check_workspace(thread):
        check(thread.get("cwd") == str(project), "Wrong working directory")
        if workspace_root is not None:
            check(thread.get("projectId") is None, "Projectless thread acquired a project")

    def check_binding(data):
        check_workspace(data["thread"])
        if workspace_root is not None:
            check(data["runtimeWorkspaceRoots"] == [str(workspace_root)], "Wrong projectless workspace root")
        check(data["thread"]["id"] == thread_id, "Unexpected thread ID")
        check(data["thread"]["modelProvider"] == data["modelProvider"] == provider, "Wrong provider")
        check(data["model"] == model and data["reasoningEffort"] == effort, "Wrong model or effort")

    def check_turn(rpc, expected_model, expected_effort):
        rpc.turn(thread_id)
        expected = (provider, "/v1/responses", True, expected_model, expected_effort)
        event = events.get_nowait()
        check(event[:5] == expected and event[5][0] >= 1, "Wrong endpoint, authorization, model or effort")
        check(events.empty(), "More than one POST for a single turn")
        print(f"PASS one authenticated Responses POST to {provider}, {expected_model}, {expected_effort}")

    with app_server(args, server_cwd, env) as rpc:
        check(rpc.call("modelProvider/list", {})["defaultProviderId"] == "alpha", "Unexpected default")
        params = {
            "modelProvider": provider, "model": model, "ephemeral": False,
            "config": {"model_provider": provider, "model": model, "review_model": model,
                       "model_reasoning_effort": effort},
            "allowProviderModelFallback": False, "cwd": str(project),
        }
        if workspace_root is not None:
            params["runtimeWorkspaceRoots"] = [str(workspace_root)]
        # The desktop already saw thread/started when the user changed drafts.
        # Exercise the interrupted path in this disposable home only.
        interrupted = rpc.call("thread/start", params)["thread"]
        abandoned = {"threadId": interrupted["id"]}
        rpc.call("thread/name/set", dict(abandoned, name="新聊天"))
        unused = rpc.call("thread/read", dict(abandoned, includeTurns=True))["thread"]
        check(not unused["turns"] and not unused["preview"], "Not an empty test chat")
        rpc.call("thread/archive", abandoned)
        result = rpc.call("thread/start", params)
        thread_id = result["thread"]["id"]
        check_binding(result)
        rpc.call("thread/name/set", {"threadId": thread_id, "name": "新聊天"})
        # Persist settings after naming. A name alone can lose the model and
        # effort when a still-empty thread is loaded in a new app-server.
        rpc.call("thread/settings/update", {"threadId": thread_id, "model": model, "effort": effort})
        thread = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check_workspace(thread)
        check(thread["id"] == thread_id and thread["modelProvider"] == provider, "Wrong saved thread")
        check(thread["model"] == model and thread["reasoningEffort"] == effort, "Wrong saved model or effort")
        check(thread.get("name") == "新聊天", "Missing placeholder")
        check_binding(rpc.call("thread/resume", {"threadId": thread_id, "excludeTurns": True}))
        check(events.empty(), "Unexpected inference before the first turn")
        print("PASS thread/start, name, settings, read and resume retained the selected route")

    # Empty threads may not be listed. Recover by ID and send the first
    # synthetic input only after restarting with the same isolated home.
    with app_server(args, server_cwd, env) as rpc:
        check(abandoned["threadId"] != thread_id, "Reused the cancelled chat")
        archived = rpc.call("thread/read", dict(abandoned, includeTurns=True))["thread"]
        check(archived["name"] == "新聊天" and not archived["turns"] and
              "archived_sessions" in Path(archived["path"]).parts, "Cancelled chat not recoverable")
        rpc.call("thread/delete", abandoned)
        rpc.call("thread/read", dict(abandoned, includeTurns=False), expected_error=-32600)
        print("PASS cancelled empty chat readable and deletable from archive after restart")
        saved = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check_workspace(saved)
        check(saved["id"] == thread_id and saved["modelProvider"] == provider and
              saved["model"] == model and saved["reasoningEffort"] == effort,
              "Empty thread lost its settings across restart")
        check_binding(rpc.call("thread/resume", {"threadId": thread_id, "excludeTurns": True}))
        check(events.empty(), "Unexpected inference while resuming an empty thread")
        print("PASS app-server restart before the first turn retained the selected route")
        check_turn(rpc, model, effort)
        thread = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check(thread.get("preview") == SOURCE_TEXT, "First message not available to name the chat")
        rpc.call("thread/name/set", {"threadId": thread_id, "name": thread["preview"]})
        named = rpc.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        check(named.get("name") == SOURCE_TEXT, "Content title not persisted")
        print("PASS first user message replaced the placeholder without extra inference")

    if workspace_root is not None:
        check(events.empty(), "Unexpected extra inference for projectless chat")
        print("PASS projectless chat retained its cwd, workspace root and selected route through the first turn")
        return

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

        def source_turns():
            return rpc.call("thread/turns/list", {
                "threadId": thread_id, "itemsView": "summary", "deferImages": True,
                "limit": 3, "sortDirection": "desc",
            })["data"]

        turns = source_turns()
        check(len(turns) == 2 and SOURCE_TEXT in json.dumps(turns), "Source text not available")
        check(events.empty(), "Preview triggered inference")
        latest = turns[0]["id"]
        sample = rpc.call("thread/sample", {
            "threadId": thread_id, "expectedTurnId": latest, "disableMcp": True,
            "stream": False, "prompt": "Summarize this test conversation",
        })
        check(sample["sourceTurnId"] == latest and sample["text"] == "OK", "Wrong sample")
        event = events.get_nowait()
        check(event[:4] == ("beta", "/v1/responses", True, "fixture-updated") and events.empty(),
              "Summary request left the source provider or used the wrong model")
        check(source_turns() == turns, "Sampling modified source history")
        print("PASS preview made no request and optional summarization used the source model only")

        def independent_chat():
            created = rpc.call("thread/start", {
                "modelProvider": "alpha", "model": "fixture-target", "cwd": str(project),
                "ephemeral": False, "allowProviderModelFallback": False, "historyMode": "paginated",
                "config": {"model_provider": "alpha", "model": "fixture-target",
                           "review_model": "fixture-target", "model_reasoning_effort": "medium"},
            })
            target_id = created["thread"]["id"]
            check(target_id != thread_id, "Reused the source thread")
            rpc.call("thread/name/set", {"threadId": target_id, "name": "新聊天"})
            rpc.call("thread/settings/update", {"threadId": target_id, "model": "fixture-target",
                                                "effort": "medium"})
            target = rpc.call("thread/read", {"threadId": target_id, "includeTurns": False})["thread"]
            check(target["id"] == target_id and target["cwd"] == str(project) and
                  target["modelProvider"] == "alpha" and target["model"] == "fixture-target" and
                  target["reasoningEffort"] == "medium", "Wrong target settings")
            check(not any(target.get(k) for k in ("forkedFromId", "parentThreadId", "attachedToThreadId")),
                  "Linked chats")
            rpc.call("thread/inject_items", {"threadId": target_id, "items": [
                {"type": "message", "role": "user", "content": [{"type": "input_text", "text": HANDOFF}]},
            ]})
            check(events.empty(), "Unexpected inference while creating the new chat")
            return target_id

        # All IDs come from this process's isolated, disposable test home.
        temporary = independent_chat()
        rpc.call("thread/delete", {"threadId": temporary})
        check(source_turns() == turns, "Deleting the new chat affected the original")
        target_id = independent_chat()
        rpc.call("thread/delete", {"threadId": thread_id})
        check(events.empty(), "Unexpected inference during deletion")
    with app_server(args, project, env) as rpc:
        # Even a valid unsent chat can be absent from the list. Verify deletion by ID.
        for removed in (thread_id, temporary):
            rpc.call("thread/read", {"threadId": removed, "includeTurns": True}, expected_error=-32600)
        resumed = rpc.call("thread/resume", {"threadId": target_id, "excludeTurns": True})
        check(resumed["thread"]["id"] == target_id and resumed["modelProvider"] == "alpha" and
              resumed["model"] == "fixture-target" and resumed["reasoningEffort"] == "medium",
              "New chat lost its settings after deleting the original")
        check(events.empty(), "Unexpected inference before explicit follow-up")
        rpc.turn(target_id, FOLLOWUP)
        preview = rpc.call("thread/read", {"threadId": target_id, "includeTurns": False})["thread"]["preview"]
        check(preview == FOLLOWUP, "The injected summary must never become the chat title")
        check(events.get_nowait() == ("alpha", "/v1/responses", True, "fixture-target", "medium", (0, 1, 1), False),
              "Expected the selected route with one summary, the follow-up and no source messages")
        history = rpc.call("thread/turns/list", {"threadId": target_id, "itemsView": "full"})["data"]
        check(len(history) == 1 and FOLLOWUP in json.dumps(history) and HANDOFF not in json.dumps(history),
              "Only the follow-up should appear in visible history")
        print("PASS independent deletion both ways and a single summary on the first target turn after restart")
    check(events.empty(), "Unexpected extra inference requests")


def verify_metadata(args, project, env, server, events):
    models = ["gpt-6.3-astra", "deepseek-v4.1-flash", "glm-5.3-flash", "glm-5.4", "gpt-6.2-sol"]
    catalog = subprocess.check_output(["node", "--input-type=module", "-e", """
        import {modelMetadata} from './src/model-metadata.mjs';
        const base='https://fixture.invalid/v1',id='beta';
        console.log(JSON.stringify(modelMetadata(
            [{id,name:'Fixture',baseUrl:base,settings:{type:'customGateway'}}],
            [{id,base,visible:true,selected:process.argv.slice(1)}])));
    """, *models], cwd=Path(__file__).resolve().parents[1])
    params = dict(modelProvider="beta", model=models[1], cwd=str(project),
                  config=dict(model_provider="beta", model=models[1], review_model=models[1]))
    with app_server(args, project, env) as rpc:
        control = rpc.call("thread/start", params)["thread"]["id"]
        rpc.turn(control)
        check(rpc.fallbacks and events.get_nowait()[3] == models[1], "Missing warning control")
    server.catalog = catalog
    params["dynamicTools"] = [dict(type="namespace", name="fixture", description="Test",
        tools=[dict(type="function", name="lookup", description="test lookup",
                    inputSchema=dict(type="object", properties={}), deferLoading=True)])]
    with app_server(args, project, env) as rpc:
        tid = rpc.call("thread/start", params)["thread"]["id"]
        for index, model in enumerate(models, 1):
            effort = "max" if model.startswith("glm") else "high"
            rpc.call("thread/settings/update", dict(threadId=tid, model=model, effort=effort))
            window = rpc.turn(tid)
            check(window == [258400, 950000, 950000, 950000, 475000][index-1],
                  f"Wrong effective window for {model}: {window}")
            if not model.startswith("gpt-"):
                check(server.tool_search, f"Missing deferred tool lookup for {model}")
            event = events.get_nowait()
            check(event[3:5] == (model, effort) and event[5][0] == index, "Model, effort or context lost")
            check(not rpc.fallbacks, "Model metadata missing on switch")
    with app_server(args, project, env) as rpc:
        rpc.call("thread/resume", dict(threadId=tid))
        rpc.call("thread/settings/update", dict(threadId=tid, model=models[1], effort="high"))
        check(rpc.turn(tid) == 950000, "Wrong window after resume")
        check(not rpc.fallbacks and events.get_nowait()[3] == models[1], "Missing metadata after resume")
    print("PASS five model windows, deferred lookup and resume without fallback")

    # A thread created before the upgrade should keep its history but reload
    # the new catalog when the app-server restarts.
    legacy = json.loads(catalog)
    for entry in legacy["models"]:
        entry.pop("context_window", None)
        entry.pop("supports_search_tool", None)
    server.catalog = json.dumps(legacy).encode()
    with app_server(args, project, env) as rpc:
        tid = rpc.call("thread/start", params)["thread"]["id"]
        check(rpc.turn(tid) != 950000 and not server.tool_search, "Missing pre-upgrade control")
        events.get_nowait()
    server.catalog = catalog
    with app_server(args, project, env) as rpc:
        result = rpc.call("thread/resume", dict(threadId=tid))
        check(result["thread"]["id"] == tid, "Changed original thread")
        check(rpc.turn(tid) == 950000 and server.tool_search, "Old metadata survived restart")
        check(events.get_nowait()[5][0] == 2, "History lost on upgrade")
    print("PASS upgraded existing thread retained history and loaded new metadata")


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
    # Desktop allocates a dated working directory beneath the workspace root
    # for chats without a project. Only the root goes in runtimeWorkspaceRoots.
    workspace_root = tmp / "chats"
    cwd = workspace_root / "2026-12-30" / "new-chat"
    cwd.mkdir(parents=True, mode=0o700)
    verify(args, cwd, env, events, workspace_root=workspace_root)
    verify_metadata(args, project, env, servers[1], events)


if __name__ == "__main__":
    if sys.platform != "darwin" or not SANDBOX.is_file() or not CLI.is_file():
        sys.exit("Requires macOS sandbox-exec and the ChatGPT bundled Codex CLI.")
    with tempfile.TemporaryDirectory(prefix="providers-", dir="/private/tmp") as root, ExitStack() as stack:
        events = queue.Queue()
        servers = [stack.enter_context(gateway(name, events)) for name in ("alpha", "beta")]
        run(Path(root), servers, events)
