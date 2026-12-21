import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildOpenAIImagesResponse,
  detectMediaType,
  mapBillingToOpenAIUsage,
  mapWorkflowErrorCodeToHttpStatus,
  openAIErrorResponse,
  sanitizeBilling,
  sanitizeRetryAfterHeader,
  sniffImageMagic,
} from "../src/openai.mjs"

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_BYTES = new TextEncoder().encode("GIF89a\x01\x00\x01\x00")
const WEBP_BYTES = new TextEncoder().encode("RIFF\x10\x00\x00\x00WEBPVP8 ")
const SVG_BYTES = new TextEncoder().encode(
  '<?xml version="1.0"?><!-- c1 --><!-- c2 --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
)
const HTML_WITH_SVG_BYTES = new TextEncoder().encode(
  '<!DOCTYPE html><html><body><svg><script>alert(1)</script></svg></body></html>',
)

describe("openai response & media sniffing", () => {
  it("sniffs PNG, JPEG, GIF, WebP, and multi-comment SVG while rejecting HTML5", () => {
    assert.equal(sniffImageMagic(PNG_BYTES), "image/png")
    assert.equal(sniffImageMagic(JPEG_BYTES), "image/jpeg")
    assert.equal(sniffImageMagic(GIF_BYTES), "image/gif")
    assert.equal(sniffImageMagic(WEBP_BYTES), "image/webp")
    assert.equal(sniffImageMagic(SVG_BYTES), "image/svg+xml")
    assert.equal(sniffImageMagic(HTML_WITH_SVG_BYTES), null)

    // 40+ XML comments before <svg> should still pass in linear time
    const manyComments = new TextEncoder().encode(
      `${"<!-- comment -->\n".repeat(45)}<svg xmlns="http://www.w3.org/2000/svg"/>`,
    )
    assert.equal(sniffImageMagic(manyComments), "image/svg+xml")
  })

  it("fails closed under strict mode for non-image payloads and raster-to-SVG MIME confusion", () => {
    assert.throws(
      () => detectMediaType(HTML_WITH_SVG_BYTES, { contentType: "image/png", strict: true }),
      (err) => err.code === "invalid_upstream_media",
    )
    assert.throws(
      () => detectMediaType(SVG_BYTES, { requestedFormat: "png", strict: true }),
      (err) => err.code === "invalid_upstream_media",
    )
    assert.equal(
      detectMediaType(SVG_BYTES, { requestedFormat: "svg", strict: true }),
      "image/svg+xml",
    )
  })

  it("maps reAPI token billing (any source) and sanitizes unexpected billing keys", () => {
    const task = {
      id: "task_01abc",
      model: "gpt-image-2.6-sunburst-official",
      created_at: 1770000000000, // ms epoch -> should normalize to seconds
      usage: { credits: 145 },
      billing: {
        source: "openai_token_usage",
        credits_exact: 145.12,
        cost_usd: 0.14512,
        text_input_tokens: 120,
        image_input_tokens: 0,
        text_output_tokens: 30,
        image_output_tokens: 4160,
        internal_secret_blob: "should-be-stripped",
      },
    }
    const usage = mapBillingToOpenAIUsage(task)
    assert.equal(usage.input_tokens, 120)
    assert.equal(usage.output_tokens, 4190)
    assert.equal(usage.total_tokens, 4310)

    const cleanBilling = sanitizeBilling(task.billing)
    assert.equal(cleanBilling.internal_secret_blob, undefined)
    assert.equal(cleanBilling.cost_usd, 0.14512)

    const resp = buildOpenAIImagesResponse({
      task,
      taskId: task.id,
      items: [{ bytes: SVG_BYTES, contentType: "application/octet-stream", url: "https://cdn.example.com/a.svg" }],
      outputFormat: "svg",
      returnUrl: false,
    })
    assert.equal(resp.status, 200)
    assert.equal(resp.headers.get("x-reapi-task-id"), "task_01abc")
  })

  it("sanitizes headers and error responses", async () => {
    assert.equal(sanitizeRetryAfterHeader("30"), "30")
    assert.equal(sanitizeRetryAfterHeader("30\r\nSet-Cookie: bad=1"), "")
    assert.equal(mapWorkflowErrorCodeToHttpStatus(80006), 400)
    assert.equal(mapWorkflowErrorCodeToHttpStatus(80002), 504)
    assert.equal(mapWorkflowErrorCodeToHttpStatus(80001), 502)

    const errResp = openAIErrorResponse(401, "Failed Bearer my_secret_token_999", {
      extraHeaders: { "x-safe": "ok", "x-bad": "a\nb" },
      secrets: ["my_secret_token_999"],
    })
    assert.equal(errResp.headers.get("x-safe"), "ok")
    assert.equal(errResp.headers.get("x-bad"), null)
    const body = await errResp.json()
    assert.ok(!body.error.message.includes("my_secret_token_999"))
  })
})
