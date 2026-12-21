import dns from "node:dns"
import https from "node:https"
import { ALL_WIRE_IDS, OFFICIAL_AND_DIRECT_WIRE_IDS } from "./catalog.mjs"
import {
  BALANCE_TIMEOUT_MS,
  DEFAULT_API_BASE,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_POLL_TIMEOUT_MS,
  DNS_LOOKUP_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  MAX_API_RESPONSE_BYTES,
  MAX_DOWNLOAD_BYTES,
  MAX_POLL_RETRIES,
  MAX_REDIRECTS,
  MAX_RETRY_AFTER_MS,
  MIN_POLL_INTERVAL_MS,
  MIN_RETRY_AFTER_MS,
  NOT_FOUND_GRACE_MS,
  SINGLE_CHECK_TIMEOUT_MS,
} from "./constants.mjs"
import {
  ValidationError,
  isLoopbackHostname,
  isNonPublicIP,
  redactSecrets,
  validateApiBaseUrl,
  validateDownloadUrl,
  validateTaskId,
} from "./validate.mjs"

export class ReapiError extends Error {
  constructor(
    message,
    {
      status = 502,
      code = null,
      requestId = null,
      retryAfter = "",
      taskId = null,
      refunded = null,
      chargedCredits = null,
      signIn = "",
      ambiguous = false,
    } = {},
  ) {
    super(message)
    this.name = "ReapiError"
    this.status = status
    this.code = code
    this.requestId = requestId
    this.retryAfter = retryAfter
    this.taskId = taskId
    this.refunded = refunded
    this.chargedCredits = chargedCredits
    this.ambiguous = ambiguous
    if (signIn) this.signIn = signIn
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const VALID_PROXY_PROTOCOLS = new Set(["http:", "https:"])
const RETRYABLE_POLL_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const AUTH_EXPIRED_CODES = new Set([10001, 10002, 10003, 10004, 10005])
const COMPLETED_STATUSES = new Set(["completed", "succeeded", "success"])
const FAILED_STATUSES = new Set(["failed", "canceled", "cancelled", "expired", "error", "rejected"])
const IMF_FIXDATE_RE = /^[A-Za-z]{3},\s\d{2}\s[A-Za-z]{3}\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT$/

function isAnyRedirectStatus(status) {
  return Number.isInteger(status) && status >= 300 && status <= 399
}

export function isHostBypassedByNoProxy(rawHostname, envObj) {
  const env = envObj ?? (typeof process !== "undefined" ? process.env : undefined)
  if (!env) return false
  const noProxyRaw = env.NO_PROXY ?? env.no_proxy ?? ""
  if (typeof noProxyRaw !== "string" || !noProxyRaw.trim()) return false
  const host = String(rawHostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
  if (!host) return false

  for (const part of noProxyRaw.split(",")) {
    let rule = part.trim().toLowerCase()
    if (!rule) continue
    if (rule === "*") return true
    if (!rule.startsWith("[")) {
      const colonIdx = rule.lastIndexOf(":")
      if (colonIdx > 0 && /^\d+$/.test(rule.slice(colonIdx + 1))) {
        rule = rule.slice(0, colonIdx)
      }
    } else {
      rule = rule.replace(/^\[|\]$/g, "")
    }
    const bare = rule.startsWith(".") ? rule.slice(1) : rule
    if (!bare) continue
    if (host === bare || host.endsWith(`.${bare}`)) return true
  }
  return false
}

export function parseRetryAfterMs(headerValue, fallbackMs = DEFAULT_POLL_INTERVAL_MS) {
  if (!headerValue) return Math.min(Math.max(MIN_RETRY_AFTER_MS, fallbackMs), MAX_RETRY_AFTER_MS)
  const s = String(headerValue).trim()
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const ms = Math.ceil(Number(s) * 1000)
    if (Number.isFinite(ms)) {
      return Math.min(Math.max(MIN_RETRY_AFTER_MS, ms), MAX_RETRY_AFTER_MS)
    }
  }
  if (IMF_FIXDATE_RE.test(s)) {
    const dateMs = Date.parse(s)
    if (Number.isFinite(dateMs)) {
      const delta = dateMs - Date.now()
      return Math.min(Math.max(MIN_RETRY_AFTER_MS, delta), MAX_RETRY_AFTER_MS)
    }
  }
  return Math.min(Math.max(MIN_RETRY_AFTER_MS, fallbackMs), MAX_RETRY_AFTER_MS)
}

export function abortableSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  }
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export function createRequestSignal(parentSignal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  let timer = null

  const onParentAbort = () => {
    controller.abort(parentSignal.reason ?? new DOMException("Aborted", "AbortError"))
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort()
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true })
    }
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, "TimeoutError"))
    }, timeoutMs)
    if (typeof timer.unref === "function") timer.unref()
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort)
      }
    },
  }
}

