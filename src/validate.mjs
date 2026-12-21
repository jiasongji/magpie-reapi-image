import { lookupModelEntry } from "./catalog.mjs"
import {
  ACCOUNT_ID_PATTERN,
  API_BASE_ENV,
  DEFAULT_API_BASE,
  DEFAULT_GIF_FRAMES,
  MAX_EDGE_PIXELS,
  MAX_EXTENDED_PROMPT_CHARS,
  MAX_GIF_DURATION_MS,
  MAX_GIF_FRAMES,
  MAX_IMAGE_URLS,
  MAX_PROMPT_CHARS,
  MAX_RASTER_PIXELS,
  MAX_URL_LENGTH,
  MIN_GIF_DURATION_MS,
  MIN_GIF_FRAMES,
  MIN_RASTER_PIXELS,
  SIZE_MULTIPLE,
  TASK_ID_PATTERN,
  VALID_BACKGROUNDS,
  VALID_COMPLEXITIES,
  VALID_GPT26_OUTPUT_FORMATS,
  VALID_MODERATIONS,
  VALID_OUTPUT_FORMATS,
  VALID_QUALITIES,
  VALID_RESOLUTIONS,
  VALID_RESPONSE_FORMATS,
} from "./constants.mjs"

export class ValidationError extends Error {
  constructor(message, { status = 400, code = "invalid_request_error", param = null } = {}) {
    super(message)
    this.name = "ValidationError"
    this.status = status
    this.code = code
    this.param = param
  }
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const NUMERIC_OR_HEX_LABEL_RE = /^(?:\d+|0x[0-9a-f]+)$/i

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.goog",
  "metadata.google.internal",
  "metadata.tencentyun.com",
  "metadata.platformequinix.com",
  "metadata.packet.net",
  "metadata.azure.com",
  "metadata.nic.internal",
  "instance-data",
  "instance-data.ec2.internal",
])

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
]

const STANDARD_ASPECT_RATIOS = [
  ["1:1", 1],
  ["4:3", 4 / 3],
  ["3:4", 3 / 4],
  ["3:2", 3 / 2],
  ["2:3", 2 / 3],
  ["16:9", 16 / 9],
  ["9:16", 9 / 16],
  ["21:9", 21 / 9],
  ["9:21", 9 / 21],
  ["2:1", 2],
  ["1:2", 0.5],
  ["5:4", 5 / 4],
  ["4:5", 4 / 5],
]

/**
 * Linear-time trailing character stripper (avoids regex polynomial backtracking).
 */
export function trimTrailingChar(str, charCode) {
  let end = str.length
  while (end > 0 && str.charCodeAt(end - 1) === charCode) {
    end--
  }
  return end === str.length ? str : str.slice(0, end)
}

/**
 * Redact known secret tokens from error messages or logs so keys are never leaked.
 */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "")
  const list = Array.isArray(secrets) ? secrets : [secrets]
  for (const raw of list) {
    if (typeof raw !== "string") continue
    const token = raw.trim()
    if (token.length < 4) continue
    if (out.includes(token)) {
      out = out.split(token).join("[REDACTED]")
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]")
  return out
}

/**
 * Parse a canonical dotted-quad IPv4 string into 4 octets, or null if not IPv4.
 */
export function parseIPv4(host) {
  const parts = host.split(".")
  if (parts.length !== 4) return null
  const octets = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    if (part.length > 1 && part.startsWith("0")) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    octets.push(n)
  }
  return octets
}

/**
 * Returns true if the dotted-quad IPv4 address is non-public (private, loopback,
 * link-local, CGNAT, multicast, broadcast, documentation, benchmark, reserved).
 */
export function isNonPublicIPv4(octets) {
  const [a, b, c] = octets
  if (a === 0) return true
  if (a === 10) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 0 && c === 2) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/**
 * Parse an IPv6 literal (with or without surrounding brackets) into 16 bytes,
 * or null if invalid. Rejects any zone ID (`%...`) fail-closed.
 */
export function parseIPv6(rawHost) {
  let host = String(rawHost ?? "")
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1)
  }
  if (!host.includes(":") || host.includes("%")) return null

  const lastColon = host.lastIndexOf(":")
  const tail = host.slice(lastColon + 1)
  if (tail.includes(".")) {
    const v4Tail = parseIPv4(tail)
    if (!v4Tail) return null
    const hi = ((v4Tail[0] << 8) | v4Tail[1]).toString(16)
    const lo = ((v4Tail[2] << 8) | v4Tail[3]).toString(16)
    host = host.slice(0, lastColon + 1) + hi + ":" + lo
  }

  const dbl = host.split("::")
  if (dbl.length > 2) return null

  const parseGroups = (segment) => {
    if (!segment) return []
    const gs = segment.split(":")
    const out = []
    for (const g of gs) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null
      out.push(parseInt(g, 16))
    }
    return out
  }

  const head = parseGroups(dbl[0])
  if (!head) return null
  let words
  if (dbl.length === 1) {
    if (head.length !== 8) return null
    words = head
  } else {
    const rest = parseGroups(dbl[1])
    if (!rest) return null
    const missing = 8 - head.length - rest.length
    if (missing < 1) return null
    words = [...head, ...new Array(missing).fill(0), ...rest]
  }

  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (words[i] >> 8) & 0xff
    bytes[i * 2 + 1] = words[i] & 0xff
  }
  return bytes
}

/**
 * Strict allowlist check for public IPv6 addresses.
 */
export function isNonPublicIPv6(bytes) {
  if ((bytes[0] & 0xe0) !== 0x20) return true
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && (bytes[2] & 0xfe) === 0x00) return true
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true
  if (
    bytes[0] === 0x26 &&
    bytes[1] === 0x20 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x4f &&
    bytes[4] === 0x80 &&
    bytes[5] === 0x00
  ) {
    return true
  }
  if (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0x00) return true
  return false
}

export function isNonPublicIP(ip) {
  const s = String(ip ?? "").trim().toLowerCase()
  const v4 = parseIPv4(s)
  if (v4) return isNonPublicIPv4(v4)
  const v6 = parseIPv6(s)
  if (v6) return isNonPublicIPv6(v6)
  return true
}

export function isLoopbackHostname(rawHostname) {
  const s = String(rawHostname ?? "").trim().toLowerCase()
  if (!s || s.length > MAX_URL_LENGTH) return false
  if (s === "localhost") return true
  const v4 = parseIPv4(s)
  if (v4 && v4[0] === 127) return true
  const v6 = parseIPv6(s)
  if (v6) {
    const isV6Loopback = v6.slice(0, 15).every((b) => b === 0) && v6[15] === 1
    if (isV6Loopback) return true
  }
  return false
}

export function isNonPublicHost(rawHostname) {
  const raw = String(rawHostname ?? "").trim().toLowerCase()
  if (!raw || raw.length > MAX_URL_LENGTH) return true
  if (raw.includes("%")) return true
  if (raw.startsWith(".") || raw.includes("..")) return true

  const host = raw.endsWith(".") ? raw.slice(0, -1) : raw
  if (!host) return true
  if (BLOCKED_HOSTNAMES.has(host)) return true
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return true

  if (host.startsWith("[") || host.includes(":")) {
    const v6 = parseIPv6(host)
    return !v6 || isNonPublicIPv6(v6)
  }

  const v4 = parseIPv4(host)
  if (v4) return isNonPublicIPv4(v4)

  const labels = host.split(".")
  if (labels.length < 2) return true
  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) return true
  }
  if (NUMERIC_OR_HEX_LABEL_RE.test(labels[labels.length - 1])) return true

  return false
}

