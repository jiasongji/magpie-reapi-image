#!/usr/bin/env bash
set -euo pipefail

# Isolated end-to-end integration test against a locally installed `magpie` binary
# and a loopback mock reAPI server. Does NOT touch ~/.config/magpie or spend credits.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORIG_HOME="${HOME:-}"
ORIG_XDG_CACHE="${XDG_CACHE_HOME:-}"
SANDBOX="$(mktemp -d "${TMPDIR:-/tmp}/magpie-reapi-image-sandbox.XXXXXX")"
MOCK_PID=""
MAGPIE_PID=""

cleanup() {
  for pid in "$MAGPIE_PID" "$MOCK_PID"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -rf "$SANDBOX"
}
trap cleanup EXIT

if ! command -v magpie >/dev/null 2>&1; then
  echo "SKIP: magpie binary not found in PATH" >&2
  exit 0
fi

# Dynamically locate cached magpie-bun BEFORE overriding HOME so sandbox does not re-download Bun.
if [ -z "${MAGPIE_BUN:-}" ]; then
  for base in \
    "${ORIG_XDG_CACHE:+${ORIG_XDG_CACHE}/magpie/bun}" \
    "${ORIG_HOME:+${ORIG_HOME}/.cache/magpie/bun}" \
    "${ORIG_HOME:+${ORIG_HOME}/.config/magpie/runtimes/bun}" \
    "${ORIG_HOME:+${ORIG_HOME}/Library/Caches/magpie/bun}"
  do
    [ -n "$base" ] && [ -d "$base" ] || continue
    cand="$(ls -d "$base"/*/magpie-bun 2>/dev/null | sort -V | tail -n 1 || true)"
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      export MAGPIE_BUN="$cand"
      break
    fi
  done
fi

# Allocate a collision-free loopback port for Magpie (mock server binds :0 directly).
MAGPIE_PORT="$(node -e '
  const net = require("node:net");
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => console.log(p));
  });
')"

# 1. Start mock reAPI server bound directly to :0
node - "$SANDBOX/mock-requests.jsonl" <<'EOF' >"$SANDBOX/mock.log" 2>&1 &
import http from "node:http"
import fs from "node:fs"

const logPath = process.argv[2]
let boundPort = 0
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
const SVG_SAMPLE = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#0ea5e9"/></svg>',
  "utf8",
)

const tasks = new Map()
let seq = 0

function logReq(entry) {
  fs.appendFileSync(logPath, JSON.stringify(entry) + "\n")
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${boundPort}`)
  const auth = req.headers.authorization || ""

  if (url.pathname.startsWith("/media/")) {
    if (auth) {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Authorization leaked to CDN" }))
      return
    }
    if (url.pathname.endsWith(".svg")) {
      res.writeHead(200, { "content-type": "text/xml; charset=utf-8" })
      res.end(SVG_SAMPLE)
      return
    }
    res.writeHead(200, { "content-type": "image/png" })
    res.end(PNG_1X1)
    return
  }

  if (auth !== "Bearer rk_sandbox_test_key_0001") {
    res.writeHead(401, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { code: 10003, message: "Invalid API key" } }))
    return
  }

  if (req.method === "GET" && url.pathname === "/v1/balance") {
    logReq({ path: url.pathname })
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ balance: 23369 }))
    return
  }

  if (req.method === "POST" && url.pathname === "/v1/images/generations") {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    const id = `task_sandbox_${++seq}`
    logReq({ path: url.pathname, body })
    tasks.set(id, { id, body, polls: 0 })
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ id, model: body.model, status: "processing", created_at: 1766000000 }))
    return
  }

  const m = /^\/v1\/tasks\/([^/]+)$/.exec(url.pathname)
  if (req.method === "GET" && m) {
    const t = tasks.get(m[1])
    if (!t) {
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { code: 40001, message: "Task not found" } }))
      return
    }
    t.polls++
    logReq({ path: url.pathname, query: url.search, polls: t.polls })
    const isSvg = t.body.output_format === "svg" || t.body.task === "svg_layering"
    const ext = isSvg ? "svg" : "png"
    res.writeHead(200, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        id: t.id,
        model: t.body.model,
        status: "completed",
        created_at: 1766000000,
        output: { image_urls: [`http://127.0.0.1:${boundPort}/media/${t.id}.${ext}`] },
        usage: { credits: 25 },
        ...(url.searchParams.get("include") === "billing"
          ? {
              billing: {
                source: "openai_token_usage",
                credits_exact: 24.72,
                cost_usd: 0.02472,
                text_input_tokens: 30,
                text_output_tokens: isSvg ? 120 : 0,
                image_input_tokens: Array.isArray(t.body.image_urls) || Array.isArray(t.body.image) ? 1024 : 0,
                image_output_tokens: 824,
              },
            }
          : {}),
      }),
    )
    return
  }

  res.writeHead(404)
  res.end("not found")
})

