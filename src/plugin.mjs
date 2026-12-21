import { createHash } from "node:crypto"
import { PLUGIN_MANAGED_KEYS, buildPluginModels } from "./catalog.mjs"
import {
  AMBIGUOUS_SUBMIT_COOLDOWN_MS,
  DEDUPE_MAX_ENTRIES,
  DEDUPE_TTL_MS,
  DEFAULT_POLL_TIMEOUT_MS,
  DNS_LOOKUP_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  KEYS_URL,
  LONG_POLL_TIMEOUT_MS,
  MAX_DOWNLOAD_BYTES,
  MAX_JSON_BODY_BYTES,
  MAX_MULTIPART_FIELDS,
  MAX_OUTPUT_URLS,
  MAX_PENDING_DEDUPE,
  MAX_TOTAL_DOWNLOAD_BYTES,
  MAX_URL_LENGTH,
  PROVIDER_ID,
  PROVIDER_NAME,
  WEBSITE_URL,
} from "./constants.mjs"
import {
  buildOpenAIImagesResponse,
  detectMediaType,
  mapWorkflowErrorCodeToHttpStatus,
  openAIErrorResponse,
  sanitizeRetryAfterHeader,
} from "./openai.mjs"
import { ReapiError, abortableSleep, createReapiClient, readBoundedBytes } from "./reapi.mjs"
import { createPluginTools } from "./tools.mjs"
import {
  ValidationError,
  normalizeAndValidateRequest,
  redactSecrets,
  resolveApiBaseUrl,
  trimTrailingChar,
} from "./validate.mjs"

const NON_FALLBACK_DOWNLOAD_CODES = new Set([
  "ssrf_blocked",
  "ssrf_dns_blocked",
  "invalid_upstream_url",
  "redirect_limit_exceeded",
  "invalid_redirect",
  "output_too_large",
  "invalid_upstream_media",
])

const PERMANENT_POLL_ERROR_CODES = new Set([
  "task_id_mismatch",
  "unexpected_redirect",
  "response_too_large",
])

const POST_SUBMIT_VERIFY_DOWNLOAD_BUDGET_MS = 60_000

const PROVIDER_OPTIONS = Object.freeze([
  {
    key: "official_only",
    label: "Official & direct channels only (hide Standard / Adobe)",
    description:
      "When enabled (default), exposes only official *-official token-billed tracks and native single-channel models (FLUX 3, Seedream 5.5, Qwen 3, Imagen 4, etc.), hiding low-cost reverse Standard and *-adobe variants. Uncheck to unlock all channels.",
    default: true,
    labels: {
      zh: "仅官方与原生直连通道（隐藏低价 Standard / Adobe）",
      "zh-TW": "僅官方與原生直連通道（隱藏低價 Standard / Adobe）",
    },
    descriptions: {
      zh: "默认开启：仅暴露 *-official 官方按 Token 通道及原生单通道生图模型（FLUX 3、Seedream 5.5、Qwen 3、Imagen 4、Midjourney 等），自动屏蔽低价 Standard 与 *-adobe 变体；取消勾选可解锁全部通道。",
      "zh-TW": "預設開啟：僅顯示 *-official 官方按 Token 通道及原生單通道生圖模型（FLUX 3、Seedream 5.5、Qwen 3、Imagen 4、Midjourney 等），自動屏蔽低價 Standard 與 *-adobe 變體；取消勾選即可解鎖全部通道。",
    },
  },
  {
    key: "return_url",
    label: "Return CDN URLs instead of base64",
    description:
      "Return reAPI's temporary CDN URLs instead of downloading images as base64. Keep off for OpenAI SDKs, Codex, and proper SVG MIME handling.",
    default: false,
    labels: {
      zh: "返回 CDN 链接而非 base64",
      "zh-TW": "回傳 CDN 連結而非 base64",
    },
    descriptions: {
      zh: "直接返回 reAPI 临时 CDN 链接，不下载并转为 b64_json。保持关闭以兼容 OpenAI SDK、Codex 以及正确保留 SVG 的 image/svg+xml MIME。",
      "zh-TW": "直接回傳 reAPI 臨時 CDN 連結，不下載並轉為 b64_json。保持關閉以相容 OpenAI SDK、Codex 及正確保留 SVG 的 image/svg+xml MIME。",
    },
  },
  {
    key: "moderation_low",
    label: "Default moderation: low",
    description:
      'Send moderation: "low" (less restrictive filtering) on GPT Image models when the caller omits moderation.',
    default: false,
    labels: {
      zh: "默认审核级别设为 low（GPT Image）",
      "zh-TW": "預設審核等級設為 low（GPT Image）",
    },
    descriptions: {
      zh: '调用方未指定 moderation 时，默认向 GPT Image 发送 moderation: "low"（更宽松的审核过滤）。',
      "zh-TW": '呼叫方未指定 moderation 時，預設向 GPT Image 發送 moderation: "low"（較寬鬆的審核過濾）。',
    },
  },
  {
    key: "long_poll_timeout",
    label: "Extended polling timeout (9 min)",
    description:
      "Extend polling deadline from 3 min to 9 min for 4K/8K/max jobs. Also raise Magpie Settings -> Image generation timeout past 5 min if needed.",
    default: false,
    labels: {
      zh: "延长轮询超时至 9 分钟",
      "zh-TW": "延長輪詢逾時至 9 分鐘",
    },
    descriptions: {
      zh: "将轮询等待上限从 3 分钟延长至 9 分钟（适合 4K/8K/max/多图）；若超过 5 分钟，请同步调大 Magpie 设置中的“图像生成超时”。",
      "zh-TW": "將輪詢等待上限從 3 分鐘延長至 9 分鐘（適合 4K/8K/max/多圖）；若超過 5 分鐘，請同步調大 Magpie 設定中的「圖像生成逾時」。",
    },
  },
  {
    key: "dedupe_identical",
    label: "Deduplicate in-flight retries",
    description:
      "Reuse an existing in-flight/timed-out reAPI task when an identical HTTP or MCP request is retried, preventing accidental double billing.",
    default: true,
    labels: {
      zh: "防重试重复提交去重",
      "zh-TW": "防重試重複提交去重",
    },
    descriptions: {
      zh: "相同请求在原任务进行中或超时重试时，自动复用已有 task_id 继续轮询而非重新提交，防止 SDK/客户端自动重试导致双倍扣费。",
      "zh-TW": "相同請求在原任務進行中或逾時重試時，自動複用已有 task_id 繼續輪詢而非重新提交，防止 SDK/用戶端自動重試導致雙倍扣費。",
    },
  },
])