export function validateApiBaseUrl(rawUrl) {
  const input = String(rawUrl ?? DEFAULT_API_BASE).trim()
  if (!input || input.length > MAX_URL_LENGTH || CONTROL_CHARS_RE.test(input)) {
    throw new ValidationError(`Invalid reAPI base URL (${API_BASE_ENV}).`, {
      param: "baseURL",
    })
  }
  let parsed
  try {
    parsed = new URL(input)
  } catch {
    throw new ValidationError(`Invalid reAPI base URL (${API_BASE_ENV}): must be an absolute URL.`, {
      param: "baseURL",
    })
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError("reAPI base URL must not contain embedded credentials.", {
      param: "baseURL",
    })
  }
  if (parsed.search || parsed.hash) {
    throw new ValidationError("reAPI base URL must not contain a query string or fragment.", {
      param: "baseURL",
    })
  }
  if (parsed.protocol === "https:") {
    const hostLower = parsed.hostname.toLowerCase()
    if (hostLower === "api.reapi.ai") {
      if (parsed.port) {
        throw new ValidationError(
          "reAPI base URL must not specify a non-default port for api.reapi.ai.",
          { param: "baseURL" },
        )
      }
      const normPath = trimTrailingChar(parsed.pathname, 47 /* '/' */)
      if (normPath !== "/v1") {
        throw new ValidationError(
          'reAPI base URL for api.reapi.ai must use path "/v1" (https://api.reapi.ai/v1).',
          { param: "baseURL" },
        )
      }
      return "https://api.reapi.ai/v1"
    }
    if (!isLoopbackHostname(hostLower)) {
      throw new ValidationError(
        `reAPI base URL host "${parsed.hostname}" is not allowed. Only https://api.reapi.ai/v1 or loopback test servers are permitted.`,
        { param: "baseURL" },
      )
    }
    return trimTrailingChar(parsed.href, 47 /* '/' */)
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    return trimTrailingChar(parsed.href, 47 /* '/' */)
  }
  throw new ValidationError(
    "reAPI base URL must use https:// (plaintext http:// is allowed only for exact loopback test servers).",
    { param: "baseURL" },
  )
}

export function resolveApiBaseUrl(explicitBaseUrl) {
  if (explicitBaseUrl !== undefined && explicitBaseUrl !== null && String(explicitBaseUrl).trim() !== "") {
    return validateApiBaseUrl(explicitBaseUrl)
  }
  const envBase = typeof process !== "undefined" ? process.env?.[API_BASE_ENV] : undefined
  if (envBase && envBase.trim() !== "") {
    return validateApiBaseUrl(envBase)
  }
  return DEFAULT_API_BASE
}

export function validatePublicImageUrl(rawUrl, fieldName) {
  if (typeof rawUrl !== "string") {
    throw new ValidationError(`${fieldName} must be a public HTTP(S) URL string.`, {
      param: fieldName,
    })
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new ValidationError(`${fieldName} must not be empty.`, { param: fieldName })
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new ValidationError(`${fieldName} exceeds maximum length of ${MAX_URL_LENGTH} characters.`, {
      param: fieldName,
    })
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw new ValidationError(`${fieldName} contains invalid control characters.`, {
      param: fieldName,
    })
  }
  if (/^data:/i.test(trimmed)) {
    throw new ValidationError(
      `${fieldName} cannot use a data: URI/base64. reAPI requires public HTTP(S) URLs — upload to any public storage (S3/R2/OSS/COS/HTTPS) and pass the URL.`,
      { param: fieldName, code: "unsupported_data_uri" },
    )
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ValidationError(`${fieldName} is not a valid URL.`, { param: fieldName })
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ValidationError(`${fieldName} must use http:// or https://.`, {
      param: fieldName,
    })
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError(`${fieldName} must not include credentials (user:pass@).`, {
      param: fieldName,
    })
  }
  if (isNonPublicHost(parsed.hostname)) {
    throw new ValidationError(
      `${fieldName} must point to a public internet host (localhost, private network, link-local, and metadata addresses are rejected).`,
      { param: fieldName, code: "non_public_url" },
    )
  }
  return parsed.href
}

export function validateDownloadUrl(rawUrl, apiBaseUrl = DEFAULT_API_BASE) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new ValidationError("Upstream returned an empty output image URL.", {
      status: 502,
      code: "invalid_upstream_url",
    })
  }
  const trimmed = rawUrl.trim()
  if (trimmed.length > MAX_URL_LENGTH || CONTROL_CHARS_RE.test(trimmed)) {
    throw new ValidationError("Upstream output image URL is malformed or too long.", {
      status: 502,
      code: "invalid_upstream_url",
    })
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ValidationError("Upstream returned an unparseable output image URL.", {
      status: 502,
      code: "invalid_upstream_url",
    })
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError("Upstream output image URL must not contain credentials.", {
      status: 502,
      code: "invalid_upstream_url",
    })
  }

  try {
    const base = new URL(apiBaseUrl)
    if (isLoopbackHostname(base.hostname) && parsed.origin === base.origin) {
      return parsed.href
    }
  } catch {
    // Fall through to strict public HTTPS check.
  }

  if (parsed.protocol !== "https:") {
    throw new ValidationError("Upstream output image URL must use https://.", {
      status: 502,
      code: "invalid_upstream_url",
    })
  }
  if (isNonPublicHost(parsed.hostname)) {
    throw new ValidationError("Upstream output image URL points to a non-public host and was blocked.", {
      status: 502,
      code: "ssrf_blocked",
    })
  }
  return parsed.href
}

export function validateTaskId(taskId) {
  if (typeof taskId !== "string" || !TASK_ID_PATTERN.test(taskId)) {
    throw new ValidationError(
      "Invalid reAPI task_id: expected 4–128 characters matching [A-Za-z0-9_-].",
      { status: 400, param: "task_id", code: "invalid_task_id" },
    )
  }
  return taskId
}

export function validateAccountKey(account) {
  if (account === undefined || account === null) return ""
  if (typeof account !== "string") {
    throw new ValidationError(
      'Invalid account key. Expected "reapi" or "reapi#<slot>".',
      { status: 400, param: "account", code: "invalid_account" },
    )
  }
  const trimmed = account.trim()
  if (!trimmed) return ""
  if (!ACCOUNT_ID_PATTERN.test(trimmed)) {
    throw new ValidationError(
      'Invalid account key. Expected "reapi" or "reapi#<slot>".',
      { status: 400, param: "account", code: "invalid_account" },
    )
  }
  return trimmed
}

export function resolveModel(rawModel, { officialOnly = true } = {}) {
  const res = lookupModelEntry(rawModel, { officialOnly })
  if (!res.entry) {
    throw new ValidationError(res.error, { param: "model", code: res.code })
  }
  return res.entry
}

export function gifSheetGrid(frameCount) {
  const n = frameCount ?? DEFAULT_GIF_FRAMES
  if (n <= 8) return { cols: 4, rows: 2 }
  if (n === 9) return { cols: 3, rows: 3 }
  return { cols: 4, rows: 4 }
}

function tierEdgePixels(tier) {
  const t = String(tier || "").toUpperCase()
  if (t === "1K") return 1024
  if (t === "2K") return 2048
  if (t === "4K") return MAX_EDGE_PIXELS
  return 0
}

export function computeTierAspectPixels(tier, ratioW, ratioH, outputFormat = "png") {
  const edge = Math.min(MAX_EDGE_PIXELS, tierEdgePixels(tier) || 1024)
  let w = edge
  let h = (edge * ratioH) / ratioW
  if (ratioH > ratioW) {
    w = (edge * ratioW) / ratioH
    h = edge
  }
  let roundFn = Math.round
  if (outputFormat !== "gif") {
    const area = w * h
    if (area > MAX_RASTER_PIXELS) {
      const f = Math.sqrt(MAX_RASTER_PIXELS / area)
      w *= f
      h *= f
      roundFn = Math.floor
    } else if (area < MIN_RASTER_PIXELS) {
      const f = Math.sqrt(MIN_RASTER_PIXELS / area)
      w *= f
      h *= f
      roundFn = Math.ceil
    }
  }
  const snap = (v) => Math.max(SIZE_MULTIPLE, Math.min(MAX_EDGE_PIXELS, roundFn(v / SIZE_MULTIPLE) * SIZE_MULTIPLE))
  let pxW = snap(w)
  let pxH = snap(h)
  while (pxW > pxH * 3) {
    if (pxH + SIZE_MULTIPLE <= MAX_EDGE_PIXELS) pxH += SIZE_MULTIPLE
    else if (pxW > SIZE_MULTIPLE) pxW -= SIZE_MULTIPLE
    else break
  }
  while (pxH > pxW * 3) {
    if (pxW + SIZE_MULTIPLE <= MAX_EDGE_PIXELS) pxW += SIZE_MULTIPLE
    else if (pxH > SIZE_MULTIPLE) pxH -= SIZE_MULTIPLE
    else break
  }
  if (outputFormat !== "gif") {
    while (pxW * pxH > MAX_RASTER_PIXELS) {
      if (pxW >= pxH && pxW > SIZE_MULTIPLE) pxW -= SIZE_MULTIPLE
      else if (pxH > SIZE_MULTIPLE) pxH -= SIZE_MULTIPLE
      else break
    }
    while (pxW * pxH < MIN_RASTER_PIXELS) {
      if (pxW <= pxH && pxW + SIZE_MULTIPLE <= MAX_EDGE_PIXELS) pxW += SIZE_MULTIPLE
      else if (pxH + SIZE_MULTIPLE <= MAX_EDGE_PIXELS) pxH += SIZE_MULTIPLE
      else break
    }
    while (pxW > pxH * 3 && pxW > SIZE_MULTIPLE) pxW -= SIZE_MULTIPLE
    while (pxH > pxW * 3 && pxH > SIZE_MULTIPLE) pxH -= SIZE_MULTIPLE
  }
  return `${pxW}x${pxH}`
}

