import { TASK_ID_PATTERN } from "./constants.mjs"
import { redactSecrets } from "./validate.mjs"

const FORMAT_TO_MIME = Object.freeze(
  Object.assign(Object.create(null), {
    png: "image/png",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
  }),
)

const MIME_TO_FORMAT = Object.freeze(
  Object.assign(Object.create(null), {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "image/webp": "webp",
  }),
)

const ALLOWED_BILLING_FIELDS = Object.freeze([
  "source",
  "credits_exact",
  "cost_usd",
  "credits_charged",
  "cost_usd_charged",
  "text_input_tokens",
  "text_output_tokens",
  "image_input_tokens",
  "image_output_tokens",
])

/**
 * Sniff exact image/SVG magic bytes from a downloaded payload.
 * Returns null if the bytes do not match PNG, JPEG, GIF, WebP, or a valid SVG root.
 * Explicitly rejects HTML5 documents (`<!DOCTYPE html>` / `<html`) to prevent XSS false positives.
 */
export function sniffImageMagic(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }

  // SVG preamble check (up to 16 KiB)
  const head = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.length, 16384)),
  )
  let s = head.replace(/^\uFEFF/, "").trimStart()

  // Reject HTML documents immediately (prevents `<!DOCTYPE html><svg>` false positives).
  if (/^<!DOCTYPE\s+html\b/i.test(s) || /^<html(?:\s|>|\/)/i.test(s)) {
    return null
  }

  // Iteratively strip XML comments, XML processing instructions (`<?...?>`),
  // and SVG-only DOCTYPE declarations (including optional internal DTD subset `[...]`).
  // Each iteration strictly advances `s`, guaranteeing linear termination within 16 KiB.
  while (s.length > 0) {
    const prevLen = s.length
    if (s.startsWith("<!--")) {
      const end = s.indexOf("-->")
      if (end < 0) return null
      s = s.slice(end + 3).trimStart()
    } else if (s.startsWith("<?")) {
      const end = s.indexOf("?>")
      if (end < 0) return null
      s = s.slice(end + 2).trimStart()
    } else if (/^<!DOCTYPE\s+(?:[A-Za-z_][\w.-]*:)?svg\b/i.test(s)) {
      const gt = findDoctypeEnd(s)
      if (gt < 0) return null
      s = s.slice(gt + 1).trimStart()
    }
    if (s.length >= prevLen) break
  }

  if (/^<(?:[A-Za-z_][\w.-]*:)?svg(?:\s|>|\/)/i.test(s)) {
    return "image/svg+xml"
  }
  return null
}

function findDoctypeEnd(s) {
  let inSubset = false
  let quote = ""
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === "[") {
      inSubset = true
    } else if (ch === "]" && inSubset) {
      inSubset = false
    } else if (ch === ">" && !inSubset) {
      return i
    }
  }
  return -1
}

/**
 * Inspect file magic bytes / SVG preamble first, then fall back to HTTP Content-Type,
 * URL extension, and requested output_format.
 *
 * Security checks under `strict: true`:
 * - Fails closed when downloaded bytes do not match PNG, JPEG, GIF, WebP, or SVG magic bytes.
 * - Blocks SVG responses whenever caller explicitly requested a raster format, preventing
 *   silent raster-to-SVG XSS upgrades.
 */