function formatUsdFromCredits(credits) {
  const neg = credits < 0 ? "-" : ""
  const abs = Math.abs(credits)
  const usd = abs / 1000
  const formatted = Number.isInteger(abs) && abs % 10 === 0 ? usd.toFixed(2) : usd.toFixed(3)
  return `${neg}$${formatted}`
}

function extractRequestPathname(input) {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : typeof input?.url === "string"
          ? input.url
          : ""
  if (!rawUrl || rawUrl.length > MAX_URL_LENGTH) return ""
  try {
    const parsed = rawUrl.startsWith("/") ? new URL(rawUrl, "https://localhost") : new URL(rawUrl)
    return trimTrailingChar(parsed.pathname, 47 /* '/' */)
  } catch {
    return ""
  }
}

function getBodySource(reqInput, init) {
  if (init && "body" in init) return init.body
  if (reqInput instanceof Request) return reqInput.body
  return undefined
}

async function readBodyBytesBounded(reqInput, init, headers, maxBytes = MAX_JSON_BODY_BYTES, signal) {
  const clHeader = headers?.get?.("content-length")
  if (clHeader !== null && clHeader !== undefined && /^\d+$/.test(clHeader.trim())) {
    if (Number(clHeader.trim()) > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
  }

  const body = getBodySource(reqInput, init)
  if (body === undefined || body === null) return new Uint8Array(0)

  if (typeof body === "string") {
    const byteLen = Buffer.byteLength(body, "utf8")
    if (byteLen > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
    return new TextEncoder().encode(body)
  }
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
    return body
  }
  if (ArrayBuffer.isView(body)) {
    if (body.byteLength > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  }
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
    return new Uint8Array(body)
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    if (body.size > maxBytes) {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
  }

  try {
    return await readBoundedBytes(new Response(body), maxBytes, signal, "payload_too_large")
  } catch (err) {
    if (err instanceof ReapiError && err.code === "payload_too_large") {
      throw new ValidationError(`Request body exceeds maximum size of ${maxBytes} bytes.`, {
        status: 413,
        code: "payload_too_large",
      })
    }
    throw err
  }
}

function buildMultipartEditGuidanceError() {
  return openAIErrorResponse(
    400,
    'Use the Magpie MCP tool "reapi_image" with public HTTP(S) image_urls/mask_url/markup_url for edits. reAPI rejects binary/base64 uploads, and /v1/images/edits converts inputs to multipart binary.',
    {
      type: "invalid_request_error",
      code: "url_required_for_edit",
      param: "image_urls",
    },
  )
}

function parseFormDataEntries(form) {
  const obj = Object.create(null)
  const imageUrlFields = []
  let sawImageUrlsField = false
  let fieldCount = 0
  let totalBytes = 0

  for (const [key, value] of form.entries()) {
    fieldCount++
    if (fieldCount > MAX_MULTIPART_FIELDS) {
      throw new ValidationError(`Too many multipart form fields (max ${MAX_MULTIPART_FIELDS}).`, {
        status: 400,
      })
    }
    if (typeof value !== "string") {
      return { binaryUpload: true }
    }
    totalBytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8")
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      return { binaryUpload: true }
    }
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue
    }
    if (key === "image_urls" || key === "image_urls[]") {
      sawImageUrlsField = true
      const trimmed = value.trim()
      if (trimmed.startsWith("[")) {
        try {
          const parsed = JSON.parse(trimmed)
          if (Array.isArray(parsed)) {
            if (parsed.length > MAX_MULTIPART_FIELDS) {
              throw new ValidationError("Too many entries in image_urls.", { param: "image_urls" })
            }
            for (const entry of parsed) imageUrlFields.push(entry)
            continue
          }
        } catch (err) {
          if (err instanceof ValidationError) throw err
        }
      }
      imageUrlFields.push(value)
      continue
    }
    if (key === "image" || key === "image[]" || key === "images") {
      if (obj.images === undefined) obj.images = []
      if (Array.isArray(obj.images)) obj.images.push(value)
      continue
    }
    if (
      key === "n" ||
      key === "frame_count" ||
      key === "frame_duration_ms" ||
      key === "output_compression" ||
      key === "width" ||
      key === "height" ||
      key === "seed" ||
      key === "safety_tolerance" ||
      key === "stylize" ||
      key === "chaos" ||
      key === "weird"
    ) {
      const trimmed = value.trim()
      obj[key] = /^-?\d+$/.test(trimmed) ? Number(trimmed) : value
      continue
    }
    if (
      key === "watermark" ||
      key === "content_filter" ||
      key === "layer_decomposition" ||
      key === "prompt_extend" ||
      key === "google_search" ||
      key === "google_image_search" ||
      key === "grounding" ||
      key === "niji" ||
      key === "tile" ||
      key === "raw" ||
      key === "draft" ||
      key === "hd"
    ) {
      const lower = value.trim().toLowerCase()
      obj[key] = lower === "true" ? true : lower === "false" ? false : value
      continue
    }
    obj[key] = value
  }
  if (sawImageUrlsField) {
    obj.image_urls = imageUrlFields
  }
  return { binaryUpload: false, body: obj }
}