export async function readBoundedBytes(res, maxBytes, signal, errorCode = "output_too_large") {
  if (signal?.aborted) {
    res?.body?.cancel?.().catch(() => {})
    throw signal.reason ?? new DOMException("Aborted", "AbortError")
  }

  const clHeader = res?.headers?.get?.("content-length")
  if (clHeader !== null && clHeader !== undefined && /^\d+$/.test(clHeader.trim())) {
    const declared = Number(clHeader.trim())
    if (declared > maxBytes) {
      res.body?.cancel?.().catch(() => {})
      throw new ReapiError(
        `Response exceeds maximum allowed size of ${maxBytes} bytes.`,
        { status: 502, code: errorCode },
      )
    }
  }

  if (res instanceof Response && !res.body) {
    return new Uint8Array(0)
  }

  if (!res?.body || typeof res.body.getReader !== "function") {
    if (typeof res?.arrayBuffer === "function") {
      const ab = await res.arrayBuffer()
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      if (ab.byteLength > maxBytes) {
        throw new ReapiError(
          `Response exceeds maximum allowed size of ${maxBytes} bytes.`,
          { status: 502, code: errorCode },
        )
      }
      return new Uint8Array(ab)
    }
    return new Uint8Array(0)
  }

  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  let onAbort = null
  const abortPromise = signal
    ? new Promise((_, reject) => {
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
          reader.cancel().catch(() => {})
          return
        }
        onAbort = () => {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
          reader.cancel().catch(() => {})
        }
        signal.addEventListener("abort", onAbort, { once: true })
      })
    : null

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {})
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      const next = abortPromise ? await Promise.race([reader.read(), abortPromise]) : await reader.read()
      if (signal?.aborted) {
        await reader.cancel().catch(() => {})
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      if (next.done) break
      const value = next.value
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new ReapiError(
          `Response exceeds maximum allowed size of ${maxBytes} bytes.`,
          { status: 502, code: errorCode },
        )
      }
      chunks.push(value)
    }
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort)
    }
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function readJsonSafeBounded(res, signal, maxBytes = MAX_API_RESPONSE_BYTES) {
  const bytes = await readBoundedBytes(res, maxBytes, signal, "response_too_large")
  if (bytes.byteLength === 0) return { data: null, rawText: "" }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
  try {
    return { data: JSON.parse(text), rawText: text }
  } catch {
    return { data: null, rawText: text }
  }
}

function buildUpstreamError(status, data, rawText, retryAfter, apiKey, contextLabel, { ambiguous = false } = {}) {
  const errObj = data && typeof data === "object" && data.error && typeof data.error === "object" ? data.error : null
  const code = errObj?.code ?? null
  const requestId = typeof errObj?.request_id === "string" ? errObj.request_id : null
  const rawMsg =
    (typeof errObj?.message === "string" && errObj.message.trim()) ||
    (typeof data?.message === "string" && data.message.trim()) ||
    (rawText ? rawText.slice(0, 200).trim() : "") ||
    `HTTP ${status}`
  const parts = [`reAPI ${contextLabel} failed (HTTP ${status}`]
  if (code !== null && code !== undefined) parts[0] += `, code ${code}`
  parts[0] += `): ${rawMsg}`
  if (requestId) parts.push(`[request_id: ${requestId}]`)
  const message = redactSecrets(parts.join(" "), [apiKey])
  const signIn = status === 401 || AUTH_EXPIRED_CODES.has(Number(code)) ? "expired" : ""
  return new ReapiError(message, {
    status,
    code,
    requestId,
    retryAfter: retryAfter || "",
    signIn,
    ambiguous,
  })
}

export function hasExplicitProxyEnv(envObj, protocol = "https:") {
  const env = envObj ?? (typeof process !== "undefined" ? process.env : undefined)
  if (!env) return false
  const isHttps = String(protocol || "https:").toLowerCase() === "https:"
  const keys = isHttps
    ? ["HTTPS_PROXY", "https_proxy"]
    : ["HTTP_PROXY", "http_proxy"]
  for (const k of keys) {
    const raw = env[k]
    if (typeof raw !== "string") continue
    const trimmed = raw.trim()
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) continue
    try {
      const parsed = new URL(trimmed)
      if (VALID_PROXY_PROTOCOLS.has(parsed.protocol) && parsed.hostname) {
        return true
      }
    } catch {
      // Ignore invalid proxy values (stay fail-closed).
    }
  }
  return false
}

export function runtimeHonorsEnvProxy(envObj) {
  if (typeof Bun !== "undefined") return true
  const env = envObj ?? (typeof process !== "undefined" ? process.env : undefined)
  return env?.NODE_USE_ENV_PROXY === "1"
}

export function isProxyActiveForHost(rawHostname, envObj, protocol = "https:") {
  if (!hasExplicitProxyEnv(envObj, protocol)) return false
  if (isHostBypassedByNoProxy(rawHostname, envObj)) return false
  return true
}

function isEffectiveFetchProxyForHost(rawHostname, protocol = "https:") {
  if (!runtimeHonorsEnvProxy()) return false
  return isProxyActiveForHost(rawHostname, undefined, protocol)
}

