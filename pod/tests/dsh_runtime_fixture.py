import http.server
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading

root = pathlib.Path(tempfile.mkdtemp(prefix="wfdj-dsh-fake-"))
request_path = root / "provider-request.json"


class Handler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Authorization") != "Bearer fixture-key":
            self.send_error(403)
            return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        with request_path.open("ab") as f:
            f.write(body + b"\n")
        request = json.loads(body)
        has_tools = bool(request.get("tools"))
        has_tool_reply = any(
            message.get("role") == "tool" for message in request.get("messages", [])
        )
        delta = {"content": "fixture ok"}
        reason = "stop"
        if has_tools and not has_tool_reply:
            delta = {
                "tool_calls": [
                    {
                        "index": 0,
                        "id": "call_fixture",
                        "type": "function",
                        "function": {"name": "mcp__wfdj__session__heartbeat", "arguments": "{}"},
                    }
                ]
            }
            reason = "tool_calls"
        response = {
            "id": "chatcmpl-fixture",
            "object": "chat.completion.chunk",
            "created": 1,
            "model": "fixture",
            "choices": [{"index": 0, "delta": delta, "finish_reason": reason}],
        }
        data = ("data: " + json.dumps(response) + "\n\ndata: [DONE]\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
bridge = root / "fake_mcp.py"
bridge.write_text("""import sys,json
for line in sys.stdin:
 x=json.loads(line); method=x.get('method'); rid=x.get('id')
 if rid is None: continue
 if method=='initialize': result={'protocolVersion':'2024-11-05','capabilities':{'tools':{}},'serverInfo':{'name':'fake','version':'1'}}
 elif method=='tools/list': result={'tools':[{'name':'session__heartbeat','description':'fake fixture','inputSchema':{'type':'object','properties':{}}}]}
 elif method=='ping': result={}
 else: result={'content':[{'type':'text','text':'fixture'}]}
 print(json.dumps({'jsonrpc':'2.0','id':rid,'result':result}),flush=True)
""")
base = pathlib.Path(__file__).resolve().parents[1] / "assets" / "dsh-candidate.patch.yml"
patch = root / "patch.yml"
# Paths are JSON strings, a subset of YAML string literals.
patch.write_text(
    base.read_text(encoding="utf-8-sig")
    + f"""
- id: llm-pi-ai
  config:
    providers:
      local-fixture:
        apiKeyEnv: WFDJ_FAKE_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:{server.server_port}/v1
        models:
          - id: fixture
            name: fixture
            contextWindow: 8192
- id: agent-default-model
  config:
    provider: local-fixture
    model: fixture
- id: mcp-reaper
  config:
    serverName: wfdj
    transport: stdio
    command: {json.dumps(sys.executable)}
    args: [{json.dumps(str(bridge))}]
    failOnStartupError: true
"""
)
env = os.environ.copy()
env.update(DSH_HOME=str(root / "home"), WFDJ_FAKE_KEY="fixture-key")
cmd = [
    "npm.cmd" if os.name == "nt" else "npm",
    "exec",
    "--yes",
    "--package=node@22.22.0",
    "--package=@deepseek-ai/dsh@0.2.0-rc.2",
    "--package=@deepseek-ai/dsh-mcp-client@0.2.0-rc.2",
    "--",
    "dsh",
    "headless",
    "--patch",
    str(patch),
    "--json",
    "-",
]
try:
    p = subprocess.run(
        cmd, env=env, input="fixture task", capture_output=True, text=True, timeout=120
    )
    assert "fixture-key" not in p.stdout + p.stderr
    print("exit", p.returncode)
    events = [json.loads(line) for line in p.stdout.splitlines()]
    assert any(
        event.get("type") == "final" and event.get("text") == "fixture ok" for event in events
    )
    assert any(
        event.get("type") == "status"
        and event.get("phase") == "turn_end"
        and event.get("reason", {}).get("kind") == "completed"
        for event in events
    )
    calls = {event["callId"]: event["tool"] for event in events if event.get("type") == "tool_call"}
    assert any(
        event.get("type") == "tool_result"
        and event.get("status") == "completed"
        and calls.get(event.get("callId")) == "mcp__wfdj__session__heartbeat"
        for event in events
    )
    print("JSONL tool call, completed status and final event: PASS")
    print("stderr", p.stderr[-2500:])
    if request_path.exists():
        requests = [json.loads(line) for line in request_path.read_text().splitlines()]
        inventories = [
            [t.get("function", {}).get("name") for t in request.get("tools", [])]
            for request in requests
        ]
        print("provider inventories:", json.dumps(inventories))
        assert ["mcp__wfdj__session__heartbeat"] in inventories
        assert all(set(items) <= {"mcp__wfdj__session__heartbeat"} for items in inventories)
        assert p.returncode == 0
    else:
        raise RuntimeError("provider request absent")
except subprocess.TimeoutExpired as exc:
    raise RuntimeError("fixture timeout before completion") from exc
finally:
    server.shutdown()