async function parseMultipartOrReject(reqInput, init, headers, contentTypeHeader, signal) {
  const bodySource = getBodySource(reqInput, init)
  if (typeof FormData !== "undefined" && bodySource instanceof FormData) {
    return parseFormDataEntries(bodySource)
  }

  let boundedBytes
  try {
    boundedBytes = await readBodyBytesBounded(reqInput, init, headers, MAX_JSON_BODY_BYTES, signal)
  } catch (err) {
    if (err instanceof ValidationError && err.status === 413) {
      return { binaryUpload: true }
    }
    throw err
  }
  if (boundedBytes.byteLength === 0) return { binaryUpload: true }

  const form = await new Response(boundedBytes, {
    headers: { "content-type": contentTypeHeader },
  }).formData()

  return parseFormDataEntries(form)
}

function makeDedupeKey(apiKey, payload) {
  return createHash("sha256")
    .update(apiKey)
    .update("\0")
    .update(JSON.stringify(payload))
    .digest("hex")
}

function awaitWithSignalAndBudget(promise, { signal, timeoutMs } = {}) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  }
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
  if (!signal && !hasTimeout) return promise

  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort)
      }
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    }
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true })
    }
    if (hasTimeout) {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(
          new ReapiError(
            "reAPI task submission exceeded caller wait budget; task may have been accepted. Check reAPI balance/dashboard or retry with deduplication enabled.",
            { status: 504, code: "submit_timeout", ambiguous: true },
          ),
        )
      }, timeoutMs)
      if (typeof timer.unref === "function") timer.unref()
    }
    promise.then(
      (val) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(val)
      },
      (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      },
    )
  })
}

