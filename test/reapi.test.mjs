import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { describe, it } from "node:test"
import {
  ReapiError,
  assertHostResolvesPublicly,
  createReapiClient,
  isProxyActiveForHost,
  readBoundedBytes,
} from "../src/reapi.mjs"
import { ValidationError } from "../src/validate.mjs"

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }]
const PRIVATE_DNS = async () => [{ address: "10.0.0.5", family: 4 }]
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])

describe("reapi client", () => {
  it("enforces official_only defense-in-depth allowlist on submitImageTask", async () => {
    let called = false
    const client = createReapiClient({
      apiBaseUrl: "http://127.0.0.1:49999/v1",
      fetchFn: async () => {
        called = true
        return new Response(JSON.stringify({ id: "task_1", status: "queued" }), { status: 200 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })

    await assert.rejects(
      () =>
        client.submitImageTask(
          "key_1234",
          { model: "gpt-image-2.6-sunburst-adobe", prompt: "hi" },
          { officialOnly: true },
        ),
      (err) => err instanceof ValidationError && err.code === "non_official_model_blocked",
    )
    assert.equal(called, false)

    // Allowed when officialOnly=false
    const ok = await client.submitImageTask(
      "key_1234",
      { model: "gpt-image-2.6-sunburst-adobe", prompt: "hi" },
      { officialOnly: false },
    )
    assert.equal(ok.id, "task_1")
    assert.equal(called, true)
  })

  it("blocks reference URLs resolving to private IPs across all model wire fields", async () => {
    const client = createReapiClient({
      apiBaseUrl: "http://127.0.0.1:49999/v1",
      fetchFn: async () => {
        throw new Error("should never reach upstream fetch")
      },
      dnsLookup: PRIVATE_DNS,
      proxyConfigured: false,
    })

    const payloads = [
      { model: "gpt-image-2.6-sunburst-official", prompt: "x", image_urls: ["https://rebind.example.com/a.png"] },
      { model: "doubao-seedream-5-5", prompt: "x", image: ["https://rebind.example.com/a.png"] },
      { model: "minimax-h3-image", prompt: "x", images: ["https://rebind.example.com/a.png"] },
      {
        model: "kling-image-4-0",
        contents: [
          { type: "prompt", text: "x" },
          { type: "image", url: "https://rebind.example.com/a.png" },
        ],
      },
      { model: "midjourney", prompt: "x", cref: "https://rebind.example.com/c.png" },
    ]

    for (const p of payloads) {
      await assert.rejects(
        () => client.submitImageTask("key_1234", p, { officialOnly: true }),
        (err) => err instanceof ValidationError && err.code === "non_public_url",
      )
    }
  })

  it("marks 408, 409, 5xx, and 3xx submission responses as ambiguous", async () => {
    for (const status of [301, 408, 409, 500, 503]) {
      const client = createReapiClient({
        apiBaseUrl: "http://127.0.0.1:49999/v1",
        fetchFn: async () => new Response(JSON.stringify({ message: "upstream err" }), { status }),
        dnsLookup: PUBLIC_DNS,
        proxyConfigured: false,
      })
      await assert.rejects(
        () => client.submitImageTask("key_1234", { model: "flux-3-image", prompt: "test" }),
        (err) => err instanceof ReapiError && err.ambiguous === true,
        `Expected ambiguous=true for HTTP ${status}`,
      )
    }
  })

  it("uses pinned HTTPS socket with SNI when downloading public CDN assets without proxy", async () => {
    let seenOpts = null
    const mockHttpsRequest = (opts, cb) => {
      seenOpts = opts
      const req = new EventEmitter()
      req.destroy = () => {}
      req.end = () => {
        const res = new EventEmitter()
        res.statusCode = 200
        res.headers = { "content-type": "image/png" }
        res.destroy = () => {}
        cb(res)
        process.nextTick(() => {
          res.emit("data", Buffer.from(PNG_BYTES))
          res.emit("end")
        })
      }
      return req
    }

    const client = createReapiClient({
      apiBaseUrl: "https://api.reapi.ai/v1",
      httpsRequestFn: mockHttpsRequest,
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })

    const dl = await client.downloadImage("https://cdn.example.com/out.png")
    assert.deepEqual(dl.bytes, PNG_BYTES)
    assert.equal(seenOpts.hostname, "cdn.example.com")
    assert.equal(seenOpts.servername, "cdn.example.com")
    assert.equal(seenOpts.agent, false)
    assert.equal(seenOpts.rejectUnauthorized, true)
    assert.equal(typeof seenOpts.lookup, "function")
  })

  it("respects NO_PROXY rules and ignores HTTP_PROXY for https:// targets", () => {
    const env = {
      HTTPS_PROXY: "http://proxy.corp.local:8080",
      NO_PROXY: ".example.com,10.0.0.0/8,exact.host",
    }
    assert.equal(isProxyActiveForHost("cdn.example.com", env, "https:"), false)
    assert.equal(isProxyActiveForHost("example.com", env, "https:"), false)
    assert.equal(isProxyActiveForHost("exact.host", env, "https:"), false)
    assert.equal(isProxyActiveForHost("other.org", env, "https:"), true)

    // HTTP_PROXY alone must NOT mark https:// targets as proxied
    assert.equal(isProxyActiveForHost("other.org", { HTTP_PROXY: "http://proxy.corp.local:8080" }, "https:"), false)
  })

  it("blocks direct non-public IP literals inside assertHostResolvesPublicly defense-in-depth", async () => {
    await assert.rejects(
      () => assertHostResolvesPublicly("169.254.169.254", "https://api.reapi.ai/v1", { proxyConfigured: false }),
      (err) => err instanceof ReapiError && err.code === "ssrf_dns_blocked",
    )
    await assert.rejects(
      () => assertHostResolvesPublicly("::1", "https://api.reapi.ai/v1", { proxyConfigured: false }),
      (err) => err instanceof ReapiError && err.code === "ssrf_dns_blocked",
    )
  })

  it("aborts readBoundedBytes immediately when signal aborts on a stalled stream", async () => {
    const controller = new AbortController()
    let canceled = false
    const stalledStream = new ReadableStream({
      start() {},
      cancel() {
        canceled = true
      },
    })
    const resp = new Response(stalledStream)
    setTimeout(() => controller.abort(new Error("stalled")), 25)

    await assert.rejects(
      () => readBoundedBytes(resp, 1024, controller.signal),
      (err) => err?.message === "stalled" || err?.name === "AbortError",
    )
    assert.equal(canceled, true)
  })
})