server.listen(0, "127.0.0.1", () => {
  boundPort = server.address().port
  console.log(`MOCK_READY:${boundPort}`)
})
EOF
MOCK_PID=$!

MOCK_PORT=""
for _ in $(seq 1 40); do
  if grep -q "^MOCK_READY:[0-9]\+$" "$SANDBOX/mock.log" 2>/dev/null; then
    MOCK_PORT="$(grep "^MOCK_READY:" "$SANDBOX/mock.log" | head -n 1 | cut -d: -f2)"
    break
  fi
  sleep 0.1
done
if [ -z "$MOCK_PORT" ]; then
  echo "ERROR: mock reAPI server did not become ready" >&2
  cat "$SANDBOX/mock.log" >&2 || true
  exit 1
fi

# 2. Configure isolated Magpie sandbox
export HOME="$SANDBOX"
export XDG_CONFIG_HOME="$SANDBOX/.config"
export XDG_CACHE_HOME="$SANDBOX/.cache"
export MAGPIE_ADDR="127.0.0.1:$MAGPIE_PORT"
export MAGPIE_REAPI_BASE_URL="http://127.0.0.1:$MOCK_PORT/v1"

magpie plugin add "$ROOT_DIR" >/dev/null
printf '%s\n' "rk_sandbox_test_key_0001" | magpie plugin login reapi >/dev/null
magpie plugin builtin on tools >/dev/null 2>&1 || true
magpie providers >/dev/null 2>&1 || true

start_magpie() {
  magpie serve >"$SANDBOX/magpie.log" 2>&1 &
  MAGPIE_PID=$!
  local ready=0
  for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:$MAGPIE_PORT/api/hello" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.2
  done
  if [ "$ready" -ne 1 ]; then
    echo "ERROR: magpie serve did not become ready" >&2
    cat "$SANDBOX/magpie.log" >&2 || true
    exit 1
  fi
}

stop_magpie() {
  if [ -n "$MAGPIE_PID" ] && kill -0 "$MAGPIE_PID" 2>/dev/null; then
    kill "$MAGPIE_PID" 2>/dev/null || true
    wait "$MAGPIE_PID" 2>/dev/null || true
  fi
  MAGPIE_PID=""
}

start_magpie

# 3. Verify default official_only=true (44 deduplicated models), SVG, Nano Banana 3, Seedream 5.5 MCP, and tools
node - "$MAGPIE_PORT" "$SANDBOX/mock-requests.jsonl" <<'EOF'
import assert from "node:assert/strict"
import fs from "node:fs"

const port = Number(process.argv[2])
const logPath = process.argv[3]
const base = `http://127.0.0.1:${port}`

// 3a. /v1/models?kind=image exposes 44 deduplicated reapi models (zero duplicate -official rows)
const imgModels = await (await fetch(`${base}/v1/models?kind=image`)).json()
const reapiIds = (imgModels.data || []).map((m) => m.id).filter((id) => id.startsWith("reapi/"))
assert.equal(reapiIds.length, 44, `Expected 44 reapi models, got ${reapiIds.length}: ${JSON.stringify(reapiIds)}`)
assert.ok(reapiIds.includes("reapi/gpt-image-2.6-sunburst"))
assert.ok(reapiIds.includes("reapi/nano-banana-3"))
assert.ok(reapiIds.includes("reapi/doubao-seedream-5-5"))
assert.ok(reapiIds.includes("reapi/flux-3-image"))
assert.ok(reapiIds.includes("reapi/midjourney"))
assert.ok(!reapiIds.includes("reapi/gpt-image-2.6-sunburst-official"), "Must not list duplicate -official key")
assert.ok(!reapiIds.includes("reapi/gpt-image-2.6-sunburst-adobe"), "Adobe must be hidden when official_only=true")

// 3b. Native SVG via /v1/images/generations preserves mime_type: image/svg+xml & token usage
const svgRes = await fetch(`${base}/v1/images/generations`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "reapi/gpt-image-2.6-sunburst",
    prompt: "Blue geometric square icon",
    size: "1024x1024",
    quality: "low",
    complexity: "high",
    output_format: "svg",
  }),
})
assert.equal(svgRes.status, 200, `SVG failed: ${await svgRes.clone().text()}`)
const svgBody = await svgRes.json()
assert.equal(svgBody.data[0].mime_type, "image/svg+xml")
assert.match(Buffer.from(svgBody.data[0].b64_json, "base64").toString("utf8"), /^<\?xml.*<svg/)
assert.equal(svgBody.usage.output_tokens, 944)

// 3c. Nano Banana 3 via /v1/images/generations routes to nano-banana-3-official
const nbRes = await fetch(`${base}/v1/images/generations`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "reapi/nano-banana-3",
    prompt: "Kyoto studio tea house",
    size: "1920x1080",
  }),
})
assert.equal(nbRes.status, 200, `Nano Banana failed: ${await nbRes.clone().text()}`)

