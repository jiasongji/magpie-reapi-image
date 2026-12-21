import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  ValidationError,
  isNonPublicIP,
  normalizeAndValidateRequest,
  parseIPv4,
  redactSecrets,
  resolveApiBaseUrl,
  validateAccountKey,
  validateApiBaseUrl,
  validatePublicImageUrl,
  validateTaskId,
} from "../src/validate.mjs"

describe("validate: GPT Image 2.6 strict rules", () => {
  it("normalizes bare alias to *-official under official_only=true", () => {
    const res = normalizeAndValidateRequest({
      model: "reapi/gpt-image-2.6-sunburst",
      prompt: "Minimalist Swiss geometric poster",
      size: "3840x2160",
      quality: "xhigh",
      complexity: "high",
      output_format: "png",
      background: "transparent",
    })
    assert.equal(res.upstreamModel, "gpt-image-2.6-sunburst-official")
    assert.equal(res.payload.model, "gpt-image-2.6-sunburst-official")
    assert.equal(res.payload.size, "3840x2160")
    assert.equal(res.payload.quality, "xhigh")
    assert.equal(res.payload.complexity, "high")
    assert.equal(res.payload.background, "transparent")
  })

  it("validates SVG and GIF constraints on GPT Image 2.6", () => {
    const svg = normalizeAndValidateRequest({
      model: "gpt-image-2.6-flare",
      prompt: "Vector compass icon",
      output_format: "svg",
      size: "1024x1024",
    })
    assert.equal(svg.payload.output_format, "svg")
    assert.equal(svg.outputFormat, "svg")

    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "gpt-image-2.6-sunburst",
          prompt: "Vector icon",
          output_format: "svg",
          n: 2,
        }),
      (err) => err instanceof ValidationError && err.param === "n",
    )
    const svgWithCompression = normalizeAndValidateRequest({
      model: "gpt-image-2.6-sunburst",
      prompt: "Vector icon",
      output_format: "svg",
      output_compression: 80,
    })
    assert.equal(svgWithCompression.payload.output_compression, undefined)

    const gif = normalizeAndValidateRequest({
      model: "gpt-image-2.6-flare",
      prompt: "Spinning radar",
      output_format: "gif",
      frame_count: 8,
      frame_duration_ms: 120,
    })
    assert.equal(gif.payload.frame_count, 8)
    assert.equal(gif.payload.frame_duration_ms, 120)

    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "gpt-image-2.6-sunburst",
          prompt: "Bad gif",
          output_format: "png",
          frame_count: 6,
        }),
      (err) => err instanceof ValidationError && err.param === "frame_count",
    )
  })

  it("rejects non-multiple-of-64 or out-of-range sizes and mask+markup conflict", () => {
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "gpt-image-2.6-sunburst",
          prompt: "Bad size",
          size: "1000x1000",
        }),
      (err) => err instanceof ValidationError && err.param === "size",
    )
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "gpt-image-2.6-sunburst",
          prompt: "Conflict",
          image_urls: ["https://cdn.example.com/in.png"],
          mask_url: "https://cdn.example.com/mask.png",
          markup_url: "https://cdn.example.com/markup.png",
        }),
      (err) => err instanceof ValidationError && /mask_url.*markup_url/i.test(err.message),
    )
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "gpt-image-2.6-sunburst",
          prompt: "Bad transparent jpeg",
          output_format: "jpeg",
          background: "transparent",
        }),
      (err) => err instanceof ValidationError && err.param === "background",
    )
  })

  it("blocks *-adobe when official_only=true and allows it when official_only=false", () => {
    assert.throws(
      () =>
        normalizeAndValidateRequest(
          { model: "gpt-image-2.6-sunburst-adobe", prompt: "test" },
          { officialOnly: true },
        ),
      (err) => err instanceof ValidationError && err.code === "non_official_model_blocked",
    )

    const unlocked = normalizeAndValidateRequest(
      { model: "gpt-image-2.6-sunburst-adobe", prompt: "test" },
      { officialOnly: false },
    )
    assert.equal(unlocked.payload.model, "gpt-image-2.6-sunburst-adobe")
  })
})