export function validateGpt26Size(rawSize, outputFormat, frameCount, rawResolution) {
  let tier = ""
  if (rawResolution !== undefined && rawResolution !== null && rawResolution !== "") {
    if (typeof rawResolution !== "string") {
      throw new ValidationError("resolution must be one of: auto, 1K, 2K, 4K.", {
        param: "resolution",
      })
    }
    const normRes = rawResolution.trim()
    const upperRes = normRes.toUpperCase()
    if (normRes.toLowerCase() === "auto") {
      tier = ""
    } else if (upperRes === "1K" || upperRes === "2K" || upperRes === "4K") {
      tier = upperRes
    } else {
      throw new ValidationError(`Invalid resolution "${rawResolution}". Allowed values: auto, 1K, 2K, 4K.`, {
        param: "resolution",
      })
    }
  }

  if (rawSize === undefined || rawSize === null || rawSize === "") {
    if (!tier) return undefined
    const computed = computeTierAspectPixels(tier, 1, 1, outputFormat)
    return validateGpt26Size(computed, outputFormat, frameCount)
  }

  if (typeof rawSize !== "string" || !rawSize.trim()) {
    throw new ValidationError(
      'size must be "auto", "WIDTHxHEIGHT" (e.g. "1024x1024", "3840x2160"), an aspect ratio ("16:9"), or a tier ("1K", "2K", "4K").',
      { param: "size" },
    )
  }
  const trimmed = rawSize.trim()
  if (trimmed.toLowerCase() === "auto") {
    if (tier) {
      const computed = computeTierAspectPixels(tier, 1, 1, outputFormat)
      return validateGpt26Size(computed, outputFormat, frameCount)
    }
    if (outputFormat === "gif") {
      const { cols, rows } = gifSheetGrid(frameCount)
      if (512 * cols > MAX_EDGE_PIXELS || 512 * rows > MAX_EDGE_PIXELS) {
        throw new ValidationError(
          `GIF size "auto" (512x512 default) with ${frameCount ?? DEFAULT_GIF_FRAMES} frames exceeds the ${MAX_EDGE_PIXELS}px sheet limit.`,
          { param: "size" },
        )
      }
    }
    return "auto"
  }

  const upperSize = trimmed.toUpperCase()
  if (upperSize === "1K" || upperSize === "2K" || upperSize === "4K") {
    const effectiveTier = tier || upperSize
    const computed = computeTierAspectPixels(effectiveTier, 1, 1, outputFormat)
    return validateGpt26Size(computed, outputFormat, frameCount)
  }

  const ratioMatch = /^(\d{1,3})\s*:\s*(\d{1,3})$/.exec(trimmed)
  if (ratioMatch) {
    const rw = Number(ratioMatch[1])
    const rh = Number(ratioMatch[2])
    if (!Number.isInteger(rw) || !Number.isInteger(rh) || rw <= 0 || rh <= 0) {
      throw new ValidationError(`Invalid aspect ratio "${rawSize}".`, { param: "size" })
    }
    if (rw > rh * 3 || rh > rw * 3) {
      throw new ValidationError(`Invalid size "${rawSize}": aspect ratio must be between 1:3 and 3:1.`, {
        param: "size",
      })
    }
    if (outputFormat === "gif" && !tier) {
      let gw = 512
      let gh = Math.round((512 * rh) / rw / SIZE_MULTIPLE) * SIZE_MULTIPLE
      if (rh > rw) {
        gh = 512
        gw = Math.round((512 * rw) / rh / SIZE_MULTIPLE) * SIZE_MULTIPLE
      }
      gw = Math.max(SIZE_MULTIPLE, gw)
      gh = Math.max(SIZE_MULTIPLE, gh)
      while (gw > gh * 3) gh += SIZE_MULTIPLE
      while (gh > gw * 3) gw += SIZE_MULTIPLE
      return validateGpt26Size(`${gw}x${gh}`, outputFormat, frameCount)
    }
    const effectiveTier = tier || "1K"
    const computed = computeTierAspectPixels(effectiveTier, rw, rh, outputFormat)
    return validateGpt26Size(computed, outputFormat, frameCount)
  }

  const match = /^(\d{1,5})x(\d{1,5})$/i.exec(trimmed)
  if (!match) {
    throw new ValidationError(
      `Invalid size "${rawSize}". Expected "auto", "WIDTHxHEIGHT" (e.g. "1024x1024", "3840x2160"), aspect ratio ("16:9"), or tier ("1K"|"2K"|"4K").`,
      { param: "size" },
    )
  }
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new ValidationError(`Invalid size "${rawSize}": width and height must be positive integers.`, {
      param: "size",
    })
  }
  if (w % SIZE_MULTIPLE !== 0 || h % SIZE_MULTIPLE !== 0) {
    throw new ValidationError(
      `Invalid size "${w}x${h}": both width and height must be divisible by ${SIZE_MULTIPLE}.`,
      { param: "size" },
    )
  }
  if (w > MAX_EDGE_PIXELS || h > MAX_EDGE_PIXELS) {
    throw new ValidationError(
      `Invalid size "${w}x${h}": neither edge may exceed ${MAX_EDGE_PIXELS} pixels.`,
      { param: "size" },
    )
  }
  if (w > h * 3 || h > w * 3) {
    throw new ValidationError(
      `Invalid size "${w}x${h}": aspect ratio must be between 1:3 and 3:1.`,
      { param: "size" },
    )
  }

  if (outputFormat === "gif") {
    const frames = frameCount ?? DEFAULT_GIF_FRAMES
    const { cols, rows } = gifSheetGrid(frames)
    const sheetW = w * cols
    const sheetH = h * rows
    if (sheetW > MAX_EDGE_PIXELS || sheetH > MAX_EDGE_PIXELS) {
      throw new ValidationError(
        `Invalid GIF size "${w}x${h}" with ${frames} frames: laid out on a ${cols}x${rows} sheet (${sheetW}x${sheetH}), which exceeds the ${MAX_EDGE_PIXELS}px per-edge limit.`,
        { param: "size" },
      )
    }
  } else {
    const pixels = w * h
    if (pixels < MIN_RASTER_PIXELS || pixels > MAX_RASTER_PIXELS) {
      throw new ValidationError(
        `Invalid size "${w}x${h}": total pixels (${pixels.toLocaleString("en-US")}) must be between ${MIN_RASTER_PIXELS.toLocaleString("en-US")} and ${MAX_RASTER_PIXELS.toLocaleString("en-US")} for ${outputFormat}.`,
        { param: "size" },
      )
    }
  }
  return `${w}x${h}`
}

/**
 * Closest standard aspect ratio & resolution tier helper for non-GPT-2.6 models
 * when callers send OpenAI pixel dimensions (e.g. `1536x1024` -> `3:2`, `1k`).
 */
export function pixelsToAspectAndTier(w, h, allowedRatios = null) {
  const ratio = w / h
  const pool = allowedRatios
    ? STANDARD_ASPECT_RATIOS.filter(([label]) => allowedRatios.includes(label))
    : STANDARD_ASPECT_RATIOS
  let best = pool[0]?.[0] || "1:1"
  let bestDiff = Infinity
  for (const [label, r] of pool) {
    const diff = Math.abs(Math.log(ratio / r))
    if (diff < bestDiff) {
      bestDiff = diff
      best = label
    }
  }
  const maxEdge = Math.max(w, h)
  const tier = maxEdge >= 3000 ? "4k" : maxEdge >= 1600 ? "2k" : "1k"
  return { aspectRatio: best, tier }
}

