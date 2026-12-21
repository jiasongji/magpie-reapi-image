import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createReapiImagePlugin } from "../src/plugin.mjs"

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }]
const PRIVATE_DNS = async () => [{ address: "169.254.169.254", family: 4 }]
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])

function makeHost(options = {}) {
  let apiKey = "reapi_adv_secret_9999"
  return {
    signOut() {
      apiKey = ""
    },
    input: {
      magpie: {
        options: () => options,
        account: () => "reapi",
      },
      client: {
        auth: {
          lock: async (_p, fn) => fn(apiKey ? { type: "api", key: apiKey } : undefined),
        },
      },
    },
    getAuth: async () => (apiKey ? { type: "api", key: apiKey } : undefined),
  }
}

describe("adversarial security & billing regressions", () => {
  it("fails closed with 401 immediately after sign-out via live getAuth()", async () => {
    const host = makeHost({ official_only: true })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      fetchFn: async () => {
        throw new Error("should not call upstream when signed out")
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    host.signOut()

    const res = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-image-2.6-sunburst", prompt: "hello" }),
    })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("x-magpie-sign-in"), "expired")
  })

  it("blocks binary multipart uploads on /images/edits with actionable URL guidance", async () => {
    const host = makeHost({ official_only: true })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      fetchFn: async () => {
        throw new Error("should not hit upstream")
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const form = new FormData()
    form.set("model", "gpt-image-2.6-sunburst")
    form.set("prompt", "edit this")
    form.set("image", new Blob([PNG_BYTES], { type: "image/png" }), "in.png")

    const res = await loaded.fetch("http://127.0.0.1:49997/v1/images/edits", {
      method: "POST",
      body: form,
    })
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.error.code, "url_required_for_edit")
    assert.match(body.error.message, /reapi_image/)
  })

  it("deduplicates concurrent identical submissions synchronously so upstream only bills once", async () => {
    const host = makeHost({ official_only: true, dedupe_identical: true })
    let submitCalls = 0
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      sleepFn: async () => {},
      fetchFn: async (url) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          submitCalls++
          await new Promise((r) => setTimeout(r, 30))
          return new Response(
            JSON.stringify({ id: "task_dedupe_1", model: "flux-3-image", status: "queued" }),
            { status: 200 },
          )
        }
        if (u.includes("/tasks/task_dedupe_1")) {
          return new Response(
            JSON.stringify({
              id: "task_dedupe_1",
              model: "flux-3-image",
              status: "completed",
              output: { image_urls: ["http://127.0.0.1:49997/cdn/1.png"] },
            }),
            { status: 200 },
          )
        }
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const reqInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "flux-3-image", prompt: "same prompt" }),
    }
    const [r1, r2] = await Promise.all([
      loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit),
      loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit),
    ])

    assert.equal(submitCalls, 1)
    assert.equal(r1.status, 200)
    assert.equal(r2.status, 200)
    assert.equal(r1.headers.get("x-reapi-task-id"), "task_dedupe_1")
    assert.equal(r2.headers.get("x-reapi-task-id"), "task_dedupe_1")
  })

  it("enforces ambiguous_submit_cooldown (409) after 500 submit failure to block blind double-billing retries", async () => {
    const host = makeHost({ official_only: true, dedupe_identical: true })
    let submitCalls = 0
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      ambiguousCooldownMs: 60_000,
      fetchFn: async () => {
        submitCalls++
        return new Response(JSON.stringify({ message: "upstream 500" }), { status: 500 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const reqInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "nano-banana-3", prompt: "cooldown test" }),
    }

    const r1 = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit)
    assert.equal(r1.status, 500)
    assert.equal(r1.headers.get("x-should-retry"), "false")

    const r2 = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit)
    assert.equal(r2.status, 409)
    const b2 = await r2.json()
    assert.equal(b2.error.code, "ambiguous_submit_cooldown")
    assert.equal(submitCalls, 1)
  })

  it("blocks DNS rebinding to cloud metadata IP on Seedream/Kling/Midjourney reference URLs", async () => {
    const host = makeHost({ official_only: true })
    let upstreamCalled = false
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      fetchFn: async () => {
        upstreamCalled = true
        return new Response("ok", { status: 200 })
      },
      dnsLookup: PRIVATE_DNS,
      proxyConfigured: false,
    })(host.input)

    await assert.rejects(
      () =>
        hooks.tool.reapi_image.execute({
          model: "doubao-seedream-5-5",
          prompt: "ssrf",
          image_urls: ["https://attacker.example.com/a.png"],
        }),
      /did not resolve to a public internet address/i,
    )
    await assert.rejects(
      () =>
        hooks.tool.reapi_image.execute({
          model: "kling-image-4-0",
          prompt: "ssrf",
          image_urls: ["https://attacker.example.com/b.png"],
        }),
      /did not resolve to a public internet address/i,
    )
    await assert.rejects(
      () =>
        hooks.tool.reapi_image.execute({
          model: "midjourney",
          prompt: "ssrf",
          sref: "https://attacker.example.com/s.png",
        }),
      /did not resolve to a public internet address/i,
    )
    assert.equal(upstreamCalled, false)
  })

  it("rejects unknown arguments in all three MCP tools", async () => {
    const host = makeHost({ official_only: true })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    await assert.rejects(
      () => hooks.tool.reapi_image.execute({ prompt: "x", image: "https://cdn.example.com/a.png" }),
      /Unknown argument.*image_urls/i,
    )
    await assert.rejects(
      () => hooks.tool.reapi_image_task.execute({ task_id: "task_1", bogus: true }),
      /Unknown argument/i,
    )
    await assert.rejects(
      () => hooks.tool.reapi_image_models.execute({ bogus: true }),
      /Unknown argument/i,
    )
  })

  it("blocks non-official Adobe model via both HTTP and MCP when official_only=true", async () => {
    const host = makeHost({ official_only: true })
    let upstreamCalled = false
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      fetchFn: async () => {
        upstreamCalled = true
        return new Response("ok", { status: 200 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const httpRes = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-image-2.6-sunburst-adobe", prompt: "blocked" }),
    })
    assert.equal(httpRes.status, 400)
    const httpBody = await httpRes.json()
    assert.equal(httpBody.error.code, "non_official_model_blocked")

    await assert.rejects(
      () => hooks.tool.reapi_image.execute({ model: "gpt-image-2.6-sunburst-adobe", prompt: "blocked" }),
      /official_only/i,
    )
    assert.equal(upstreamCalled, false)
  })

  it("coerces boolean and integer parameters in multipart FormData requests", async () => {
    const host = makeHost({ official_only: true })
    let seenBody = null
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      sleepFn: async () => {},
      fetchFn: async (url, init) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          seenBody = JSON.parse(init.body)
          return new Response(JSON.stringify({ id: "task_fd_1", model: seenBody.model, status: "queued" }), { status: 200 })
        }
        if (u.includes("/tasks/task_fd_1")) {
          return new Response(
            JSON.stringify({
              id: "task_fd_1",
              model: seenBody.model,
              status: "completed",
              output: { image_urls: ["http://127.0.0.1:49997/cdn/fd.png"] },
            }),
            { status: 200 },
          )
        }
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const form = new FormData()
    form.set("model", "flux-3-image")
    form.set("prompt", "forest dawn")
    form.set("safety_tolerance", "3")
    form.set("grounding", "true")

    const res = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", {
      method: "POST",
      body: form,
    })
    assert.equal(res.status, 200)
    assert.equal(seenBody.safety_tolerance, 3)
    assert.equal(seenBody.grounding, true)
  })

  it("retains dedupe task_id on post-submit download failure and non-refunded failure to prevent double billing", async () => {
    const host = makeHost({ official_only: true, dedupe_identical: true })
    let submitCalls = 0
    let cdnAttempt = 0
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      sleepFn: async () => {},
      fetchFn: async (url) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          submitCalls++
          return new Response(JSON.stringify({ id: "task_retain_1", model: "flux-3-image", status: "queued" }), { status: 200 })
        }
        if (u.includes("/tasks/task_retain_1")) {
          return new Response(
            JSON.stringify({
              id: "task_retain_1",
              model: "flux-3-image",
              status: "completed",
              output: { image_urls: ["http://127.0.0.1:49997/cdn/img.png"] },
            }),
            { status: 200 },
          )
        }
        cdnAttempt++
        if (cdnAttempt === 1) {
          // Return invalid non-image payload first (triggers fatal invalid_upstream_media 502)
          return new Response("<html>bad gateway</html>", { status: 200, headers: { "content-type": "text/html" } })
        }
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const reqInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "flux-3-image", prompt: "retain dedupe test" }),
    }

    const r1 = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit)
    assert.equal(r1.status, 502)
    assert.equal(r1.headers.get("x-reapi-task-id"), "task_retain_1")

    // Retrying identical request MUST reuse task_retain_1 (submitCalls stays 1!) and succeed now
    const r2 = await loaded.fetch("http://127.0.0.1:49997/v1/images/generations", reqInit)
    assert.equal(r2.status, 200)
    assert.equal(r2.headers.get("x-reapi-dedup"), "hit")
    assert.equal(submitCalls, 1)
  })

  it("never exposes API key characters in MCP tool outputs", async () => {
    const host = makeHost({ official_only: true })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49997/v1",
      sleepFn: async () => {},
      fetchFn: async (url) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          return new Response(JSON.stringify({ id: "task_no_leak", model: "flux-3-image", status: "queued" }), { status: 200 })
        }
        if (u.includes("/tasks/task_no_leak")) {
          return new Response(
            JSON.stringify({
              id: "task_no_leak",
              model: "flux-3-image",
              status: "completed",
              output: { image_urls: ["http://127.0.0.1:49997/cdn/ok.png"] },
            }),
            { status: 200 },
          )
        }
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const out = await hooks.tool.reapi_image.execute({ model: "flux-3-image", prompt: "no leak" })
    assert.ok(!out.includes("9999"), "API key suffix must not appear in tool output")
    const parsed = JSON.parse(out)
    assert.equal(parsed.account_hint, "reapi")
  })
})