export function createReapiImagePlugin({
  fetchFn,
  httpsRequestFn,
  apiBaseUrl,
  pollIntervalMs,
  sleepFn = abortableSleep,
  dnsLookup,
  proxyConfigured,
  maxDownloadBytes,
  maxTotalDownloadBytes = MAX_TOTAL_DOWNLOAD_BYTES,
  dedupeTtlMs = DEDUPE_TTL_MS,
  ambiguousCooldownMs = AMBIGUOUS_SUBMIT_COOLDOWN_MS,
  notFoundGraceMs,
} = {}) {
  return async (input = {}) => {
    const resolvedBase = resolveApiBaseUrl(apiBaseUrl)
    const reapiClient = createReapiClient({
      fetchFn,
      httpsRequestFn,
      apiBaseUrl: resolvedBase,
      pollIntervalMs,
      sleepFn,
      dnsLookup,
      proxyConfigured,
      maxDownloadBytes,
      notFoundGraceMs,
    })

    const knownAccountKeys = new Set([PROVIDER_ID])
    const accountAuthReaders = new Map()
    const inflightTasks = new Map()

    const releaseDedupeEntry = (key, entry) => {
      if (key && entry && inflightTasks.get(key) === entry) {
        inflightTasks.delete(key)
      }
    }

    const pruneDedupe = () => {
      const now = Date.now()
      const cutoff = now - dedupeTtlMs
      for (const [k, v] of inflightTasks.entries()) {
        if (v.state === "pending") continue
        if (v.state === "ambiguous_cooldown") {
          if (v.cooldownUntil <= now) inflightTasks.delete(k)
          continue
        }
        if (v.at < cutoff) inflightTasks.delete(k)
      }
      if (inflightTasks.size > DEDUPE_MAX_ENTRIES) {
        for (const [k, v] of inflightTasks.entries()) {
          if (inflightTasks.size <= DEDUPE_MAX_ENTRIES) break
          if (v.state === "pending") continue
          inflightTasks.delete(k)
        }
      }
    }

    const submitOrReuseTask = async (
      apiKey,
      payload,
      {
        signal,
        timeoutMs = HTTP_REQUEST_TIMEOUT_MS,
        dedupeEnabled = true,
        officialOnly = true,
        referenceUrls = null,
      } = {},
    ) => {
      const graceMs = reapiClient.notFoundGraceMs
      if (!dedupeEnabled) {
        const submitted = await reapiClient.submitImageTask(apiKey, payload, {
          signal,
          timeoutMs,
          officialOnly,
          referenceUrls,
        })
        return {
          submitted,
          dedupeHit: false,
          dedupeKey: "",
          entry: null,
          notFoundGraceUntil: Date.now() + graceMs,
        }
      }

      pruneDedupe()
      const dedupeKey = makeDedupeKey(apiKey, payload)
      const existing = inflightTasks.get(dedupeKey)
      if (existing) {
        if (existing.state === "submitted" && existing.taskId) {
          return {
            submitted: { id: existing.taskId, model: existing.model, status: "processing" },
            dedupeHit: true,
            dedupeKey,
            entry: existing,
            notFoundGraceUntil: existing.createdAt + graceMs,
          }
        }
        if (existing.state === "pending" && existing.promise) {
          const submitted = await awaitWithSignalAndBudget(existing.promise, { signal, timeoutMs })
          return {
            submitted,
            dedupeHit: true,
            dedupeKey,
            entry: existing,
            notFoundGraceUntil: existing.createdAt + graceMs,
          }
        }
        if (existing.state === "ambiguous_cooldown" && existing.cooldownUntil > Date.now()) {
          const waitSec = Math.max(1, Math.ceil((existing.cooldownUntil - Date.now()) / 1000))
          throw new ReapiError(
            `Blocked blind retry of an identical request whose previous submission failed with unknown status (${waitSec}s cooldown remaining). Check reAPI balance/dashboard before retrying, or disable dedupe_identical to force a new task.`,
            { status: 409, code: "ambiguous_submit_cooldown", ambiguous: true },
          )
        }
      }

      let pendingCount = 0
      for (const v of inflightTasks.values()) {
        if (v.state === "pending") pendingCount++
      }
      if (pendingCount >= MAX_PENDING_DEDUPE) {
        throw new ReapiError(
          `Too many concurrent in-flight submissions (max ${MAX_PENDING_DEDUPE}). Retry shortly.`,
          { status: 429, code: "too_many_pending_submissions" },
        )
      }

      const now = Date.now()
      const entry = {
        state: "pending",
        promise: null,
        taskId: null,
        model: null,
        createdAt: now,
        at: now,
        cooldownUntil: 0,
      }
      inflightTasks.set(dedupeKey, entry)

      const submitPromise = reapiClient
        .submitImageTask(apiKey, payload, {
          timeoutMs: HTTP_REQUEST_TIMEOUT_MS,
          officialOnly,
          referenceUrls,
        })
        .then(
          (submitted) => {
            entry.state = "submitted"
            entry.taskId = submitted.id
            entry.model = submitted.model
            entry.createdAt = Date.now()
            entry.at = entry.createdAt
            entry.promise = null
            return submitted
          },
          (err) => {
            if (err instanceof ReapiError && err.ambiguous && ambiguousCooldownMs > 0) {
              entry.state = "ambiguous_cooldown"
              entry.at = Date.now()
              entry.cooldownUntil = entry.at + ambiguousCooldownMs
              entry.promise = null
            } else {
              releaseDedupeEntry(dedupeKey, entry)
            }
            throw err
          },
        )
      submitPromise.catch(() => {})
      entry.promise = submitPromise

      const submitted = await awaitWithSignalAndBudget(submitPromise, { signal, timeoutMs })
      return {
        submitted,
        dedupeHit: false,
        dedupeKey,
        entry,
        notFoundGraceUntil: entry.createdAt + graceMs,
      }
    }

    const currentAccountSlot = () => {
      try {
        const acc = input?.magpie?.account?.(PROVIDER_ID)
        if (typeof acc === "string" && acc) return acc
      } catch {
        // Ignore host without magpie.account
      }
      return PROVIDER_ID
    }

    const readOptions = () => {
      try {
        if (typeof input?.magpie?.options === "function") {
          return input.magpie.options(PROVIDER_ID) ?? {}
        }
      } catch {
        // Ignore host capability mismatch
      }
      return {}
    }

    const readLockedKey = async (accountId) => {
      if (typeof input?.client?.auth?.lock !== "function") {
        return { supported: false, apiKey: "" }
      }
      try {
        const lockedKey = await input.client.auth.lock({ path: { id: accountId } }, (stored) => {
          if (stored?.type === "api" && typeof stored.key === "string") {
            return stored.key.trim()
          }
          return ""
        })
        return {
          supported: true,
          apiKey: typeof lockedKey === "string" ? lockedKey.trim() : "",
        }
      } catch {
        return { supported: true, apiKey: "" }
      }
    }

    const getApiKeyForTools = async (requestedAccount = "") => {
      const candidates = requestedAccount
        ? [requestedAccount]
        : [PROVIDER_ID, ...[...knownAccountKeys].filter((k) => k !== PROVIDER_ID)]

      if (typeof input?.client?.auth?.lock === "function") {
        for (const acct of candidates) {
          const res = await readLockedKey(acct)
          if (res.apiKey) {
            return {
              apiKey: res.apiKey,
              account: acct,
              hint: acct,
            }
          }
          accountAuthReaders.delete(acct)
        }
        return { apiKey: "", account: requestedAccount || PROVIDER_ID, hint: "" }
      }

      for (const acct of candidates) {
        const reader = accountAuthReaders.get(acct)
        if (typeof reader !== "function") continue
        try {
          const cur = await reader()
          if (cur?.type === "api" && typeof cur.key === "string" && cur.key.trim()) {
            const k = cur.key.trim()
            return {
              apiKey: k,
              account: acct,
              hint: acct,
            }
          }
          accountAuthReaders.delete(acct)
        } catch {
          // Fail closed if auth reader throws.
        }
      }
      return { apiKey: "", account: requestedAccount || PROVIDER_ID, hint: "" }
    }

    const handleImagesRequest = async (apiKey, reqInput, init) => {
      const method = String(init?.method ?? reqInput?.method ?? "POST").toUpperCase()
      const pathname = extractRequestPathname(reqInput)
      const isGenerations = pathname.endsWith("/images/generations")
      const isEdits = pathname.endsWith("/images/edits")

      if (method !== "POST" || (!isGenerations && !isEdits)) {
        return openAIErrorResponse(
          404,
          `reAPI image plugin only serves POST /images/generations and POST /images/edits (received ${method} ${pathname || "/"}).`,
          { type: "invalid_request_error", code: "unsupported_endpoint" },
        )
      }

      const signal = init?.signal ?? (reqInput instanceof Request ? reqInput.signal : undefined)
      const headers = new Headers(
        init?.headers ?? (reqInput instanceof Request ? reqInput.headers : undefined),
      )
      const ctRaw = headers.get("content-type") || ""
      const ctLower = ctRaw.toLowerCase()

      const bodySource = getBodySource(reqInput, init)
      const isDirectFormData = typeof FormData !== "undefined" && bodySource instanceof FormData

      let rawBody
      try {
        if (isDirectFormData || ctLower.includes("multipart/form-data")) {
          const parsed = await parseMultipartOrReject(reqInput, init, headers, ctRaw, signal)
          if (parsed.binaryUpload) {
            return buildMultipartEditGuidanceError()
          }
          rawBody = parsed.body
        } else {
          const bytes = await readBodyBytesBounded(reqInput, init, headers, MAX_JSON_BODY_BYTES, signal)
          const text = new TextDecoder("utf-8").decode(bytes)
          if (!text.trim()) {
            throw new ValidationError("Request body must be a non-empty JSON object.")
          }
          try {
            rawBody = JSON.parse(text)
          } catch {
            throw new ValidationError("Request body is not valid JSON.")
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err
        if (err instanceof ValidationError) {
          return openAIErrorResponse(err.status, err.message, {
            code: err.code,
            param: err.param,
            secrets: [apiKey],
          })
        }
        return openAIErrorResponse(400, `Failed to parse image request: ${err?.message ?? err}`, {
          secrets: [apiKey],
        })
      }

      const opts = readOptions()
      const officialOnly = opts.official_only !== false
      let normalized
      try {
        normalized = normalizeAndValidateRequest(rawBody, {
          officialOnly,
          defaultModerationLow: opts.moderation_low === true,
        })
      } catch (err) {
        if (err instanceof ValidationError) {
          return openAIErrorResponse(err.status, err.message, {
            code: err.code,
            param: err.param,
            secrets: [apiKey],
          })
        }
        return openAIErrorResponse(400, `Invalid image request: ${err?.message ?? err}`, {
          secrets: [apiKey],
        })
      }

      if (isEdits && !normalized.isEdit) {
        return openAIErrorResponse(
          400,
          "POST /images/edits requires at least one public HTTP(S) image URL in image_urls (or image/images).",
          { code: "missing_image_urls", param: "image_urls" },
        )
      }

      const pollTimeoutMs =
        opts.long_poll_timeout === true ? LONG_POLL_TIMEOUT_MS : DEFAULT_POLL_TIMEOUT_MS
      const wantUrl =
        normalized.responseFormat === "url" ||
        (normalized.responseFormat === null && opts.return_url === true)
      const dedupeEnabled = opts.dedupe_identical !== false

      let submitRes
      try {
        submitRes = await submitOrReuseTask(apiKey, normalized.payload, {
          signal,
          timeoutMs: HTTP_REQUEST_TIMEOUT_MS,
          dedupeEnabled,
          officialOnly,
          referenceUrls: normalized.referenceUrls,
        })
      } catch (err) {
        if (signal?.aborted) throw err
        if (err instanceof ValidationError) {
          return openAIErrorResponse(err.status, err.message, {
            code: err.code,
            param: err.param,
            secrets: [apiKey],
          })
        }
        if (err instanceof ReapiError) {
          const extraHeaders = { "x-should-retry": "false" }
          if (!err.ambiguous) {
            const safeRetry = sanitizeRetryAfterHeader(err.retryAfter)
            if (safeRetry) extraHeaders["retry-after"] = safeRetry
          }
          if (err.signIn) extraHeaders["x-magpie-sign-in"] = err.signIn
          return openAIErrorResponse(err.status, err.message, {
            type: err.status >= 500 ? "server_error" : "invalid_request_error",
            code: err.code !== null ? String(err.code) : null,
            extraHeaders,
            secrets: [apiKey],
          })
        }
        return openAIErrorResponse(
          502,
          `Submission error (status unknown; check balance before retrying): ${err?.message ?? err}`,
          {
            type: "server_error",
            extraHeaders: { "x-should-retry": "false" },
            secrets: [apiKey],
          },
        )
      }

      const { submitted, dedupeHit, dedupeKey, entry: dedupeEntry, notFoundGraceUntil } = submitRes

      const postSubmitHeaders = (extra = {}) => ({
        "x-reapi-task-id": submitted.id,
        "x-should-retry": "false",
        ...(dedupeHit ? { "x-reapi-dedup": "hit" } : {}),
        ...extra,
      })

      let pollResult
      try {
        pollResult = await reapiClient.pollTaskUntilDone(apiKey, submitted.id, {
          signal,
          timeoutMs: pollTimeoutMs,
          initialDelayMs: dedupeHit ? 0 : Math.min(2000, pollTimeoutMs),
          notFoundGraceUntil,
        })
      } catch (err) {
        if (signal?.aborted) throw err
        if (err instanceof ReapiError) {
          // Only release dedupe early if reAPI confirmed 404 past grace window; keep task_id
          // pinned for all other post-submit errors so SDK retries never double-bill.
          if (err.status === 404 && Date.now() >= notFoundGraceUntil) {
            releaseDedupeEntry(dedupeKey, dedupeEntry)
          }
          const extra = {}
          if (err.signIn) extra["x-magpie-sign-in"] = err.signIn
          return openAIErrorResponse(err.status, err.message, {
            type: err.status >= 500 ? "server_error" : "invalid_request_error",
            code: err.code !== null ? String(err.code) : null,
            extraHeaders: postSubmitHeaders(extra),
            secrets: [apiKey],
          })
        }
        return openAIErrorResponse(
          502,
          `Error polling reAPI task ${submitted.id}: ${err?.message ?? err}`,
          {
            type: "server_error",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }

      if (pollResult.state === "timeout") {
        const waitedSec = Math.round(pollTimeoutMs / 1000)
        return openAIErrorResponse(
          504,
          `reAPI task ${submitted.id} still "${pollResult.lastStatus}" after ${waitedSec}s. Do NOT resubmit (risk of double billing). Poll task_id "${submitted.id}" free via reapi_image_task, or enable long_poll_timeout.`,
          {
            type: "server_error",
            code: "task_poll_timeout",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }

      if (pollResult.state === "failed") {
        // Release dedupe ONLY if credits were confirmed refunded; if credits were retained
        // or refund status is unknown, keep dedupe entry so blind SDK retries do not double-bill.
        if (pollResult.refunded === true) {
          releaseDedupeEntry(dedupeKey, dedupeEntry)
        }
        const status = mapWorkflowErrorCodeToHttpStatus(pollResult.errorCode)
        const refundNote =
          pollResult.refunded === true
            ? " [credits refunded]"
            : pollResult.refunded === false
              ? ` [${pollResult.chargedCredits} credits retained]`
              : ""
        const codePart = pollResult.errorCode != null ? ` (code ${pollResult.errorCode})` : ""
        return openAIErrorResponse(
          status,
          `reAPI task ${submitted.id} failed${codePart}${refundNote}: ${pollResult.errorMessage}`,
          {
            type: status >= 500 ? "server_error" : "invalid_request_error",
            code: pollResult.errorCode != null ? String(pollResult.errorCode) : "task_failed",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }

      const task = pollResult.task
      const rawUrls = Array.isArray(task?.output?.image_urls) ? task.output.image_urls : []
      if (rawUrls.length === 0) {
        return openAIErrorResponse(
          502,
          `reAPI task ${submitted.id} completed but returned no output.image_urls.`,
          {
            type: "server_error",
            code: "80004",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }
      if (rawUrls.length > MAX_OUTPUT_URLS) {
        return openAIErrorResponse(
          502,
          `reAPI task ${submitted.id} returned ${rawUrls.length} output URLs (max allowed: ${MAX_OUTPUT_URLS}).`,
          {
            type: "server_error",
            code: "too_many_outputs",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }

      const postSubmitDeadlineMs = Date.now() + POST_SUBMIT_VERIFY_DOWNLOAD_BUDGET_MS

      const safeUrls = []
      try {
        for (const u of rawUrls) {
          const remVerifyMs = postSubmitDeadlineMs - Date.now()
          if (remVerifyMs <= 0) {
            throw new ReapiError(
              `Timed out verifying output URLs for reAPI task ${submitted.id}.`,
              { status: 504, code: "verify_timeout" },
            )
          }
          safeUrls.push(
            await reapiClient.verifyOutputUrl(u, {
              signal,
              timeoutMs: Math.min(DNS_LOOKUP_TIMEOUT_MS, remVerifyMs),
            }),
          )
        }
      } catch (err) {
        if (signal?.aborted) throw err
        return openAIErrorResponse(
          err?.status === 504 ? 504 : 502,
          `Blocked unsafe output URL from reAPI task ${submitted.id}: ${err?.message ?? err}`,
          {
            type: "server_error",
            code: err?.code ?? "invalid_upstream_url",
            extraHeaders: postSubmitHeaders(),
            secrets: [apiKey],
          },
        )
      }

      const successHeaders = dedupeHit ? { "x-reapi-dedup": "hit" } : {}

      if (wantUrl) {
        releaseDedupeEntry(dedupeKey, dedupeEntry)
        return buildOpenAIImagesResponse({
          task,
          taskId: submitted.id,
          items: safeUrls.map((url) => ({ url })),
          outputFormat: normalized.outputFormat,
          returnUrl: true,
          extraHeaders: successHeaders,
        })
      }

      const singleFileMaxBytes = reapiClient.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES
      const downloadedItems = []
      let totalDownloadedBytes = 0
      for (const url of safeUrls) {
        const remainingBytes = maxTotalDownloadBytes - totalDownloadedBytes
        const remainingBudgetMs = postSubmitDeadlineMs - Date.now()
        if (remainingBytes <= 0 || remainingBudgetMs < 1500) {
          downloadedItems.push({ url })
          continue
        }

        const cappedByAggregate = totalDownloadedBytes > 0 && remainingBytes < singleFileMaxBytes
        let item = null
        let fatalErr = null
        for (let attempt = 0; attempt < 2; attempt++) {
          const hopTimeoutMs = Math.min(DOWNLOAD_TIMEOUT_MS, Math.max(1000, postSubmitDeadlineMs - Date.now()))
          try {
            const dl = await reapiClient.downloadImage(url, {
              signal,
              timeoutMs: hopTimeoutMs,
              maxBytes: remainingBytes,
            })
            const mediaType = detectMediaType(dl.bytes, {
              contentType: dl.contentType,
              url: dl.url,
              requestedFormat: normalized.outputFormat,
              strict: true,
            })
            item = { ...dl, mediaType }
            break
          } catch (err) {
            if (signal?.aborted) throw err
            if (err?.code === "output_too_large" && cappedByAggregate) {
              item = null
              break
            }
            if (NON_FALLBACK_DOWNLOAD_CODES.has(err?.code)) {
              fatalErr = err
              break
            }
            if (err?.code === "cdn_timeout") {
              break
            }
            if (attempt === 0 && postSubmitDeadlineMs - Date.now() > 2000) {
              await sleepFn(500, signal)
            } else {
              break
            }
          }
        }

        if (fatalErr) {
          return openAIErrorResponse(
            502,
            `Blocked output download for reAPI task ${submitted.id}: ${fatalErr.message}`,
            {
              type: "server_error",
              code: fatalErr.code,
              extraHeaders: postSubmitHeaders(),
              secrets: [apiKey],
            },
          )
        }

        if (item) {
          totalDownloadedBytes += item.bytes.byteLength
          downloadedItems.push(item)
        } else {
          downloadedItems.push({ url })
        }
      }

      releaseDedupeEntry(dedupeKey, dedupeEntry)
      return buildOpenAIImagesResponse({
        task,
        taskId: submitted.id,
        items: downloadedItems,
        outputFormat: normalized.outputFormat,
        returnUrl: false,
        extraHeaders: successHeaders,
      })
    }

    return {
      config: async (cfg) => {
        cfg.provider ??= {}
        const prev =
          cfg.provider[PROVIDER_ID] && typeof cfg.provider[PROVIDER_ID] === "object"
            ? cfg.provider[PROVIDER_ID]
            : {}
        const officialOnly = readOptions().official_only !== false
        const activeModels = buildPluginModels({ officialOnly })

        // Preserve any unrelated custom user-defined models while cleanly refreshing
        // plugin-managed keys so toggling `official_only` never leaves stale entries behind.
        const mergedModels = {}
        for (const [k, v] of Object.entries(prev.models ?? {})) {
          if (!PLUGIN_MANAGED_KEYS.has(k)) {
            mergedModels[k] = v
          }
        }
        for (const [id, def] of Object.entries(activeModels)) {
          mergedModels[id] = { ...(prev.models?.[id] ?? {}), ...def }
        }

        cfg.provider[PROVIDER_ID] = {
          ...prev,
          name: prev.name || PROVIDER_NAME,
          npm: prev.npm || "@ai-sdk/openai-compatible",
          api: resolvedBase,
          website: prev.website || WEBSITE_URL,
          keysUrl: prev.keysUrl || KEYS_URL,
          models: mergedModels,
        }
      },

      auth: {
        provider: PROVIDER_ID,
        keysUrl: KEYS_URL,
        maxConcurrency: 8,
        options: PROVIDER_OPTIONS,
        methods: [
          {
            type: "api",
            label: "reAPI API Key",
            labels: {
              zh: "reAPI API 密钥",
              "zh-TW": "reAPI API 金鑰",
            },
            placeholder: "Paste key from reapi.ai/settings/apikeys",
          },
        ],

        async usage(getAuth, _provider, opts) {
          const slot = currentAccountSlot()
          const auth = await getAuth()
          const apiKey = auth?.type === "api" && typeof auth.key === "string" ? auth.key.trim() : ""
          if (!apiKey) {
            accountAuthReaders.delete(slot)
            return { error: "Not signed in to reAPI", signIn: "expired" }
          }
          knownAccountKeys.add(slot)
          accountAuthReaders.set(slot, getAuth)
          const officialOnly = readOptions().official_only !== false
          try {
            const { balance } = await reapiClient.getBalance(apiKey, { signal: opts?.signal })
            const usdText = formatUsdFromCredits(balance)
            const creditsText = `${balance.toLocaleString("en-US")} cr`
            return {
              kind: "balance",
              plan: officialOnly ? "Official & Direct" : "All Image Channels",
              balance: `${usdText} (${creditsText})`,
              windows: [
                {
                  name: "reAPI Credits",
                  balance: Math.max(0, balance),
                  unit: "credits",
                  balanceText: `${usdText} (${creditsText})`,
                },
              ],
            }
          } catch (err) {
            if (opts?.signal?.aborted) throw err
            const msg = redactSecrets(err?.message ?? String(err), [apiKey])
            if (err?.signIn === "expired" || err?.status === 401) {
              return { error: msg, signIn: "expired" }
            }
            return { error: msg }
          }
        },

        async loader(getAuth) {
          const slot = currentAccountSlot()
          const auth = await getAuth()
          if (auth?.type !== "api" || typeof auth.key !== "string" || !auth.key.trim()) {
            accountAuthReaders.delete(slot)
            return {}
          }
          const initialKey = auth.key.trim()
          knownAccountKeys.add(slot)
          accountAuthReaders.set(slot, getAuth)
          return {
            apiKey: initialKey,
            baseURL: resolvedBase,
            async fetch(reqInput, init) {
              let activeKey = ""
              try {
                const cur = await getAuth()
                if (cur?.type === "api" && typeof cur.key === "string" && cur.key.trim()) {
                  activeKey = cur.key.trim()
                }
              } catch {
                activeKey = ""
              }
              if (!activeKey) {
                accountAuthReaders.delete(slot)
                return openAIErrorResponse(401, "reAPI account is signed out.", {
                  type: "authentication_error",
                  code: "signed_out",
                  extraHeaders: { "x-magpie-sign-in": "expired" },
                })
              }
              return handleImagesRequest(activeKey, reqInput, init)
            },
          }
        },
      },

      tool: createPluginTools({
        reapiClient,
        getApiKey: getApiKeyForTools,
        getOptions: readOptions,
        submitOrReuseTask,
        releaseDedupeEntry,
        sleepFn,
      }),
    }
  }
}