// 3d. MCP tools server lists all 3 tools and runs reapi_image_models + Seedream 5.5 URL edit
const mcpHeaders = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
}
const listRes = await fetch(`${base}/mcp/magpie/tools`, {
  method: "POST",
  headers: mcpHeaders,
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
})
assert.equal(listRes.status, 200)
const listRaw = await listRes.text()
const listJson = JSON.parse(listRaw.replace(/^data:\s*/m, "").trim())
const toolNames = (listJson.result?.tools || []).map((t) => t.name)
const genTool = toolNames.find((n) => n.endsWith("reapi_image"))
const taskTool = toolNames.find((n) => n.endsWith("reapi_image_task"))
const modelsTool = toolNames.find((n) => n.endsWith("reapi_image_models"))
assert.ok(genTool && taskTool && modelsTool, `Missing MCP tools in: ${JSON.stringify(toolNames)}`)

// Call reapi_image_models
const modCall = await fetch(`${base}/mcp/magpie/tools`, {
  method: "POST",
  headers: mcpHeaders,
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: modelsTool, arguments: {} },
  }),
})
const modJson = JSON.parse((await modCall.text()).replace(/^data:\s*/m, "").trim())
assert.equal(modJson.result.isError, false)
const modPayload = JSON.parse(modJson.result.content[0].text)
assert.equal(modPayload.count, 44)
assert.equal(modPayload.active_official_only_option, true)

// Call reapi_image with Seedream 5.5 URL edit (image_urls -> wire field `image`)
const seedCall = await fetch(`${base}/mcp/magpie/tools`, {
  method: "POST",
  headers: mcpHeaders,
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: genTool,
      arguments: {
        model: "doubao-seedream-5-5",
        prompt: "Watercolor restyle",
        image_urls: ["https://example.com/source.png"],
        size: "2K",
        wait_seconds: 10,
      },
    },
  }),
})
const seedJson = JSON.parse((await seedCall.text()).replace(/^data:\s*/m, "").trim())
assert.equal(seedJson.result.isError, false, `MCP tool error: ${JSON.stringify(seedJson)}`)
const seedData = JSON.parse(seedJson.result.content[0].text)
assert.equal(seedData.status, "completed")
assert.equal(seedData.model, "doubao-seedream-5-5")

// Verify mock upstream wire requests
const logged = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
const genCalls = logged.filter((e) => e.path === "/v1/images/generations")
assert.equal(genCalls.length, 3)
assert.equal(genCalls[0].body.model, "gpt-image-2.6-sunburst-official")
assert.equal(genCalls[1].body.model, "nano-banana-3-official")
assert.equal(genCalls[1].body.aspect_ratio, "16:9")
assert.equal(genCalls[1].body.resolution, "2k")
assert.equal(genCalls[2].body.model, "doubao-seedream-5-5")
assert.deepEqual(genCalls[2].body.image, ["https://example.com/source.png"])

console.log("SANDBOX_OFFICIAL_ONLY_PASS:", {
  reapiModelCount: reapiIds.length,
  mcpTools: [genTool, taskTool, modelsTool],
  upstreamModels: genCalls.map((g) => g.body.model),
})
EOF

# 4. Toggle official_only=false via Magpie CLI and verify all 61 models unlock cleanly
stop_magpie
magpie plugin options "$ROOT_DIR" '{"official_only":false}' >/dev/null 2>&1 || \
  magpie plugin options reapi '{"official_only":false}' >/dev/null 2>&1 || true
start_magpie

node - "$MAGPIE_PORT" <<'EOF'
import assert from "node:assert/strict"
const port = Number(process.argv[2])
const base = `http://127.0.0.1:${port}`
const imgModels = await (await fetch(`${base}/v1/models?kind=image`)).json()
const reapiIds = (imgModels.data || []).map((m) => m.id).filter((id) => id.startsWith("reapi/"))
console.log("SANDBOX_TOGGLED_COUNT:", reapiIds.length)
assert.equal(reapiIds.length, 61, `Expected 61 channels when official_only=false, got ${reapiIds.length}`)
assert.ok(reapiIds.includes("reapi/gpt-image-2.6-sunburst-official"))
assert.ok(reapiIds.includes("reapi/gpt-image-2.6-sunburst-adobe"))
assert.ok(reapiIds.includes("reapi/gpt-image-2.6-sunburst"))
console.log("SANDBOX_ALL_CHANNELS_PASS: 61 unambiguous channels unlocked via official_only=false")
EOF

# 5. Verify live balance quota via Magpie CLI
QUOTA_OUT="$(magpie quota --json 2>&1 || true)"
echo "$QUOTA_OUT" | grep -q "23369" || {
  echo "ERROR: quota output did not show 23369: $QUOTA_OUT" >&2
  exit 1
}
echo "SANDBOX_QUOTA_PASS: balance 23369 verified via magpie quota --json"