function parseSizeHint(rawSize) {
  if (rawSize === undefined || rawSize === null || rawSize === "") return null
  if (typeof rawSize !== "string" || !rawSize.trim()) {
    throw new ValidationError("size must be a non-empty string.", { param: "size" })
  }
  const s = rawSize.trim()
  if (s.toLowerCase() === "auto") return { kind: "auto", raw: "auto" }
  const px = /^(\d{1,5})x(\d{1,5})$/i.exec(s)
  if (px) {
    const w = Number(px[1])
    const h = Number(px[2])
    if (w <= 0 || h <= 0 || w > 16384 || h > 16384) {
      throw new ValidationError(`Invalid pixel size "${rawSize}".`, { param: "size" })
    }
    return { kind: "pixels", w, h, raw: `${w}x${h}` }
  }
  const ratio = /^(\d{1,3}(?:\.\d+)?)\s*:\s*(\d{1,3}(?:\.\d+)?)$/.exec(s)
  if (ratio) {
    const rw = Number(ratio[1])
    const rh = Number(ratio[2])
    if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0 || rw / rh < 0.1 || rw / rh > 10) {
      throw new ValidationError(
        `Invalid aspect ratio "${rawSize}". Width and height ratios must be positive numbers between 1:10 and 10:1.`,
        { param: "size" },
      )
    }
    return { kind: "ratio", raw: `${ratio[1]}:${ratio[2]}` }
  }
  if (VALID_RESOLUTIONS.has(s.toLowerCase())) {
    return { kind: "tier", raw: s }
  }
  throw new ValidationError(
    `Invalid size "${rawSize}". Expected "auto", "WIDTHxHEIGHT", aspect ratio ("16:9"), or resolution tier ("1K"/"2K"/"4K").`,
    { param: "size" },
  )
}

function extractUrlList(raw, fieldName, maxItems = MAX_IMAGE_URLS) {
  if (raw === undefined || raw === null) return []
  const out = []
  const stack = [{ value: raw, path: fieldName, depth: 0 }]
  const MAX_DEPTH = 3

  while (stack.length > 0) {
    const { value, path, depth } = stack.pop()
    if (depth > MAX_DEPTH) {
      throw new ValidationError(`${path} is nested too deeply.`, { param: fieldName })
    }
    if (typeof value === "string") {
      if (out.length >= maxItems) {
        throw new ValidationError(
          `Too many entries in ${fieldName}: at most ${maxItems} allowed.`,
          { param: fieldName },
        )
      }
      out.push(value)
      continue
    }
    if (Array.isArray(value)) {
      if (value.length > maxItems * 2) {
        throw new ValidationError(
          `Too many entries in ${fieldName}: at most ${maxItems} allowed.`,
          { param: fieldName },
        )
      }
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push({ value: value[i], path: `${path}[${i}]`, depth: depth + 1 })
      }
      continue
    }
    if (value && typeof value === "object") {
      if (typeof value.url === "string") {
        stack.push({ value: value.url, path: `${path}.url`, depth: depth + 1 })
        continue
      }
      if (typeof value.image_url === "string") {
        stack.push({ value: value.image_url, path: `${path}.image_url`, depth: depth + 1 })
        continue
      }
      if (
        value.image_url &&
        typeof value.image_url === "object" &&
        typeof value.image_url.url === "string"
      ) {
        stack.push({ value: value.image_url.url, path: `${path}.image_url.url`, depth: depth + 1 })
        continue
      }
    }
    throw new ValidationError(
      `${path} must be a public HTTP(S) URL string or an array of public HTTP(S) URL strings.`,
      { param: fieldName },
    )
  }

  return out
}

function validateEnum(value, allowedSet, fieldName, hint = "") {
  if (typeof value !== "string") {
    throw new ValidationError(
      `${fieldName} must be one of: ${[...allowedSet].join(", ")}.${hint}`,
      { param: fieldName },
    )
  }
  const v = value.trim().toLowerCase()
  if (!allowedSet.has(v)) {
    throw new ValidationError(
      `Invalid ${fieldName} "${value}". Allowed values: ${[...allowedSet].join(", ")}.${hint}`,
      { param: fieldName },
    )
  }
  return v
}