export async function assertHostResolvesPublicly(
  rawHostname,
  apiBaseUrl,
  {
    dnsLookup = dns.promises.lookup,
    signal,
    proxyConfigured = hasExplicitProxyEnv(),
    timeoutMs = DNS_LOOKUP_TIMEOUT_MS,
  } = {},
) {
  const hostname = String(rawHostname ?? "").replace(/^\[|\]$/g, "")
  if (!hostname) {
    throw new ReapiError("Blocked URL: empty hostname.", {
      status: 502,
      code: "ssrf_dns_blocked",
    })
  }
  try {
    const base = new URL(apiBaseUrl)
    const baseHost = base.hostname.replace(/^\[|\]$/g, "")
    if (isLoopbackHostname(baseHost) && hostname.toLowerCase() === baseHost.toLowerCase()) {
      return null
    }
  } catch {
    // Fall through to DNS check.
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) {
    if (isNonPublicIP(hostname)) {
      throw new ReapiError(`Blocked URL: non-public IP literal "${hostname}".`, {
        status: 502,
        code: "ssrf_dns_blocked",
      })
    }
    return null
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DNS_LOOKUP_TIMEOUT_MS
  const req = createRequestSignal(signal, effectiveTimeout)
  let records
  try {
    records = await new Promise((resolve, reject) => {
      if (req.signal.aborted) {
        reject(req.signal.reason ?? new DOMException("Aborted", "AbortError"))
        return
      }
      const onAbort = () => reject(req.signal.reason ?? new DOMException("Aborted", "AbortError"))
      req.signal.addEventListener("abort", onAbort, { once: true })
      Promise.resolve(dnsLookup(hostname, { all: true, verbatim: true })).then(
        (res) => {
          req.signal.removeEventListener("abort", onAbort)
          resolve(res)
        },
        (err) => {
          req.signal.removeEventListener("abort", onAbort)
          reject(err)
        },
      )
    })
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err
    if (proxyConfigured) return null
    throw new ReapiError(
      `Blocked URL: DNS resolution failed for "${hostname}".`,
      { status: 502, code: "ssrf_dns_blocked" },
    )
  } finally {
    req.cleanup()
  }

  if (!Array.isArray(records) || records.length === 0) {
    if (proxyConfigured) return null
    throw new ReapiError(
      `Blocked URL: DNS returned no records for "${hostname}".`,
      { status: 502, code: "ssrf_dns_blocked" },
    )
  }

  const verified = []
  for (const rec of records) {
    if (!rec || typeof rec.address !== "string" || !rec.address.trim()) {
      throw new ReapiError(
        `Blocked URL: DNS returned malformed record for "${hostname}".`,
        { status: 502, code: "ssrf_dns_blocked" },
      )
    }
    const addr = rec.address.trim()
    if (isNonPublicIP(addr)) {
      throw new ReapiError(
        `Blocked URL: host "${hostname}" resolved to non-public address.`,
        { status: 502, code: "ssrf_dns_blocked" },
      )
    }
    const family = rec.family === 6 || addr.includes(":") ? 6 : 4
    verified.push({ address: addr, family })
  }
  return verified
}

function downloadViaPinnedHttps(
  urlStr,
  verifiedRecords,
  { signal, maxBytes, httpsRequestFn = https.request },
) {
  const parsed = new URL(urlStr)
  const pinnedLookup = (_hostname, options, cb) => {
    const callback = typeof options === "function" ? options : cb
    const opts = typeof options === "function" ? {} : options || {}
    if (opts.all) {
      callback(
        null,
        verifiedRecords.map((r) => ({ address: r.address, family: r.family })),
      )
    } else {
      callback(null, verifiedRecords[0].address, verifiedRecords[0].family)
    }
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      return
    }
    let settled = false
    let resStream = null

    const finish = (err, value) => {
      if (settled) return
      settled = true
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort)
      }
      if (err) reject(err)
      else resolve(value)
    }

    const req = httpsRequestFn(
      {
        protocol: "https:",
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        agent: false,
        servername: parsed.hostname,
        rejectUnauthorized: true,
        lookup: pinnedLookup,
        headers: {
          Host: parsed.host,
          Accept: "image/*, image/svg+xml;q=0.9, */*;q=0.1",
        },
      },
      (res) => {
        resStream = res
        const status = res.statusCode ?? 0
        const headers = res.headers || {}
        const location = typeof headers.location === "string" ? headers.location : ""
        const contentType = typeof headers["content-type"] === "string" ? headers["content-type"] : ""

        if (REDIRECT_STATUSES.has(status)) {
          res.resume()
          finish(null, { status, location, contentType, bytes: null })
          return
        }

        if (status < 200 || status >= 300) {
          res.resume()
          finish(
            new ReapiError(`Failed to download generated image (HTTP ${status}).`, {
              status: 502,
              code: "cdn_http_error",
            }),
          )
          return
        }

        const clHeader = headers["content-length"]
        if (typeof clHeader === "string" && /^\d+$/.test(clHeader.trim())) {
          if (Number(clHeader.trim()) > maxBytes) {
            res.destroy()
            finish(
              new ReapiError(`Response exceeds maximum allowed size of ${maxBytes} bytes.`, {
                status: 502,
                code: "output_too_large",
              }),
            )
            return
          }
        }

        const chunks = []
        let total = 0
        res.on("data", (chunk) => {
          const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk)
          total += buf.byteLength
          if (total > maxBytes) {
            res.destroy()
            finish(
              new ReapiError(`Response exceeds maximum allowed size of ${maxBytes} bytes.`, {
                status: 502,
                code: "output_too_large",
              }),
            )
            return
          }
          chunks.push(buf)
        })
        res.on("end", () => {
          const out = new Uint8Array(total)
          let offset = 0
          for (const c of chunks) {
            out.set(c, offset)
            offset += c.byteLength
          }
          finish(null, { status, location: "", contentType, bytes: out })
        })
        res.on("error", (err) => finish(err))
      },
    )

    const onAbort = () => {
      const reason = signal.reason ?? new DOMException("Aborted", "AbortError")
      req.destroy(reason)
      resStream?.destroy?.(reason)
      finish(reason)
    }
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true })
    }

    req.on("error", (err) => finish(err))
    req.end()
  })
}

