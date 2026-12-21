import assert from "node:assert/strict"
import { describe, it } from "node:test"
import pluginDefault, { ReapiImagePlugin } from "../index.mjs"
import { createReapiImagePlugin } from "../src/plugin.mjs"

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }]
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>')

function makeMockHost({ options = {}, apiKey = "reapi_test_key_1234", account = "reapi" } = {}) {
  let activeOptions = { ...options }
  let activeKey = apiKey
  return {
    setOptions(next) {
      activeOptions = { ...next }
    },
    setKey(next) {
      activeKey = next
    },
    input: {
      magpie: {
        options: () => activeOptions,
        account: () => account,
      },
      client: {
        auth: {
          lock: async ({ path }, fn) => {
            if (path?.id !== account) return ""
            return fn(activeKey ? { type: "api", key: activeKey } : undefined)
          },
        },
      },
    },
    getAuth: async () => (activeKey ? { type: "api", key: activeKey } : undefined),
  }
}

describe("plugin: config, auth, HTTP fetch, and MCP tools", () => {
  it("exports a single deduplicated plugin entry point", () => {
    assert.equal(pluginDefault, ReapiImagePlugin)
  })

  it("refreshes config models cleanly when official_only is toggled while preserving custom user models", async () => {
    const host = makeMockHost({ options: { official_only: true } })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49998/v1",
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const cfg = {
      provider: {
        reapi: {
          models: {
            "my-custom-user-model": { id: "my-custom-user-model", name: "Custom" },
          },
        },
      },
    }

    // Default official_only=true -> 44 plugin models + 1 custom model = 45
    await hooks.config(cfg)
    assert.equal(Object.keys(cfg.provider.reapi.models).length, 45)
    assert.ok(cfg.provider.reapi.models["my-custom-user-model"])
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst"].id, "gpt-image-2.6-sunburst-official")
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst-adobe"], undefined)

    // Toggle official_only=false -> 61 plugin models + 1 custom model = 62
    host.setOptions({ official_only: false })
    await hooks.config(cfg)
    assert.equal(Object.keys(cfg.provider.reapi.models).length, 62)
    assert.ok(cfg.provider.reapi.models["my-custom-user-model"])
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst-adobe"].id, "gpt-image-2.6-sunburst-adobe")
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst"].tag, "Standard")

    // Toggle back to official_only=true -> stale Standard/Adobe keys removed cleanly
    host.setOptions({ official_only: true })
    await hooks.config(cfg)
    assert.equal(Object.keys(cfg.provider.reapi.models).length, 45)
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst-adobe"], undefined)
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst-official"], undefined)
    assert.equal(cfg.provider.reapi.models["gpt-image-2.6-sunburst"].id, "gpt-image-2.6-sunburst-official")
    assert.ok(cfg.provider.reapi.models["my-custom-user-model"])
  })

  it("reports live balance and plan label via auth.usage", async () => {
    const host = makeMockHost({ options: { official_only: true } })
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49998/v1",
      fetchFn: async (url) => {
        if (String(url).endsWith("/balance")) {
          return new Response(JSON.stringify({ balance: 23237 }), { status: 200 })
        }
        return new Response("not found", { status: 404 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const usage = await hooks.auth.usage(host.getAuth)
    assert.equal(usage.kind, "balance")
    assert.equal(usage.plan, "Official & Direct")
    assert.equal(usage.balance, "$23.237 (23,237 cr)")
  })

  it("handles end-to-end HTTP /images/generations for GPT Image 2.6 SVG and returns image/svg+xml", async () => {
    const host = makeMockHost({ options: { official_only: true } })
    let seenSubmitBody = null
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49998/v1",
      pollIntervalMs: 1000,
      sleepFn: async () => {},
      fetchFn: async (url, init) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          seenSubmitBody = JSON.parse(init.body)
          return new Response(
            JSON.stringify({ id: "task_svg_01", model: seenSubmitBody.model, status: "queued" }),
            { status: 200 },
          )
        }
        if (u.includes("/tasks/task_svg_01")) {
          return new Response(
            JSON.stringify({
              id: "task_svg_01",
              model: "gpt-image-2.6-sunburst-official",
              status: "completed",
              created_at: 1770000000,
              output: { image_urls: ["http://127.0.0.1:49998/cdn/out.svg"] },
              usage: { credits: 50 },
              billing: {
                source: "openai_token_usage",
                credits_exact: 50,
                cost_usd: 0.05,
                text_input_tokens: 40,
                image_output_tokens: 1200,
              },
            }),
            { status: 200 },
          )
        }
        if (u.includes("/cdn/out.svg")) {
          return new Response(SVG_BYTES, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          })
        }
        return new Response("not found", { status: 404 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    const loaded = await hooks.auth.loader(host.getAuth)
    const resp = await loaded.fetch("http://127.0.0.1:49998/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "reapi/gpt-image-2.6-sunburst",
        prompt: "Minimalist compass SVG",
        size: "1024x1024",
        complexity: "high",
        output_format: "svg",
      }),
    })

    assert.equal(resp.status, 200)
    assert.equal(seenSubmitBody.model, "gpt-image-2.6-sunburst-official")
    assert.equal(seenSubmitBody.complexity, "high")
    const json = await resp.json()
    assert.equal(json.output_format, "svg")
    assert.equal(json.data[0].media_type, "image/svg+xml")
    assert.equal(json.usage.total_tokens, 1240)
    assert.equal(json.reapi.task_id, "task_svg_01")
  })

  it("supports reapi_image, reapi_image_task, and reapi_image_models MCP tools", async () => {
    const host = makeMockHost({ options: { official_only: true } })
    let seenPayload = null
    const hooks = await createReapiImagePlugin({
      apiBaseUrl: "http://127.0.0.1:49998/v1",
      sleepFn: async () => {},
      fetchFn: async (url, init) => {
        const u = String(url)
        if (u.endsWith("/images/generations")) {
          seenPayload = JSON.parse(init.body)
          return new Response(
            JSON.stringify({ id: "task_seedream_01", model: seenPayload.model, status: "queued" }),
            { status: 200 },
          )
        }
        if (u.includes("/tasks/task_seedream_01")) {
          return new Response(
            JSON.stringify({
              id: "task_seedream_01",
              model: "doubao-seedream-5-5",
              status: "completed",
              output: { image_urls: ["http://127.0.0.1:49998/cdn/out.png"] },
              usage: { credits: 30 },
            }),
            { status: 200 },
          )
        }
        if (u.includes("/cdn/out.png")) {
          return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
        }
        return new Response("not found", { status: 404 })
      },
      dnsLookup: PUBLIC_DNS,
      proxyConfigured: false,
    })(host.input)

    // 1. reapi_image_models (respects active official_only=true)
    const modelsJson = JSON.parse(await hooks.tool.reapi_image_models.execute({}))
    assert.equal(modelsJson.active_official_only_option, true)
    assert.equal(modelsJson.count, 44)

    const allModelsJson = JSON.parse(await hooks.tool.reapi_image_models.execute({ include_all: true }))
    assert.equal(allModelsJson.count, 61)

    // 2. reapi_image with Seedream 5.5 URL edit
    const genOut = JSON.parse(
      await hooks.tool.reapi_image.execute({
        model: "doubao-seedream-5-5",
        prompt: "Watercolor restyle",
        image_urls: ["https://cdn.example.com/source.png"],
        size: "2K",
        return_base64: true,
      }),
    )
    assert.equal(seenPayload.model, "doubao-seedream-5-5")
    assert.deepEqual(seenPayload.image, ["https://cdn.example.com/source.png"])
    assert.equal(genOut.status, "completed")
    assert.equal(genOut.task_id, "task_seedream_01")
    assert.equal(genOut.data[0].media_type, "image/png")

    // 3. reapi_image_task single check (wait_seconds: 0)
    const checkOut = JSON.parse(
      await hooks.tool.reapi_image_task.execute({ task_id: "task_seedream_01", wait_seconds: 0 }),
    )
    assert.equal(checkOut.status, "completed")
    assert.equal(checkOut.task_id, "task_seedream_01")
  })
})