describe("validate: multi-family parameter translation", () => {
  it("translates Nano Banana 3 pixels -> aspect_ratio + lowercase resolution + svg_layering", () => {
    const res = normalizeAndValidateRequest({
      model: "nano-banana-3",
      prompt: "Isometric city map",
      size: "1920x1080",
      thinking_level: "high",
      google_search: true,
      output_format: "svg",
    })
    assert.equal(res.payload.model, "nano-banana-3-official")
    assert.equal(res.payload.aspect_ratio, "16:9")
    assert.equal(res.payload.resolution, "2k")
    assert.equal(res.payload.thinking_level, "high")
    assert.equal(res.payload.google_search, true)
    assert.equal(res.payload.task, "svg_layering")
    assert.equal(res.outputFormat, "svg")
  })

  it("translates Seedream 5.5 image_urls -> payload.image and records referenceUrls", () => {
    const res = normalizeAndValidateRequest({
      model: "seedream-5.5",
      prompt: "Restyle in ink wash",
      image_urls: ["https://cdn.example.com/a.png"],
      size: "4k",
      layer_decomposition: true,
    })
    assert.equal(res.payload.model, "doubao-seedream-5-5")
    assert.deepEqual(res.payload.image, ["https://cdn.example.com/a.png"])
    assert.equal(res.payload.image_urls, undefined)
    assert.equal(res.payload.size, "4K")
    assert.equal(res.payload.layer_decomposition, true)
    assert.deepEqual(res.referenceUrls, [{ url: "https://cdn.example.com/a.png", field: "image_urls[0]" }])
  })

  it("translates MiniMax H3 Image image_urls -> payload.images + area", () => {
    const res = normalizeAndValidateRequest({
      model: "minimax-h3-image",
      prompt: "Editorial lighting",
      image_urls: ["https://cdn.example.com/ref.jpg"],
      size: "2560x1440",
      n: 3,
    })
    assert.equal(res.payload.model, "minimax-h3-image")
    assert.deepEqual(res.payload.images, ["https://cdn.example.com/ref.jpg"])
    assert.equal(res.payload.aspect_ratio, "16:9")
    assert.equal(res.payload.area, "2K")
    assert.equal(res.payload.n, 3)

    const res4k = normalizeAndValidateRequest({
      model: "minimax-h3-image",
      prompt: "Editorial lighting 4K",
      size: "3840x2160",
    })
    assert.equal(res4k.payload.area, "4K")
  })

  it("translates Kling Image 4.0 into contents + settings", () => {
    const res = normalizeAndValidateRequest({
      model: "kling-image-4-0",
      prompt: "Product hero shot",
      image_urls: ["https://cdn.example.com/bottle.png"],
      aspect_ratio: "16:9",
      resolution: "4K",
      n: 2,
      watermark: false,
    })
    assert.equal(res.payload.model, "kling-image-4-0")
    assert.equal(res.payload.prompt, undefined)
    assert.deepEqual(res.payload.contents, [
      { type: "prompt", text: "Product hero shot" },
      { type: "image", url: "https://cdn.example.com/bottle.png" },
    ])
    assert.deepEqual(res.payload.settings, {
      resolution: "4k",
      aspect_ratio: "16:9",
      n: 2,
      watermark: false,
    })
  })

  it("translates Z-Image pixels -> width/height and enforces 256..2560 bounds", () => {
    const res = normalizeAndValidateRequest({
      model: "z-image-pro",
      prompt: "Studio ceramic vase",
      size: "1280x768",
      seed: 42,
      prompt_extend: true,
    })
    assert.equal(res.payload.width, 1280)
    assert.equal(res.payload.height, 768)
    assert.equal(res.payload.seed, 42)
    assert.equal(res.payload.prompt_extend, true)

    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "z-image",
          prompt: "Too large",
          width: 4096,
          height: 1024,
        }),
      (err) => err instanceof ValidationError && err.param === "width",
    )
  })

  it("validates Midjourney cref/sref/dref URLs and records them for DNS SSRF checks", () => {
    const res = normalizeAndValidateRequest({
      model: "midjourney",
      prompt: "Cyberpunk greenhouse",
      version: "8.2",
      speed: "fast",
      stylize: 250,
      cref: "https://cdn.example.com/char.png",
      sref: "https://cdn.example.com/style.png",
    })
    assert.equal(res.payload.model, "midjourney")
    assert.equal(res.payload.version, "8.2")
    assert.equal(res.payload.stylize, 250)
    assert.equal(res.referenceUrls.length, 2)
    assert.equal(res.referenceUrls[0].field, "cref")
    assert.equal(res.referenceUrls[1].field, "sref")

    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "midjourney",
          prompt: "SSRF test",
          sref: "http://127.0.0.1/secret.png",
        }),
      (err) => err instanceof ValidationError && err.param === "sref",
    )
  })

  it("rejects image_urls on text-only Imagen 4.0 and rejects svg/gif on unsupported models", () => {
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "imagen-4-0",
          prompt: "Edit attempt",
          image_urls: ["https://cdn.example.com/a.png"],
        }),
      (err) => err instanceof ValidationError && err.param === "image_urls",
    )
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "flux-3-image",
          prompt: "Vector attempt",
          output_format: "svg",
        }),
      (err) => err instanceof ValidationError && err.param === "output_format",
    )
    assert.throws(
      () =>
        normalizeAndValidateRequest({
          model: "doubao-seedream-5-5",
          prompt: "GIF attempt",
          output_format: "gif",
        }),
      (err) => err instanceof ValidationError && err.param === "output_format",
    )
  })
})