function validateIntRange(value, min, max, fieldName) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${fieldName} must be an integer between ${min} and ${max}.`, {
      param: fieldName,
    })
  }
  return value
}

function validateBool(value, fieldName) {
  if (typeof value !== "boolean") {
    throw new ValidationError(`${fieldName} must be a boolean.`, { param: fieldName })
  }
  return value
}

function validateAspectRatioString(raw, fieldName = "aspect_ratio") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ValidationError(`${fieldName} must be a non-empty string (e.g. "16:9", "1:1", "auto").`, {
      param: fieldName,
    })
  }
  const s = raw.trim()
  if (s.toLowerCase() === "auto") return "auto"
  const m = /^(\d{1,3}(?:\.\d+)?):(\d{1,3}(?:\.\d+)?)$/.exec(s)
  if (m) {
    const rw = Number(m[1])
    const rh = Number(m[2])
    if (Number.isFinite(rw) && Number.isFinite(rh) && rw > 0 && rh > 0 && rw / rh >= 0.1 && rw / rh <= 10) {
      return s
    }
  }
  throw new ValidationError(`Invalid ${fieldName} "${raw}". Expected "auto" or positive "W:H" between 1:10 and 10:1 (e.g. "16:9").`, {
    param: fieldName,
  })
}

function normalizeResolutionForFamily(rawRes, family) {
  if (rawRes === undefined || rawRes === null || rawRes === "") return undefined
  if (typeof rawRes !== "string" || !rawRes.trim()) {
    throw new ValidationError("resolution must be a string.", { param: "resolution" })
  }
  const lower = rawRes.trim().toLowerCase()
  if (!VALID_RESOLUTIONS.has(lower)) {
    throw new ValidationError(
      `Invalid resolution "${rawRes}". Allowed values: ${[...VALID_RESOLUTIONS].join(", ")}.`,
      { param: "resolution" },
    )
  }
  if (family === "minimax-image") {
    if (lower !== "1k" && lower !== "2k" && lower !== "4k") {
      throw new ValidationError(
        `Invalid resolution "${rawRes}" for MiniMax H3 Image. Allowed values: 1K, 2K, 4K.`,
        { param: "resolution" },
      )
    }
    return lower.toUpperCase()
  }
  if (family === "muse") {
    if (lower === "4k" || lower === "4mp") return "4MP"
    if (lower === "auto") return "auto"
    return lower.toUpperCase()
  }
  // Normalize casing to match each reAPI family's live schema expectations.
  if (family === "qwen-wan" || family === "mai-image" || family === "seedream") {
    if (lower === "auto") return "auto"
    return lower.toUpperCase() // 1K, 2K, 4K
  }
  return lower // 0.5k, 768sq, 1k, 1.5k, 2k, 4k, 8k, quality, auto
}

/**
 * Validate and normalize an incoming OpenAI / MCP image request into a strict,
 * family-adapted reAPI payload.
 */
export function normalizeAndValidateRequest(
  rawBody,
  { officialOnly = true, defaultModerationLow = false } = {},
) {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ValidationError("Request body must be a JSON object.")
  }

  // Reject commonly misspelled edit/format keys so HTTP callers never silently downgrade
  // an image-to-image edit into a paid text-to-image request.
  for (const [badKey, hint] of [
    ["image_url", 'Use "image_urls" (array of public HTTP(S) URLs) instead of "image_url".'],
    ["reference_image", 'Use "image_urls" (array of public HTTP(S) URLs) instead of "reference_image".'],
    ["reference_images", 'Use "image_urls" (array of public HTTP(S) URLs) instead of "reference_images".'],
    ["input_image", 'Use "image_urls" (array of public HTTP(S) URLs) instead of "input_image".'],
    ["input_images", 'Use "image_urls" (array of public HTTP(S) URLs) instead of "input_images".'],
    ["format", 'Use "output_format" instead of "format".'],
  ]) {
    if (rawBody[badKey] !== undefined && rawBody[badKey] !== null) {
      throw new ValidationError(`Unsupported parameter "${badKey}". ${hint}`, { param: badKey })
    }
  }

  const entry = resolveModel(rawBody.model, { officialOnly })
  const family = entry.family

  if (typeof rawBody.prompt !== "string") {
    throw new ValidationError("prompt is required and must be a string.", { param: "prompt" })
  }
  const prompt = rawBody.prompt.trim()
  if (!prompt) {
    throw new ValidationError("prompt must not be empty.", { param: "prompt" })
  }
  const maxPrompt = family === "kling-image" ? MAX_EXTENDED_PROMPT_CHARS : MAX_PROMPT_CHARS
  const promptCodePoints = prompt.length <= maxPrompt ? prompt.length : Array.from(prompt).length
  if (promptCodePoints > maxPrompt) {
    throw new ValidationError(
      `prompt exceeds maximum length of ${maxPrompt.toLocaleString("en-US")} characters (got ${promptCodePoints.toLocaleString("en-US")}).`,
      { param: "prompt" },
    )
  }

  // Response format (OpenAI caller preference; not sent upstream)
  let responseFormat = null
  if (rawBody.response_format !== undefined && rawBody.response_format !== null && rawBody.response_format !== "") {
    responseFormat = validateEnum(rawBody.response_format, VALID_RESPONSE_FORMATS, "response_format")
  }

  // Reference image URLs: explicit empty arrays MUST fail (never silently downgrade edit -> text-to-image).
  const hasReapiImageUrls = rawBody.image_urls !== undefined && rawBody.image_urls !== null
  const hasOpenAIImage =
    (rawBody.image !== undefined && rawBody.image !== null) ||
    (rawBody.images !== undefined && rawBody.images !== null)
  if (hasReapiImageUrls && hasOpenAIImage) {
    throw new ValidationError(
      "Provide reference image URLs using either image_urls or image/images, not both.",
      { param: "image_urls" },
    )
  }

  const maxRefs = entry.maxRefImages
  let imageUrls = []
  if (hasReapiImageUrls) {
    if (!Array.isArray(rawBody.image_urls)) {
      throw new ValidationError("image_urls must be an array of public HTTP(S) image URLs.", {
        param: "image_urls",
      })
    }
    if (rawBody.image_urls.length === 0) {
      throw new ValidationError(
        "image_urls must contain at least 1 public HTTP(S) URL (received empty array; omit image_urls for text-to-image).",
        { param: "image_urls" },
      )
    }
    if (maxRefs === 0) {
      throw new ValidationError(
        `Model "${entry.wireId}" does not support reference image editing (image_urls).`,
        { param: "image_urls" },
      )
    }
    if (rawBody.image_urls.length > maxRefs) {
      throw new ValidationError(
        `Model "${entry.wireId}" accepts at most ${maxRefs} reference images (got ${rawBody.image_urls.length}).`,
        { param: "image_urls" },
      )
    }
    imageUrls = rawBody.image_urls.map((u, i) => validatePublicImageUrl(u, `image_urls[${i}]`))
  } else if (hasOpenAIImage) {
    const cap = Math.max(1, maxRefs || MAX_IMAGE_URLS)
    const rawList = []
    if (rawBody.image !== undefined && rawBody.image !== null) {
      for (const u of extractUrlList(rawBody.image, "image", cap)) rawList.push(u)
    }
    if (rawBody.images !== undefined && rawBody.images !== null) {
      for (const u of extractUrlList(rawBody.images, "images", cap)) rawList.push(u)
    }
    if (rawList.length === 0) {
      throw new ValidationError(
        "image/images must contain at least 1 public HTTP(S) URL (omit for text-to-image).",
        { param: "image_urls" },
      )
    }
    if (maxRefs === 0) {
      throw new ValidationError(
        `Model "${entry.wireId}" does not support reference image editing (image_urls).`,
        { param: "image_urls" },
      )
    }
    if (rawList.length > maxRefs) {
      throw new ValidationError(
        `Model "${entry.wireId}" accepts at most ${maxRefs} reference images (got ${rawList.length}).`,
        { param: "image_urls" },
      )
    }
    imageUrls = rawList.map((u, i) => validatePublicImageUrl(u, `image_urls[${i}]`))
  }

  // Mask URL
  const hasMaskUrl = rawBody.mask_url !== undefined && rawBody.mask_url !== null
  const hasMask = rawBody.mask !== undefined && rawBody.mask !== null
  if (hasMaskUrl && hasMask) {
    throw new ValidationError("Provide either mask_url or mask, not both.", { param: "mask_url" })
  }
  let maskUrl
  if (hasMaskUrl) {
    if (!entry.supportsMask) {
      throw new ValidationError(`Model "${entry.wireId}" does not support mask_url.`, { param: "mask_url" })
    }
    maskUrl = validatePublicImageUrl(rawBody.mask_url, "mask_url")
  } else if (hasMask) {
    if (!entry.supportsMask) {
      throw new ValidationError(`Model "${entry.wireId}" does not support mask.`, { param: "mask_url" })
    }
    const list = extractUrlList(rawBody.mask, "mask", 1)
    if (list.length === 0) {
      throw new ValidationError("mask must be a non-empty public HTTP(S) PNG URL.", { param: "mask_url" })
    }
    maskUrl = validatePublicImageUrl(list[0], "mask_url")
  }

  // Markup URL (GPT Image 2.6 only)
  const hasMarkupUrl = rawBody.markup_url !== undefined && rawBody.markup_url !== null
  const hasMarkup = rawBody.markup !== undefined && rawBody.markup !== null
  if (hasMarkupUrl && hasMarkup) {
    throw new ValidationError("Provide either markup_url or markup, not both.", { param: "markup_url" })
  }
  let markupUrl
  if (hasMarkupUrl) {
    if (!entry.supportsMarkup) {
      throw new ValidationError(`Model "${entry.wireId}" does not support markup_url.`, { param: "markup_url" })
    }
    markupUrl = validatePublicImageUrl(rawBody.markup_url, "markup_url")
  } else if (hasMarkup) {
    if (!entry.supportsMarkup) {
      throw new ValidationError(`Model "${entry.wireId}" does not support markup.`, { param: "markup_url" })
    }
    const list = extractUrlList(rawBody.markup, "markup", 1)
    if (list.length === 0) {
      throw new ValidationError("markup must be a non-empty public HTTP(S) PNG URL.", { param: "markup_url" })
    }
    markupUrl = validatePublicImageUrl(list[0], "markup_url")
  }

  if (maskUrl && markupUrl) {
    throw new ValidationError("mask_url and markup_url cannot be combined in the same request.", {
      param: "markup_url",
    })
  }
  if ((maskUrl || markupUrl) && imageUrls.length === 0 && family !== "midjourney") {
    throw new ValidationError(
      `${maskUrl ? "mask_url" : "markup_url"} requires at least one entry in image_urls.`,
      { param: maskUrl ? "mask_url" : "markup_url" },
    )
  }

  // Track every outbound reference URL so `submitImageTask` can pre-flight DNS-verify all of them.
  const referenceUrls = []
  imageUrls.forEach((url, idx) => referenceUrls.push({ url, field: `image_urls[${idx}]` }))
  if (maskUrl) referenceUrls.push({ url: maskUrl, field: "mask_url" })
  if (markupUrl) referenceUrls.push({ url: markupUrl, field: "markup_url" })

  // ── Family 1: OpenAI GPT Image 2.6 (Strict full-feature validator) ──
  if (family === "gpt-image-2.6") {
    let outputFormat = "png"
    let hasExplicitFormat = false
    if (rawBody.output_format !== undefined && rawBody.output_format !== null && rawBody.output_format !== "") {
      const rawFmt = typeof rawBody.output_format === "string" ? rawBody.output_format.trim().toLowerCase() : ""
      const hint =
        rawFmt === "jpg"
          ? ' Use "jpeg" instead of "jpg".'
          : rawFmt === "webp"
            ? " Note: GPT Image 2.6 outputs png, jpeg, gif, or svg (not webp)."
            : ""
      outputFormat = validateEnum(rawBody.output_format, VALID_GPT26_OUTPUT_FORMATS, "output_format", hint)
      hasExplicitFormat = true
    }

    let quality
    if (rawBody.quality !== undefined && rawBody.quality !== null && rawBody.quality !== "") {
      quality = validateEnum(rawBody.quality, VALID_QUALITIES, "quality")
    }
    let complexity
    if (rawBody.complexity !== undefined && rawBody.complexity !== null && rawBody.complexity !== "") {
      complexity = validateEnum(rawBody.complexity, VALID_COMPLEXITIES, "complexity")
    }
    let background
    if (rawBody.background !== undefined && rawBody.background !== null && rawBody.background !== "") {
      background = validateEnum(rawBody.background, VALID_BACKGROUNDS, "background")
    }
    if (background === "transparent" && outputFormat === "jpeg") {
      throw new ValidationError(
        'background: "transparent" cannot be combined with output_format: "jpeg". Use png, gif, or svg.',
        { param: "background" },
      )
    }

    let n = 1
    let hasExplicitN = false
    if (rawBody.n !== undefined && rawBody.n !== null) {
      n = validateIntRange(rawBody.n, 1, entry.maxN, "n")
      hasExplicitN = true
    }
    if (outputFormat === "svg" && n !== 1) {
      throw new ValidationError('output_format: "svg" returns one file per request: n must be 1.', {
        param: "n",
      })
    }

    let frameCount
    if (rawBody.frame_count !== undefined && rawBody.frame_count !== null) {
      if (outputFormat !== "gif") {
        throw new ValidationError('frame_count requires output_format: "gif".', { param: "frame_count" })
      }
      frameCount = validateIntRange(rawBody.frame_count, MIN_GIF_FRAMES, MAX_GIF_FRAMES, "frame_count")
    }
    let frameDurationMs
    if (rawBody.frame_duration_ms !== undefined && rawBody.frame_duration_ms !== null) {
      if (outputFormat !== "gif") {
        throw new ValidationError('frame_duration_ms requires output_format: "gif".', {
          param: "frame_duration_ms",
        })
      }
      frameDurationMs = validateIntRange(
        rawBody.frame_duration_ms,
        MIN_GIF_DURATION_MS,
        MAX_GIF_DURATION_MS,
        "frame_duration_ms",
      )
    }

    let outputCompression
    if (rawBody.output_compression !== undefined && rawBody.output_compression !== null) {
      outputCompression = validateIntRange(rawBody.output_compression, 0, 100, "output_compression")
    }

    let moderation
    if (rawBody.moderation !== undefined && rawBody.moderation !== null && rawBody.moderation !== "") {
      moderation = validateEnum(rawBody.moderation, VALID_MODERATIONS, "moderation")
    } else if (defaultModerationLow) {
      moderation = "low"
    }

    const sizeInput = rawBody.size ?? rawBody.aspect_ratio
    const size = validateGpt26Size(sizeInput, outputFormat, frameCount, rawBody.resolution)

    if ((outputFormat === "gif" || outputFormat === "svg") && (imageUrls.length > 0 || maskUrl || markupUrl)) {
      throw new ValidationError(
        `output_format: "${outputFormat}" is for new generations only and cannot be combined with image_urls, mask_url, or markup_url.`,
        { param: "output_format" },
      )
    }

    const payload = { model: entry.wireId, prompt }
    if (imageUrls.length > 0) payload.image_urls = imageUrls
    if (maskUrl) payload.mask_url = maskUrl
    if (markupUrl) payload.markup_url = markupUrl
    if (size !== undefined) payload.size = size
    if (quality !== undefined) payload.quality = quality
    if (complexity !== undefined) payload.complexity = complexity
    if (background !== undefined) payload.background = background
    if (hasExplicitFormat) payload.output_format = outputFormat
    if (outputCompression !== undefined && outputFormat === "jpeg") payload.output_compression = outputCompression
    if (frameCount !== undefined) payload.frame_count = frameCount
    if (frameDurationMs !== undefined) payload.frame_duration_ms = frameDurationMs
    if (hasExplicitN) payload.n = n
    if (moderation !== undefined) payload.moderation = moderation

    return {
      payload,
      entry,
      upstreamModel: entry.wireId,
      requestedModel: String(rawBody.model).trim(),
      outputFormat,
      responseFormat,
      isEdit: imageUrls.length > 0,
      referenceUrls,
    }
  }

  // ── Non-GPT-2.6 families (strictly reject GPT-2.6-only GIF controls) ──
  if (rawBody.frame_count !== undefined && rawBody.frame_count !== null) {
    throw new ValidationError(`frame_count is only supported by GPT Image 2.6 models.`, { param: "frame_count" })
  }
  if (rawBody.frame_duration_ms !== undefined && rawBody.frame_duration_ms !== null) {
    throw new ValidationError(`frame_duration_ms is only supported by GPT Image 2.6 models.`, {
      param: "frame_duration_ms",
    })
  }

  let outputFormat = "png"
  let hasExplicitFormat = false
  if (rawBody.output_format !== undefined && rawBody.output_format !== null && rawBody.output_format !== "") {
    const rawFmt = typeof rawBody.output_format === "string" ? rawBody.output_format.trim().toLowerCase() : ""
    const normFmt = rawFmt === "jpg" ? "jpeg" : rawFmt
    outputFormat = validateEnum(normFmt, VALID_OUTPUT_FORMATS, "output_format")
    if (outputFormat === "gif") {
      throw new ValidationError(`output_format: "gif" is only supported by GPT Image 2.6 models.`, {
        param: "output_format",
      })
    }
    if (outputFormat === "svg" && !entry.supportsSvg) {
      throw new ValidationError(`Model "${entry.wireId}" does not support SVG output.`, {
        param: "output_format",
      })
    }
    hasExplicitFormat = true
  }

  let n = 1
  let hasExplicitN = false
  if (rawBody.n !== undefined && rawBody.n !== null) {
    n = validateIntRange(rawBody.n, 1, entry.maxN, "n")
    hasExplicitN = true
  }

  const sizeHint = parseSizeHint(rawBody.size)
  const explicitAspect =
    rawBody.aspect_ratio !== undefined && rawBody.aspect_ratio !== null && rawBody.aspect_ratio !== ""
      ? validateAspectRatioString(rawBody.aspect_ratio, "aspect_ratio")
      : undefined
  const explicitRes = normalizeResolutionForFamily(rawBody.resolution, family)

  const payload = { model: entry.wireId }

  // Attach prompt & reference images using each family's exact wire schema.
  if (family === "kling-image") {
    const contents = [{ type: "prompt", text: prompt }]
    for (const url of imageUrls) {
      contents.push({ type: "image", url })
    }
    payload.contents = contents
    const settings = {}
    if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h, [
        "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9",
      ])
      settings.aspect_ratio = explicitAspect || aspectRatio
      settings.resolution = explicitRes || tier
    } else {
      if (explicitRes) settings.resolution = explicitRes
      else if (sizeHint?.kind === "tier") settings.resolution = sizeHint.raw.toLowerCase()
      if (explicitAspect) settings.aspect_ratio = explicitAspect
      else if (sizeHint?.kind === "ratio") settings.aspect_ratio = sizeHint.raw
    }
    if (hasExplicitN) settings.n = n
    if (rawBody.watermark !== undefined && rawBody.watermark !== null) {
      settings.watermark = validateBool(rawBody.watermark, "watermark")
    }
    if (Object.keys(settings).length > 0) payload.settings = settings
  } else {
    payload.prompt = prompt
    if (imageUrls.length > 0 && entry.refField) {
      payload[entry.refField] = imageUrls
    }
    if (maskUrl) payload.mask_url = maskUrl
  }

  if (family === "gpt-image-legacy") {
    if (sizeHint) payload.size = sizeHint.raw
    else if (explicitAspect && explicitAspect !== "auto") payload.size = explicitAspect
    else if (explicitRes) payload.size = explicitRes
    if (rawBody.quality !== undefined && rawBody.quality !== null && rawBody.quality !== "") {
      payload.quality = validateEnum(rawBody.quality, VALID_QUALITIES, "quality")
    }
    if (rawBody.background !== undefined && rawBody.background !== null && rawBody.background !== "") {
      payload.background = validateEnum(rawBody.background, VALID_BACKGROUNDS, "background")
    }
    if (hasExplicitFormat) payload.output_format = outputFormat
    if (rawBody.output_compression !== undefined && rawBody.output_compression !== null) {
      const comp = validateIntRange(rawBody.output_compression, 0, 100, "output_compression")
      if (outputFormat === "jpeg") payload.output_compression = comp
    }
    if (hasExplicitN) payload.n = n
    if (rawBody.moderation !== undefined && rawBody.moderation !== null && rawBody.moderation !== "") {
      payload.moderation = validateEnum(rawBody.moderation, VALID_MODERATIONS, "moderation")
    } else if (defaultModerationLow) {
      payload.moderation = "low"
    }
  } else if (family === "nano-banana") {
    if (explicitAspect) {
      payload.aspect_ratio = explicitAspect
    } else if (sizeHint?.kind === "ratio" || sizeHint?.kind === "auto") {
      payload.aspect_ratio = sizeHint.raw
    } else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h)
      payload.aspect_ratio = aspectRatio
      if (!explicitRes) payload.resolution = tier
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toLowerCase()
    if (rawBody.background !== undefined && rawBody.background !== null && rawBody.background !== "") {
      payload.background = validateEnum(rawBody.background, VALID_BACKGROUNDS, "background")
    }
    if (rawBody.task !== undefined && rawBody.task !== null && rawBody.task !== "") {
      const taskVal = validateEnum(rawBody.task, new Set(["generate", "upscale", "svg_layering"]), "task")
      if (taskVal === "svg_layering" && !entry.supportsSvg) {
        throw new ValidationError(`Model "${entry.wireId}" does not support task: "svg_layering".`, {
          param: "task",
        })
      }
      payload.task = taskVal
      if (taskVal === "svg_layering") outputFormat = "svg"
    } else if (hasExplicitFormat && outputFormat === "svg") {
      payload.task = "svg_layering"
    } else if (hasExplicitFormat && (outputFormat === "png" || outputFormat === "jpeg")) {
      payload.output_format = outputFormat
    }
    if (rawBody.thinking_level !== undefined && rawBody.thinking_level !== null && rawBody.thinking_level !== "") {
      if (!entry.supportsThinking) {
        throw new ValidationError(`Model "${entry.wireId}" does not support thinking_level.`, {
          param: "thinking_level",
        })
      }
      payload.thinking_level = validateEnum(
        rawBody.thinking_level,
        new Set(["minimal", "medium", "high"]),
        "thinking_level",
      )
    }
    if (rawBody.google_search !== undefined && rawBody.google_search !== null) {
      payload.google_search = validateBool(rawBody.google_search, "google_search")
    }
    if (rawBody.google_image_search !== undefined && rawBody.google_image_search !== null) {
      payload.google_image_search = validateBool(rawBody.google_image_search, "google_image_search")
    }
  } else if (family === "gemini-image") {
    if (explicitAspect && explicitAspect !== "auto") {
      payload.size = explicitAspect
    } else if (sizeHint?.kind === "ratio") {
      payload.size = sizeHint.raw
    } else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h)
      payload.size = aspectRatio
      if (!explicitRes) payload.resolution = tier
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toLowerCase()
    if (hasExplicitN) payload.n = n
    if (rawBody.google_search !== undefined && rawBody.google_search !== null) {
      payload.google_search = validateBool(rawBody.google_search, "google_search")
    }
    if (rawBody.google_image_search !== undefined && rawBody.google_image_search !== null) {
      payload.google_image_search = validateBool(rawBody.google_image_search, "google_image_search")
    }
  } else if (family === "grok-image") {
    const isOfficial = entry.channel === "official"
    if (isOfficial) {
      if (explicitAspect) payload.aspect_ratio = explicitAspect
      else if (sizeHint?.kind === "ratio" || sizeHint?.kind === "auto") payload.aspect_ratio = sizeHint.raw
      else if (sizeHint?.kind === "pixels") {
        const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h)
        payload.aspect_ratio = aspectRatio
        if (!explicitRes) payload.resolution = tier
      }
      if (explicitRes) payload.resolution = explicitRes
      else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toLowerCase()
      if (rawBody.quality !== undefined && rawBody.quality !== null && rawBody.quality !== "") {
        payload.quality = validateEnum(rawBody.quality, new Set(["low", "medium"]), "quality")
      }
    } else {
      if (explicitAspect && explicitAspect !== "auto") payload.size = explicitAspect
      else if (sizeHint?.kind === "ratio") payload.size = sizeHint.raw
      else if (sizeHint?.kind === "pixels") {
        const { aspectRatio } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h, [
          "1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9",
        ])
        payload.size = aspectRatio
      }
    }
    if (hasExplicitN) payload.n = n
  } else if (family === "seedream") {
    if (sizeHint && explicitRes && sizeHint.kind !== "auto" && sizeHint.raw.toUpperCase() !== explicitRes) {
      throw new ValidationError(
        `Seedream accepts a single size field; pass either size ("${sizeHint.raw}") or resolution ("${explicitRes}"), not both.`,
        { param: "resolution" },
      )
    }
    if (sizeHint) {
      payload.size = sizeHint.kind === "tier" ? sizeHint.raw.toUpperCase() : sizeHint.raw
    } else if (explicitRes) {
      payload.size = explicitRes
    } else if (explicitAspect && explicitAspect !== "auto") {
      payload.size = explicitAspect
    }
    if (rawBody.background !== undefined && rawBody.background !== null && rawBody.background !== "") {
      payload.background = validateEnum(rawBody.background, VALID_BACKGROUNDS, "background")
    }
    if (hasExplicitFormat && (outputFormat === "png" || outputFormat === "jpeg")) {
      payload.output_format = outputFormat
    }
    if (rawBody.layer_decomposition !== undefined && rawBody.layer_decomposition !== null) {
      if (!entry.supportsLayerDecomposition) {
        throw new ValidationError(`Model "${entry.wireId}" does not support layer_decomposition.`, {
          param: "layer_decomposition",
        })
      }
      payload.layer_decomposition = validateBool(rawBody.layer_decomposition, "layer_decomposition")
    }
    if (rawBody.watermark !== undefined && rawBody.watermark !== null) {
      payload.watermark = validateBool(rawBody.watermark, "watermark")
    }
    if (rawBody.content_filter !== undefined && rawBody.content_filter !== null) {
      payload.content_filter = validateBool(rawBody.content_filter, "content_filter")
    }
  } else if (family === "flux") {
    if (explicitAspect) payload.aspect_ratio = explicitAspect
    else if (sizeHint?.kind === "ratio" || sizeHint?.kind === "auto") payload.aspect_ratio = sizeHint.raw
    else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h)
      payload.aspect_ratio = aspectRatio
      if (!explicitRes) payload.resolution = tier
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toLowerCase()
    if (rawBody.grounding !== undefined && rawBody.grounding !== null) {
      if (!entry.supportsGrounding) {
        throw new ValidationError(`Model "${entry.wireId}" does not support grounding.`, {
          param: "grounding",
        })
      }
      payload.grounding = validateBool(rawBody.grounding, "grounding")
    }
    if (rawBody.safety_tolerance !== undefined && rawBody.safety_tolerance !== null) {
      payload.safety_tolerance = validateIntRange(rawBody.safety_tolerance, 0, 6, "safety_tolerance")
    }
    if (hasExplicitN) payload.n = n
  } else if (family === "qwen-wan") {
    if (explicitAspect && explicitAspect !== "auto") payload.size = explicitAspect
    else if (sizeHint?.kind === "ratio") payload.size = sizeHint.raw
    else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h, [
        "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3",
      ])
      payload.size = aspectRatio
      if (!explicitRes) payload.resolution = tier.toUpperCase()
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toUpperCase()
    if (hasExplicitN) payload.n = n
    if (typeof rawBody.negative_prompt === "string" && rawBody.negative_prompt.trim()) {
      payload.negative_prompt = rawBody.negative_prompt.trim()
    }
    if (rawBody.seed !== undefined && rawBody.seed !== null) {
      payload.seed = validateIntRange(rawBody.seed, 0, 2_147_483_647, "seed")
    }
    if (rawBody.prompt_extend !== undefined && rawBody.prompt_extend !== null) {
      payload.prompt_extend = validateBool(rawBody.prompt_extend, "prompt_extend")
    }
    if (rawBody.watermark !== undefined && rawBody.watermark !== null) {
      if (!entry.supportsWatermark) {
        throw new ValidationError(`Model "${entry.wireId}" does not support watermark.`, {
          param: "watermark",
        })
      }
      payload.watermark = validateBool(rawBody.watermark, "watermark")
    }
    if (rawBody.content_filter !== undefined && rawBody.content_filter !== null) {
      if (!entry.supportsContentFilter) {
        throw new ValidationError(`Model "${entry.wireId}" does not support content_filter.`, {
          param: "content_filter",
        })
      }
      payload.content_filter = validateBool(rawBody.content_filter, "content_filter")
    }
  } else if (family === "z-image") {
    const hasW = rawBody.width !== undefined && rawBody.width !== null
    const hasH = rawBody.height !== undefined && rawBody.height !== null
    if (hasW !== hasH) {
      throw new ValidationError("Z-Image requires both width and height when setting explicit pixel dimensions.", {
        param: hasW ? "height" : "width",
      })
    }
    let w = hasW ? validateIntRange(rawBody.width, 256, 2560, "width") : undefined
    let h = hasH ? validateIntRange(rawBody.height, 256, 2560, "height") : undefined
    if (w === undefined && h === undefined && sizeHint?.kind === "pixels") {
      w = validateIntRange(sizeHint.w, 256, 2560, "width")
      h = validateIntRange(sizeHint.h, 256, 2560, "height")
    }
    if (w !== undefined) payload.width = w
    if (h !== undefined) payload.height = h
    if (rawBody.seed !== undefined && rawBody.seed !== null) {
      payload.seed = validateIntRange(rawBody.seed, 0, 2_147_483_647, "seed")
    }
    if (rawBody.prompt_extend !== undefined && rawBody.prompt_extend !== null) {
      payload.prompt_extend = validateBool(rawBody.prompt_extend, "prompt_extend")
    }
  } else if (family === "imagen") {
    const allowed = ["1:1", "4:3", "3:4", "16:9", "9:16"]
    if (explicitAspect && explicitAspect !== "auto") {
      if (!allowed.includes(explicitAspect)) {
        throw new ValidationError(
          `Imagen 4.0 only supports aspect ratios: ${allowed.join(", ")} (got "${explicitAspect}").`,
          { param: "aspect_ratio" },
        )
      }
      payload.size = explicitAspect
    } else if (sizeHint?.kind === "ratio") {
      if (!allowed.includes(sizeHint.raw)) {
        throw new ValidationError(
          `Imagen 4.0 only supports aspect ratios: ${allowed.join(", ")} (got "${sizeHint.raw}").`,
          { param: "size" },
        )
      }
      payload.size = sizeHint.raw
    } else if (sizeHint?.kind === "pixels") {
      payload.size = pixelsToAspectAndTier(sizeHint.w, sizeHint.h, allowed).aspectRatio
    }
    if (hasExplicitN) payload.n = n
  } else if (family === "muse") {
    if (explicitAspect) payload.aspect_ratio = explicitAspect
    else if (sizeHint?.kind === "ratio" || sizeHint?.kind === "auto") payload.aspect_ratio = sizeHint.raw
    else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h)
      payload.aspect_ratio = aspectRatio
      if (!explicitRes) payload.resolution = tier === "4k" ? "4MP" : tier.toUpperCase()
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") {
      const upper = sizeHint.raw.toUpperCase()
      payload.resolution = upper === "4K" ? "4MP" : upper
    }
    if (rawBody.content_filter !== undefined && rawBody.content_filter !== null) {
      payload.content_filter = validateBool(rawBody.content_filter, "content_filter")
    }
    if (!hasExplicitFormat) outputFormat = "webp"
  } else if (family === "mai-image") {
    const hasW = rawBody.width !== undefined && rawBody.width !== null
    const hasH = rawBody.height !== undefined && rawBody.height !== null
    if (hasW !== hasH) {
      throw new ValidationError("MAI-Image requires both width and height when setting explicit pixel dimensions.", {
        param: hasW ? "height" : "width",
      })
    }
    if (hasW) payload.width = validateIntRange(rawBody.width, 768, 4096, "width")
    if (hasH) payload.height = validateIntRange(rawBody.height, 768, 4096, "height")
    if (payload.width === undefined && payload.height === undefined) {
      if (sizeHint?.kind === "pixels") {
        payload.width = validateIntRange(sizeHint.w, 768, 4096, "width")
        payload.height = validateIntRange(sizeHint.h, 768, 4096, "height")
      } else if (explicitAspect && explicitAspect !== "auto") {
        payload.size = explicitAspect
      } else if (sizeHint?.kind === "ratio") {
        payload.size = sizeHint.raw
      }
    }
    if (explicitRes) payload.resolution = explicitRes
    else if (sizeHint?.kind === "tier") payload.resolution = sizeHint.raw.toUpperCase()
    if (rawBody.background !== undefined && rawBody.background !== null && rawBody.background !== "") {
      payload.background = validateEnum(rawBody.background, new Set(["auto", "opaque"]), "background")
    }
  } else if (family === "minimax-image") {
    if (explicitAspect) payload.aspect_ratio = explicitAspect
    else if (sizeHint?.kind === "ratio" || sizeHint?.kind === "auto") payload.aspect_ratio = sizeHint.raw
    else if (sizeHint?.kind === "pixels") {
      const { aspectRatio, tier } = pixelsToAspectAndTier(sizeHint.w, sizeHint.h, [
        "1:1", "3:2", "2:3", "16:9", "9:16",
      ])
      payload.aspect_ratio = aspectRatio
      if (!explicitRes && !rawBody.area) payload.area = tier.toUpperCase()
    }
    if (rawBody.area !== undefined && rawBody.area !== null && rawBody.area !== "") {
      payload.area = validateEnum(rawBody.area, new Set(["1k", "2k", "4k"]), "area").toUpperCase()
    } else if (explicitRes) {
      payload.area = explicitRes
    } else if (sizeHint?.kind === "tier") {
      payload.area = validateEnum(sizeHint.raw, new Set(["1k", "2k", "4k"]), "size").toUpperCase()
    }
    if (hasExplicitN) payload.n = n
    if (hasExplicitFormat && (outputFormat === "png" || outputFormat === "jpeg")) {
      payload.output_format = outputFormat
    }
    if (rawBody.output_compression !== undefined && rawBody.output_compression !== null) {
      const comp = validateIntRange(rawBody.output_compression, 0, 100, "output_compression")
      if (outputFormat === "jpeg") payload.output_compression = comp
    }
  } else if (family === "midjourney") {
    if (explicitAspect && explicitAspect !== "auto") payload.size = explicitAspect
    else if (sizeHint?.kind === "ratio") payload.size = sizeHint.raw
    else if (sizeHint?.kind === "pixels") {
      payload.size = pixelsToAspectAndTier(sizeHint.w, sizeHint.h).aspectRatio
    }
    if (typeof rawBody.version === "string" && rawBody.version.trim()) {
      payload.version = validateEnum(
        rawBody.version,
        new Set(["8.2", "8.1", "7", "6.1", "6", "5.2", "5.1"]),
        "version",
      )
    }
    if (typeof rawBody.speed === "string" && rawBody.speed.trim()) {
      payload.speed = validateEnum(rawBody.speed, new Set(["relax", "fast", "turbo"]), "speed")
    }
    if (rawBody.style !== undefined && typeof rawBody.style === "string" && rawBody.style.trim()) {
      payload.style = rawBody.style.trim().slice(0, 128)
    }
    if (rawBody.niji !== undefined && rawBody.niji !== null) payload.niji = validateBool(rawBody.niji, "niji")
    if (rawBody.tile !== undefined && rawBody.tile !== null) payload.tile = validateBool(rawBody.tile, "tile")
    if (rawBody.raw !== undefined && rawBody.raw !== null) payload.raw = validateBool(rawBody.raw, "raw")
    if (rawBody.draft !== undefined && rawBody.draft !== null) payload.draft = validateBool(rawBody.draft, "draft")
    if (rawBody.hd !== undefined && rawBody.hd !== null) payload.hd = validateBool(rawBody.hd, "hd")
    if (rawBody.seed !== undefined && rawBody.seed !== null) {
      payload.seed = validateIntRange(rawBody.seed, 0, 4_294_967_295, "seed")
    }
    if (typeof rawBody.negative_prompt === "string" && rawBody.negative_prompt.trim()) {
      payload.negative_prompt = rawBody.negative_prompt.trim()
    }
    if (rawBody.stylize !== undefined && rawBody.stylize !== null) {
      payload.stylize = validateIntRange(rawBody.stylize, 0, 1000, "stylize")
    }
    if (rawBody.chaos !== undefined && rawBody.chaos !== null) {
      payload.chaos = validateIntRange(rawBody.chaos, 0, 100, "chaos")
    }
    if (rawBody.weird !== undefined && rawBody.weird !== null) {
      payload.weird = validateIntRange(rawBody.weird, 0, 3000, "weird")
    }
    for (const refKey of ["cref", "sref", "dref"]) {
      if (rawBody[refKey] !== undefined && rawBody[refKey] !== null) {
        const safeRef = validatePublicImageUrl(rawBody[refKey], refKey)
        payload[refKey] = safeRef
        referenceUrls.push({ url: safeRef, field: refKey })
      }
    }
  }

  return {
    payload,
    entry,
    upstreamModel: entry.wireId,
    requestedModel: String(rawBody.model).trim(),
    outputFormat,
    responseFormat,
    isEdit: referenceUrls.length > 0,
    referenceUrls,
  }
}