export function detectMediaType(
  bytes,
  { contentType = "", url = "", requestedFormat = "", strict = false } = {},
) {
  const ct = String(contentType || "")
    .split(";")[0]
    .trim()
    .toLowerCase()
  const reqFmt = String(requestedFormat || "").trim().toLowerCase()

  if (bytes instanceof Uint8Array && bytes.length > 0) {
    const sniffed = sniffImageMagic(bytes)
    if (sniffed) {
      if (strict && sniffed === "image/svg+xml" && reqFmt && reqFmt !== "svg") {
        const err = new Error(
          `Upstream returned SVG content when "${reqFmt}" was requested; blocked to prevent MIME confusion.`,
        )
        err.code = "invalid_upstream_media"
        throw err
      }
      return sniffed
    }
    if (strict) {
      const err = new Error(
        `Upstream CDN returned unrecognized non-image content (${ct || "unknown content-type"}).`,
      )
      err.code = "invalid_upstream_media"
      throw err
    }
  }

  if (ct && MIME_TO_FORMAT[ct]) {
    if (strict && ct === "image/svg+xml" && reqFmt && reqFmt !== "svg") {
      const err = new Error(
        `Upstream returned image/svg+xml when "${reqFmt}" was requested; blocked to prevent MIME confusion.`,
      )
      err.code = "invalid_upstream_media"
      throw err
    }
    return ct
  }

  if (typeof url === "string" && url) {
    try {
      const pathname = new URL(url).pathname.toLowerCase()
      if (pathname.endsWith(".svg")) {
        if (strict && reqFmt && reqFmt !== "svg") {
          const err = new Error(
            `Upstream returned .svg output when "${reqFmt}" was requested; blocked to prevent MIME confusion.`,
          )
          err.code = "invalid_upstream_media"
          throw err
        }
        return "image/svg+xml"
      }
      if (pathname.endsWith(".gif")) return "image/gif"
      if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "image/jpeg"
      if (pathname.endsWith(".webp")) return "image/webp"
      if (pathname.endsWith(".png")) return "image/png"
    } catch (err) {
      if (err?.code === "invalid_upstream_media") throw err
      // Ignore invalid URL
    }
  }

  if (reqFmt && FORMAT_TO_MIME[reqFmt]) return FORMAT_TO_MIME[reqFmt]

  return "image/png"
}

export function formatFromMediaType(mediaType, fallback = "png") {
  return MIME_TO_FORMAT[mediaType] ?? fallback
}

/**
 * Filter `task.billing` to a strict allowlist of safe primitive fields so
 * unexpected upstream fields or sensitive strings are never leaked.
 */
export function sanitizeBilling(rawBilling) {
  if (!rawBilling || typeof rawBilling !== "object" || Array.isArray(rawBilling)) {
    return null
  }
  const clean = {}
  for (const key of ALLOWED_BILLING_FIELDS) {
    const v = rawBilling[key]
    if (key === "source") {
      if (typeof v === "string" && v.length <= 64) clean.source = v
    } else if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      clean[key] = v
    }
  }
  return Object.keys(clean).length > 0 ? clean : null
}

/**
 * Map reAPI `?include=billing` exact token evidence into OpenAI Images API `usage`.
 */
export function mapBillingToOpenAIUsage(task) {
  const billing = task?.billing
  if (billing && typeof billing === "object") {
    const hasTokenFields =
      Number.isFinite(billing.text_input_tokens) ||
      Number.isFinite(billing.image_input_tokens) ||
      Number.isFinite(billing.text_output_tokens) ||
      Number.isFinite(billing.image_output_tokens)
    if (hasTokenFields) {
      const textIn = Number.isFinite(billing.text_input_tokens) ? Math.max(0, Math.trunc(billing.text_input_tokens)) : 0
      const imageIn = Number.isFinite(billing.image_input_tokens) ? Math.max(0, Math.trunc(billing.image_input_tokens)) : 0
      const textOut = Number.isFinite(billing.text_output_tokens) ? Math.max(0, Math.trunc(billing.text_output_tokens)) : 0
      const imageOut = Number.isFinite(billing.image_output_tokens) ? Math.max(0, Math.trunc(billing.image_output_tokens)) : 0
      const inputTokens = textIn + imageIn
      const outputTokens = textOut + imageOut
      return {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        input_tokens_details: {
          text_tokens: textIn,
          image_tokens: imageIn,
        },
        output_tokens_details: {
          text_tokens: textOut,
          image_tokens: imageOut,
        },
      }
    }
  }
  return undefined
}

/**
 * Convert a Uint8Array to base64 safely in both Bun and Node.
 */
export function toBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
}

function normalizeEpochSeconds(rawCreatedAt) {
  if (!Number.isFinite(rawCreatedAt) || rawCreatedAt <= 0) {
    return Math.floor(Date.now() / 1000)
  }
  return rawCreatedAt >= 1e12 ? Math.trunc(rawCreatedAt / 1000) : Math.trunc(rawCreatedAt)
}