describe("validate: SSRF, IP, URL, base URL, and redaction guards", () => {
  it("blocks private, loopback, metadata, double-dot, single-label, and exotic IPv6 addresses", () => {
    const blockedUrls = [
      "data:image/png;base64,iVBORw0KGgo=",
      "file:///etc/passwd",
      "http://localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/a.png",
      "http://192.168.1.1/a.png",
      "http://172.16.0.1/a.png",
      "http://100.64.0.1/a.png",
      "http://[::1]/a.png",
      "http://[::ffff:127.0.0.1]/a.png",
      "http://[64:ff9b::127.0.0.1]/a.png",
      "http://[2002:7f00:0001::1]/a.png",
      "http://[fe80::1]/a.png",
      "http://[fc00::1]/a.png",
      "http://metadata.google.internal/a.png",
      "https://user:pass@cdn.example.com/a.png",
      "https://intranet/a.png",
      "https://evil..example.com/a.png",
      "https://cdn.example.com/a.png\r\nX-Injected: 1",
    ]
    for (const u of blockedUrls) {
      assert.throws(() => validatePublicImageUrl(u, "image_urls[0]"), ValidationError, `Expected block: ${u}`)
    }
    assert.equal(validatePublicImageUrl("https://cdn.example.com/ok.png"), "https://cdn.example.com/ok.png")
  })

  it("detects IANA special-purpose IPv6 ranges accurately", () => {
    assert.equal(isNonPublicIP("2001:db8::1"), true) // documentation
    assert.equal(isNonPublicIP("2001:0::1"), true) // Teredo
    assert.equal(isNonPublicIP("2001:2::1"), true) // benchmarking
    assert.equal(isNonPublicIP("2001:10::1"), true) // ORCHID
    assert.equal(isNonPublicIP("2001:20::1"), true) // ORCHIDv2
    assert.equal(isNonPublicIP("100::1"), true) // discard-only
    assert.equal(isNonPublicIP("ff02::1"), true) // multicast
    assert.equal(isNonPublicIP("2606:4700:4700::1111"), false) // Cloudflare public IPv6
    assert.deepEqual(parseIPv4("1.1.1.1"), [1, 1, 1, 1])
    assert.equal(isNonPublicIP("1.1.1.1"), false)
  })

  it("restricts API base URL to https://api.reapi.ai/v1 or loopback only", () => {
    assert.equal(validateApiBaseUrl("https://api.reapi.ai/v1/"), "https://api.reapi.ai/v1")
    assert.equal(validateApiBaseUrl("http://127.0.0.1:4321/v1"), "http://127.0.0.1:4321/v1")
    assert.equal(validateApiBaseUrl("http://localhost:4321/v1"), "http://localhost:4321/v1")
    assert.equal(validateApiBaseUrl("http://[::1]:4321/v1"), "http://[::1]:4321/v1")

    assert.throws(() => validateApiBaseUrl("https://evil.example.com/v1"), ValidationError)
    assert.throws(() => validateApiBaseUrl("https://api.reapi.ai/v2"), ValidationError)
    assert.throws(() => validateApiBaseUrl("https://api.reapi.ai:8443/v1"), ValidationError)
    assert.throws(() => validateApiBaseUrl("http://api.reapi.ai/v1"), ValidationError)
    assert.throws(() => validateApiBaseUrl("https://api.reapi.ai/v1?x=1"), ValidationError)
    assert.equal(resolveApiBaseUrl(""), "https://api.reapi.ai/v1")
  })

  it("enforces Round-1 audit schema fixes across families", () => {
    // 1. Misspelled edit/format keys rejected on HTTP (no silent edit->text-to-image downgrade)
    assert.throws(
      () => normalizeAndValidateRequest({ model: "flux-3-image", prompt: "x", image_url: "https://cdn.example.com/a.png" }),
      (err) => err instanceof ValidationError && err.param === "image_url",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "flux-3-image", prompt: "x", format: "png" }),
      (err) => err instanceof ValidationError && err.param === "format",
    )

    // 2. Reject 0:0, 1:0, 999:1 aspect ratios
    for (const badRatio of ["0:0", "1:0", "0:1", "999:1"]) {
      assert.throws(
        () => normalizeAndValidateRequest({ model: "flux-3-image", prompt: "x", aspect_ratio: badRatio }),
        ValidationError,
        `Expected aspect_ratio block for ${badRatio}`,
      )
      assert.throws(
        () => normalizeAndValidateRequest({ model: "flux-3-image", prompt: "x", size: badRatio }),
        ValidationError,
        `Expected size block for ${badRatio}`,
      )
    }

    // 3. Per-model capability enforcement
    assert.throws(
      () => normalizeAndValidateRequest({ model: "nano-banana-2.1", prompt: "x", task: "svg_layering" }),
      (err) => err instanceof ValidationError && err.param === "task",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "nano-banana-2.1", prompt: "x", thinking_level: "high" }),
      (err) => err instanceof ValidationError && err.param === "thinking_level",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "doubao-seedream-5-0-pro", prompt: "x", layer_decomposition: true }),
      (err) => err instanceof ValidationError && err.param === "layer_decomposition",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "flux-2-pro", prompt: "x", grounding: true }),
      (err) => err instanceof ValidationError && err.param === "grounding",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "qwen-image-3.0", prompt: "x", watermark: false }),
      (err) => err instanceof ValidationError && err.param === "watermark",
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "wan2.7-image", prompt: "x", content_filter: true }),
      (err) => err instanceof ValidationError && err.param === "content_filter",
    )

    // 4. MiniMax rejects non-1K/2K/4K size tiers; Grok Official keeps 4k; Kling keeps 1k; Muse normalizes 4K->4MP
    assert.throws(
      () => normalizeAndValidateRequest({ model: "minimax-h3-image", prompt: "x", size: "0.5k" }),
      ValidationError,
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "minimax-h3-image", prompt: "x", resolution: "4mp" }),
      ValidationError,
    )
    assert.equal(
      normalizeAndValidateRequest({ model: "grok-imagine-image-2.0", prompt: "x", size: "3840x2160" }).payload.resolution,
      "4k",
    )
    assert.equal(
      normalizeAndValidateRequest({ model: "kling-image-4-0", prompt: "x", size: "1024x1024" }).payload.settings.resolution,
      "1k",
    )
    assert.equal(
      normalizeAndValidateRequest({ model: "muse-image-2", prompt: "x", resolution: "4K" }).payload.resolution,
      "4MP",
    )

    // 5. Imagen rejects unsupported aspect ratio instead of silently dropping it
    assert.throws(
      () => normalizeAndValidateRequest({ model: "imagen-4-0", prompt: "x", aspect_ratio: "3:2" }),
      ValidationError,
    )

    // 6. Z-Image and MAI-Image reject single-axis width without height
    assert.throws(
      () => normalizeAndValidateRequest({ model: "z-image", prompt: "x", width: 1024 }),
      ValidationError,
    )
    assert.throws(
      () => normalizeAndValidateRequest({ model: "mai-image-2.7", prompt: "x", height: 1024 }),
      ValidationError,
    )

    // 7. Null optional booleans are cleanly ignored rather than crashing with ValidationError
    const withNullBools = normalizeAndValidateRequest({
      model: "nano-banana-3",
      prompt: "ok",
      google_search: null,
      google_image_search: null,
    })
    assert.equal(withNullBools.payload.google_search, undefined)

    // 8. Non-JPEG output omits output_compression on legacy GPT and MiniMax
    assert.equal(
      normalizeAndValidateRequest({ model: "gpt-image-2", prompt: "x", output_format: "png", output_compression: 80 }).payload.output_compression,
      undefined,
    )
    assert.equal(
      normalizeAndValidateRequest({ model: "minimax-h3-image", prompt: "x", output_format: "png", output_compression: 80 }).payload.output_compression,
      undefined,
    )

    // 9. Midjourney sref counts as isEdit
    const mjEdit = normalizeAndValidateRequest({
      model: "midjourney",
      prompt: "restyle",
      sref: "https://cdn.example.com/style.png",
    })
    assert.equal(mjEdit.isEdit, true)
  })

  it("validates task_id, account keys, and redacts secrets", () => {
    assert.equal(validateTaskId("task_01JXYZ_abc-123"), "task_01JXYZ_abc-123")
    assert.throws(() => validateTaskId("../balance"), ValidationError)

    assert.equal(validateAccountKey(""), "")
    assert.equal(validateAccountKey("reapi"), "reapi")
    assert.equal(validateAccountKey("reapi#work_1"), "reapi#work_1")
    assert.throws(() => validateAccountKey("other#1"), ValidationError)

    const secret = "test_secret_token_987654"
    const clean = redactSecrets(`Failed auth Bearer ${secret} key=${secret}`, [secret])
    assert.ok(!clean.includes(secret))
    assert.match(clean, /\[REDACTED\]/)
  })
})