function collectPayloadReferenceUrls(payload, explicitRefs) {
  if (Array.isArray(explicitRefs) && explicitRefs.length > 0) return explicitRefs
  const refs = []
  if (Array.isArray(payload?.image_urls)) {
    payload.image_urls.forEach((url, i) => refs.push({ url, field: `image_urls[${i}]` }))
  }
  if (Array.isArray(payload?.image)) {
    payload.image.forEach((url, i) => refs.push({ url, field: `image[${i}]` }))
  }
  if (Array.isArray(payload?.images)) {
    payload.images.forEach((url, i) => refs.push({ url, field: `images[${i}]` }))
  }
  if (Array.isArray(payload?.contents)) {
    payload.contents.forEach((item, i) => {
      if (item && typeof item.url === "string" && item.url) {
        refs.push({ url: item.url, field: `contents[${i}].url` })
      }
    })
  }
  for (const key of ["mask_url", "markup_url", "cref", "sref", "dref"]) {
    if (typeof payload?.[key] === "string" && payload[key]) {
      refs.push({ url: payload[key], field: key })
    }
  }
  return refs
}

export function createReapiClient({
  fetchFn,
  httpsRequestFn,
  apiBaseUrl = DEFAULT_API_BASE,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  sleepFn = abortableSleep,
  dnsLookup = dns.promises.lookup,
  proxyConfigured,
  maxDownloadBytes = MAX_DOWNLOAD_BYTES,
  maxApiResponseBytes = MAX_API_RESPONSE_BYTES,
  notFoundGraceMs = NOT_FOUND_GRACE_MS,
} = {}) {
  const base = validateApiBaseUrl(apiBaseUrl)
  const hasCustomFetch = typeof fetchFn === "function"
  const hasCustomHttpsRequest = typeof httpsRequestFn === "function"
  const activeFetch = (...args) => (hasCustomFetch ? fetchFn(...args) : globalThis.fetch(...args))
  const safeDefaultPollMs =
    Number.isFinite(pollIntervalMs) && pollIntervalMs >= MIN_POLL_INTERVAL_MS
      ? pollIntervalMs
      : DEFAULT_POLL_INTERVAL_MS

  async function verifyOutputUrl(rawUrl, { signal, timeoutMs = DNS_LOOKUP_TIMEOUT_MS } = {}) {
    const safeUrl = validateDownloadUrl(rawUrl, base)
    const parsed = new URL(safeUrl)
    await assertHostResolvesPublicly(parsed.hostname, base, {
      dnsLookup,
      signal,
      proxyConfigured: proxyConfigured ?? isEffectiveFetchProxyForHost(parsed.hostname, parsed.protocol),
      timeoutMs,
    })
    return safeUrl
  }

  async function verifyReferenceUrlsDns(payload, explicitRefs, { signal, timeoutMs = DNS_LOOKUP_TIMEOUT_MS } = {}) {
    const refs = collectPayloadReferenceUrls(payload, explicitRefs)
    if (refs.length === 0) return

    const deadline = Date.now() + Math.max(250, timeoutMs)
    const checkedHosts = new Set()
    for (const { url, field } of refs) {
      let parsed
      try {
        parsed = new URL(url)
      } catch {
        throw new ValidationError(`${field} is not a valid URL.`, { param: field })
      }
      const hostKey = parsed.hostname.toLowerCase()
      if (checkedHosts.has(hostKey)) continue
      const rem = Math.max(100, deadline - Date.now())
      try {
        await assertHostResolvesPublicly(parsed.hostname, base, {
          dnsLookup,
          signal,
          proxyConfigured: proxyConfigured ?? isEffectiveFetchProxyForHost(parsed.hostname, parsed.protocol),
          timeoutMs: Math.min(DNS_LOOKUP_TIMEOUT_MS, rem),
        })
      } catch (err) {
        if (signal?.aborted) throw err
        throw new ValidationError(
          `${field} host "${parsed.hostname}" did not resolve to a public internet address.`,
          { status: 400, param: field, code: "non_public_url" },
        )
      }
      checkedHosts.add(hostKey)
    }
  }

  async function getBalance(apiKey, { signal } = {}) {
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new ReapiError("Missing reAPI API key.", { status: 401, signIn: "expired" })
    }
    const token = apiKey.trim()
    const req = createRequestSignal(signal, BALANCE_TIMEOUT_MS)
    try {
      const res = await activeFetch(`${base}/balance`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        redirect: "manual",
        signal: req.signal,
      })
      if (isAnyRedirectStatus(res.status)) {
        res.body?.cancel?.().catch(() => {})
        throw new ReapiError(`reAPI balance check rejected unexpected redirect (HTTP ${res.status}).`, {
          status: 502,
          code: "unexpected_redirect",
        })
      }
      const { data, rawText } = await readJsonSafeBounded(res, req.signal, maxApiResponseBytes)
      if (!res.ok) {
        throw buildUpstreamError(
          res.status,
          data,
          rawText,
          res.headers.get("retry-after"),
          token,
          "balance check",
        )
      }
      const balance = data?.balance
      if (typeof balance !== "number" || !Number.isFinite(balance)) {
        throw new ReapiError("reAPI balance endpoint returned an unexpected payload.", { status: 502 })
      }
      return {
        balance,
        usd: balance / 1000,
      }
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err
      if (err instanceof ReapiError) throw err
      const reason = req.wasTimedOut()
        ? `reAPI balance check timed out after ${Math.round(BALANCE_TIMEOUT_MS / 1000)}s.`
        : redactSecrets(`Failed to reach reAPI balance endpoint: ${err?.message ?? err}`, [token])
      throw new ReapiError(reason, { status: req.wasTimedOut() ? 504 : 502 })
    } finally {
      req.cleanup()
    }
  }

  async function submitImageTask(
    apiKey,
    payload,
    { signal, timeoutMs = HTTP_REQUEST_TIMEOUT_MS, officialOnly = true, referenceUrls = null } = {},
  ) {
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new ReapiError("Missing reAPI API key.", { status: 401, signIn: "expired" })
    }
    const allowedSet = officialOnly ? OFFICIAL_AND_DIRECT_WIRE_IDS : ALL_WIRE_IDS
    if (!payload || !allowedSet.has(payload.model)) {
      throw new ValidationError(
        officialOnly
          ? `Blocked non-official model submission: "${String(payload?.model ?? "")}" (disable official_only to allow Standard/Adobe tracks).`
          : `Blocked unsupported image model submission: "${String(payload?.model ?? "")}".`,
        { param: "model", code: officialOnly ? "non_official_model_blocked" : "model_not_found" },
      )
    }

    const token = apiKey.trim()
    const effectiveTimeout =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? Math.min(timeoutMs, HTTP_REQUEST_TIMEOUT_MS)
        : HTTP_REQUEST_TIMEOUT_MS

    await verifyReferenceUrlsDns(payload, referenceUrls, {
      signal,
      timeoutMs: Math.min(DNS_LOOKUP_TIMEOUT_MS * 2, effectiveTimeout),
    })

    const req = createRequestSignal(signal, effectiveTimeout)
    try {
      const res = await activeFetch(`${base}/images/generations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: req.signal,
      })
      if (isAnyRedirectStatus(res.status)) {
        res.body?.cancel?.().catch(() => {})
        throw new ReapiError(
          `reAPI task submission rejected unexpected redirect (HTTP ${res.status}).`,
          { status: 502, code: "unexpected_redirect", ambiguous: true },
        )
      }
      let data
      let rawText
      try {
        const parsed = await readJsonSafeBounded(res, req.signal, maxApiResponseBytes)
        data = parsed.data
        rawText = parsed.rawText
      } catch (readErr) {
        if (signal?.aborted) throw signal.reason ?? readErr
        if (readErr instanceof ReapiError) {
          throw new ReapiError(
            `${readErr.message} (check reAPI balance/dashboard before retrying).`,
            {
              status: readErr.status,
              code: readErr.code,
              ambiguous: true,
            },
          )
        }
        throw readErr
      }
      if (!res.ok) {
        const ambiguous = res.status >= 500 || res.status === 408 || res.status === 409
        throw buildUpstreamError(
          res.status,
          data,
          rawText,
          res.headers.get("retry-after"),
          token,
          "task submission",
          { ambiguous },
        )
      }
      const rawId = data?.id ?? data?.task_id
      if (typeof rawId !== "string" || !rawId.trim()) {
        throw new ReapiError(
          "reAPI submission succeeded but returned no task id (check reAPI dashboard/balance before retrying).",
          { status: 502, ambiguous: true },
        )
      }
      let taskId
      try {
        taskId = validateTaskId(rawId.trim())
      } catch {
        throw new ReapiError(
          "reAPI submission returned a malformed task id (check reAPI dashboard/balance before retrying).",
          { status: 502, ambiguous: true },
        )
      }
      return {
        id: taskId,
        model: typeof data?.model === "string" ? data.model : payload.model,
        status: typeof data?.status === "string" ? data.status : "processing",
        created_at: data?.created_at,
      }
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err
      if (err instanceof ReapiError || err instanceof ValidationError) throw err
      const reason = req.wasTimedOut()
        ? `reAPI task submission timed out; task may have been accepted. Check reAPI balance/dashboard before retrying.`
        : redactSecrets(
            `reAPI task submission failed (status unknown; check balance before retrying): ${err?.message ?? err}`,
            [token],
          )
      throw new ReapiError(reason, {
        status: req.wasTimedOut() ? 504 : 502,
        code: req.wasTimedOut() ? "submit_timeout" : "submit_network_error",
        ambiguous: true,
      })
    } finally {
      req.cleanup()
    }
  }

  async function getTask(
    apiKey,
    rawTaskId,
    { signal, deadlineMs = null, notFoundGraceUntil = 0, maxRetries = MAX_POLL_RETRIES } = {},
  ) {
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new ReapiError("Missing reAPI API key.", { status: 401, signIn: "expired" })
    }
    const taskId = validateTaskId(rawTaskId)
    const token = apiKey.trim()
    const url = `${base}/tasks/${encodeURIComponent(taskId)}?include=billing`
    const allowedRetries = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : MAX_POLL_RETRIES

    let lastErr = null
    for (let attempt = 0; attempt <= allowedRetries; attempt++) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      const remainingMs =
        deadlineMs !== null ? Math.max(0, deadlineMs - Date.now()) : HTTP_REQUEST_TIMEOUT_MS
      if (deadlineMs !== null && remainingMs <= 0) {
        throw new ReapiError(`Polling deadline reached for task ${taskId}.`, {
          status: 504,
          code: "poll_deadline_reached",
          taskId,
        })
      }
      const attemptTimeout = Math.min(HTTP_REQUEST_TIMEOUT_MS, remainingMs)
      const req = createRequestSignal(signal, attemptTimeout)

      let res
      let data
      let rawText
      try {
        res = await activeFetch(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          redirect: "manual",
          signal: req.signal,
        })
        if (isAnyRedirectStatus(res.status)) {
          res.body?.cancel?.().catch(() => {})
          throw new ReapiError(
            `reAPI task poll (${taskId}) rejected unexpected redirect (HTTP ${res.status}).`,
            { status: 502, code: "unexpected_redirect", taskId },
          )
        }
        const parsed = await readJsonSafeBounded(res, req.signal, maxApiResponseBytes)
        data = parsed.data
        rawText = parsed.rawText
      } catch (err) {
        req.cleanup()
        if (signal?.aborted) throw signal.reason ?? err
        if (err instanceof ReapiError && (err.code === "unexpected_redirect" || err.code === "response_too_large")) {
          throw err
        }
        const timedOutByDeadline = req.wasTimedOut() && deadlineMs !== null && Date.now() >= deadlineMs
        if (timedOutByDeadline) {
          throw new ReapiError(`Polling deadline reached for task ${taskId}.`, {
            status: 504,
            code: "poll_deadline_reached",
            taskId,
          })
        }
        lastErr = new ReapiError(
          redactSecrets(`Failed to poll reAPI task ${taskId}: ${err?.message ?? err}`, [token]),
          { status: req.wasTimedOut() ? 504 : 502, taskId },
        )
        if (attempt < allowedRetries) {
          const backoff = Math.min(1000 * 2 ** attempt, 8000)
          if (deadlineMs !== null && Date.now() + backoff >= deadlineMs) {
            throw new ReapiError(`Polling deadline reached for task ${taskId}.`, {
              status: 504,
              code: "poll_deadline_reached",
              taskId,
            })
          }
          await sleepFn(backoff, signal)
          continue
        }
        throw lastErr
      } finally {
        req.cleanup()
      }

      if (res.ok) {
        if (!data || typeof data !== "object" || typeof data.status !== "string") {
          lastErr = new ReapiError(`reAPI returned malformed task payload for ${taskId}.`, {
            status: 502,
            taskId,
          })
          if (attempt < allowedRetries) {
            const backoff = Math.min(1000 * 2 ** attempt, 4000)
            if (deadlineMs === null || Date.now() + backoff < deadlineMs) {
              await sleepFn(backoff, signal)
              continue
            }
          }
          throw lastErr
        }
        if (typeof data.id === "string" && data.id.trim() && data.id.trim() !== taskId) {
          throw new ReapiError(
            `reAPI task poll returned mismatched task id (expected "${taskId}").`,
            { status: 502, code: "task_id_mismatch", taskId },
          )
        }
        return data
      }

      const retryAfter = res.headers.get("retry-after")
      const err = buildUpstreamError(res.status, data, rawText, retryAfter, token, `task poll (${taskId})`)
      err.taskId = taskId
      const retryable404 = res.status === 404 && notFoundGraceUntil > 0 && Date.now() < notFoundGraceUntil
      if ((RETRYABLE_POLL_STATUSES.has(res.status) || retryable404) && attempt < allowedRetries) {
        const delayMs =
          res.status === 429
            ? parseRetryAfterMs(retryAfter, Math.min(2000 * 2 ** attempt, MAX_RETRY_AFTER_MS))
            : Math.min(1000 * 2 ** attempt, 8000)
        if (deadlineMs !== null && Date.now() + delayMs >= deadlineMs) {
          throw new ReapiError(`Polling deadline reached for task ${taskId}.`, {
            status: 504,
            code: "poll_deadline_reached",
            taskId,
          })
        }
        await sleepFn(delayMs, signal)
        continue
      }
      throw err
    }
    throw lastErr ?? new ReapiError(`Failed to poll reAPI task ${taskId}.`, { status: 502, taskId })
  }

  async function pollTaskUntilDone(
    apiKey,
    rawTaskId,
    {
      signal,
      timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
      deadlineMs = null,
      intervalMs = safeDefaultPollMs,
      initialDelayMs = 0,
      justSubmitted = false,
      notFoundGraceUntil: explicitGraceUntil = null,
      maxRetries = MAX_POLL_RETRIES,
    } = {},
  ) {
    const taskId = validateTaskId(rawTaskId)
    const now = Date.now()
    const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : DEFAULT_POLL_TIMEOUT_MS
    const deadline =
      Number.isFinite(deadlineMs) && deadlineMs !== null ? deadlineMs : now + safeTimeoutMs
    const safeIntervalMs =
      Number.isFinite(intervalMs) && intervalMs >= MIN_POLL_INTERVAL_MS
        ? intervalMs
        : safeDefaultPollMs
    const notFoundGraceUntil =
      Number.isFinite(explicitGraceUntil) && explicitGraceUntil !== null
        ? explicitGraceUntil
        : justSubmitted
          ? now + notFoundGraceMs
          : 0

    let lastStatus = "processing"
    let lastModel = null

    if (Number.isFinite(initialDelayMs) && initialDelayMs > 0) {
      const budget = Math.max(0, deadline - Date.now())
      const firstWait = Math.min(initialDelayMs, Math.floor(budget * 0.4))
      if (firstWait > 0) await sleepFn(firstWait, signal)
    }

    let pollsAttempted = 0
    while (true) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      if (pollsAttempted > 0 && Date.now() >= deadline) {
        return { state: "timeout", taskId, lastStatus, lastModel }
      }

      const callDeadline =
        pollsAttempted === 0 && deadline <= Date.now()
          ? Date.now() + Math.min(HTTP_REQUEST_TIMEOUT_MS, SINGLE_CHECK_TIMEOUT_MS)
          : deadline

      let task
      try {
        pollsAttempted++
        task = await getTask(apiKey, taskId, {
          signal,
          deadlineMs: callDeadline,
          notFoundGraceUntil,
          maxRetries,
        })
      } catch (err) {
        if (err instanceof ReapiError && err.code === "poll_deadline_reached") {
          return { state: "timeout", taskId, lastStatus, lastModel }
        }
        throw err
      }

      lastStatus = task.status
      if (typeof task.model === "string" && task.model) lastModel = task.model
      const normStatus = task.status.trim().toLowerCase()

      if (COMPLETED_STATUSES.has(normStatus)) {
        return { state: "completed", task }
      }
      if (FAILED_STATUSES.has(normStatus)) {
        const errCode = task.error?.code ?? (normStatus === "canceled" || normStatus === "cancelled" ? 80008 : null)
        const errMsg = task.error?.message || `Task ended with status "${task.status}" on reAPI`
        const credits = Number.isFinite(task.usage?.credits) ? task.usage.credits : null
        const refunded = credits === 0 ? true : credits !== null && credits > 0 ? false : null
        return {
          state: "failed",
          task,
          errorCode: errCode,
          errorMessage: errMsg,
          refunded,
          chargedCredits: credits,
        }
      }

      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return { state: "timeout", taskId, lastStatus, lastModel }
      }
      await sleepFn(Math.min(safeIntervalMs, remaining), signal)
    }
  }

  async function downloadImage(
    rawUrl,
    { signal, timeoutMs = DOWNLOAD_TIMEOUT_MS, maxBytes = maxDownloadBytes } = {},
  ) {
    let currentUrl = validateDownloadUrl(rawUrl, base)
    const effectiveMaxBytes = Math.min(maxDownloadBytes, maxBytes)
    const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DOWNLOAD_TIMEOUT_MS
    const totalDeadlineMs = Date.now() + safeTimeoutMs

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      const remainingBeforeDns = totalDeadlineMs - Date.now()
      if (remainingBeforeDns <= 0) {
        throw new ReapiError(
          `Timed out downloading generated image after ${Math.round(safeTimeoutMs / 1000)}s.`,
          { status: 504, code: "cdn_timeout" },
        )
      }

      const parsed = new URL(currentUrl)
      const effectiveProxyForHost =
        proxyConfigured ?? isEffectiveFetchProxyForHost(parsed.hostname, parsed.protocol)
      const verifiedRecords = await assertHostResolvesPublicly(parsed.hostname, base, {
        dnsLookup,
        signal,
        proxyConfigured: effectiveProxyForHost,
        timeoutMs: Math.min(DNS_LOOKUP_TIMEOUT_MS, remainingBeforeDns),
      })

      const remainingForHop = totalDeadlineMs - Date.now()
      if (remainingForHop <= 0) {
        throw new ReapiError(
          `Timed out downloading generated image after ${Math.round(safeTimeoutMs / 1000)}s.`,
          { status: 504, code: "cdn_timeout" },
        )
      }

      const req = createRequestSignal(signal, remainingForHop)
      const usePinnedHttps =
        parsed.protocol === "https:" &&
        Array.isArray(verifiedRecords) &&
        verifiedRecords.length > 0 &&
        (hasCustomHttpsRequest || (!hasCustomFetch && !effectiveProxyForHost))

      let bytes
      let contentType = ""
      try {
        if (usePinnedHttps) {
          const hopRes = await downloadViaPinnedHttps(currentUrl, verifiedRecords, {
            signal: req.signal,
            maxBytes: effectiveMaxBytes,
            httpsRequestFn: hasCustomHttpsRequest ? httpsRequestFn : https.request,
          })
          if (REDIRECT_STATUSES.has(hopRes.status)) {
            const location = hopRes.location
            if (!location) {
              throw new ReapiError(
                "Generated image download returned a redirect with no Location header.",
                { status: 502, code: "invalid_redirect" },
              )
            }
            let nextHref
            try {
              nextHref = new URL(location, currentUrl).href
            } catch {
              throw new ReapiError(
                "Generated image download returned an invalid redirect Location.",
                { status: 502, code: "invalid_redirect" },
              )
            }
            currentUrl = validateDownloadUrl(nextHref, base)
            if (hop === MAX_REDIRECTS) {
              throw new ReapiError(
                `Generated image download exceeded ${MAX_REDIRECTS} redirects.`,
                { status: 502, code: "redirect_limit_exceeded" },
              )
            }
            continue
          }
          bytes = hopRes.bytes
          contentType = hopRes.contentType
        } else {
          const res = await activeFetch(currentUrl, {
            method: "GET",
            headers: {
              Accept: "image/*, image/svg+xml;q=0.9, */*;q=0.1",
            },
            redirect: "manual",
            signal: req.signal,
          })

          if (REDIRECT_STATUSES.has(res.status)) {
            res.body?.cancel?.().catch(() => {})
            const location = res.headers.get("location")
            if (!location) {
              throw new ReapiError(
                "Generated image download returned a redirect with no Location header.",
                { status: 502, code: "invalid_redirect" },
              )
            }
            let nextHref
            try {
              nextHref = new URL(location, currentUrl).href
            } catch {
              throw new ReapiError(
                "Generated image download returned an invalid redirect Location.",
                { status: 502, code: "invalid_redirect" },
              )
            }
            currentUrl = validateDownloadUrl(nextHref, base)
            if (hop === MAX_REDIRECTS) {
              throw new ReapiError(
                `Generated image download exceeded ${MAX_REDIRECTS} redirects.`,
                { status: 502, code: "redirect_limit_exceeded" },
              )
            }
            continue
          }

          if (!res.ok) {
            res.body?.cancel?.().catch(() => {})
            throw new ReapiError(`Failed to download generated image (HTTP ${res.status}).`, {
              status: 502,
              code: "cdn_http_error",
            })
          }

          bytes = await readBoundedBytes(res, effectiveMaxBytes, req.signal, "output_too_large")
          contentType = res.headers.get("content-type") || ""
        }
      } catch (err) {
        if (signal?.aborted) throw signal.reason ?? err
        if (err instanceof ReapiError || err instanceof ValidationError) throw err
        const reason = req.wasTimedOut()
          ? `Timed out downloading generated image after ${Math.round(safeTimeoutMs / 1000)}s.`
          : `Failed to download generated image: ${err?.message ?? err}`
        throw new ReapiError(reason, {
          status: req.wasTimedOut() ? 504 : 502,
          code: req.wasTimedOut() ? "cdn_timeout" : "cdn_network_error",
        })
      } finally {
        req.cleanup()
      }

      if (!bytes || bytes.byteLength === 0) {
        throw new ReapiError("Downloaded generated image was empty (0 bytes).", {
          status: 502,
          code: "invalid_upstream_media",
        })
      }
      return {
        bytes,
        contentType,
        url: currentUrl,
      }
    }
    throw new ReapiError("Generated image download failed after redirects.", {
      status: 502,
      code: "redirect_limit_exceeded",
    })
  }

  return {
    apiBaseUrl: base,
    maxDownloadBytes,
    notFoundGraceMs,
    verifyOutputUrl,
    getBalance,
    submitImageTask,
    getTask,
    pollTaskUntilDone,
    downloadImage,
  }
}