/**
 * Build an OpenAI-compatible Images API JSON response for Magpie's `readImagesAnswer`.
 * Supports mixed items (some with `bytes` -> `b64_json`, some degraded to `url` on partial CDN failure).
 */
export function buildOpenAIImagesResponse({
  task,
  taskId = null,
  items,
  outputFormat = "png",
  returnUrl = false,
  extraHeaders = {},
}) {
  const created = normalizeEpochSeconds(task?.created_at)
  const safeTaskId =
    typeof taskId === "string" && TASK_ID_PATTERN.test(taskId)
      ? taskId
      : typeof task?.id === "string" && TASK_ID_PATTERN.test(task.id)
        ? task.id
        : null

  let detectedFormat = outputFormat
  const data = items.map((item, idx) => {
    const useUrl = returnUrl || !(item.bytes instanceof Uint8Array)
    if (useUrl) {
      const mediaType = detectMediaType(null, {
        url: item.url,
        requestedFormat: outputFormat,
      })
      if (idx === 0) detectedFormat = formatFromMediaType(mediaType, outputFormat)
      return {
        url: item.url,
        media_type: mediaType,
      }
    }
    const mediaType =
      item.mediaType ||
      detectMediaType(item.bytes, {
        contentType: item.contentType,
        url: item.url,
        requestedFormat: outputFormat,
        strict: true,
      })
    if (idx === 0) detectedFormat = formatFromMediaType(mediaType, outputFormat)
    return {
      b64_json: toBase64(item.bytes),
      media_type: mediaType,
    }
  })

  const usage = mapBillingToOpenAIUsage(task)
  const credits = Number.isFinite(task?.usage?.credits) ? task.usage.credits : null
  const body = {
    created,
    model: task?.model,
    output_format: detectedFormat,
    data,
    ...(usage ? { usage } : {}),
    reapi: {
      task_id: safeTaskId,
      credits,
      billing: sanitizeBilling(task?.billing),
    },
  }

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(safeTaskId ? { "x-reapi-task-id": safeTaskId } : {}),
      ...extraHeaders,
    },
  })
}

/**
 * Map reAPI 8xxxx async workflow failure codes to standard OpenAI-compatible HTTP statuses.
 */
export function mapWorkflowErrorCodeToHttpStatus(code) {
  switch (Number(code)) {
    case 80006: // content policy violation
    case 80007: // upstream rejected invalid input
    case 80008: // task canceled
      return 400
    case 80002: // polling timeout on reAPI worker
      return 504
    case 80001:
    case 80003:
    case 80004:
    case 80005:
    default:
      return 502
  }
}

/**
 * Sanitize optional response headers before attaching them to a Response.
 */
export function sanitizeRetryAfterHeader(raw) {
  if (typeof raw !== "string") return ""
  const s = raw.trim()
  if (!s || s.length > 64 || /[\r\n\u0000-\u001f\u007f]/.test(s)) return ""
  if (/^\d{1,6}$/.test(s)) return s
  if (/^[A-Za-z]{3},\s\d{2}\s[A-Za-z]{3}\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT$/.test(s)) return s
  return ""
}

/**
 * Build a sanitized OpenAI-format JSON error Response.
 */
export function openAIErrorResponse(
  status,
  message,
  { type = "invalid_request_error", code = null, param = null, extraHeaders = {}, secrets = [] } = {},
) {
  const safeStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
  const safeMessage = redactSecrets(String(message || "Request failed"), secrets)
  const payload = {
    error: {
      message: safeMessage,
      type,
      param,
      code,
    },
  }
  const headers = {
    "content-type": "application/json; charset=utf-8",
  }
  for (const [k, v] of Object.entries(extraHeaders || {})) {
    if (typeof v !== "string" || !v) continue
    if (/[\r\n\u0000-\u001f\u007f]/.test(v)) continue
    headers[k] = v
  }
  return new Response(JSON.stringify(payload), { status: safeStatus, headers })
}
