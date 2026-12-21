import { listVisibleModels } from "./catalog.mjs"
import {
  DEFAULT_MODEL,
  DEFAULT_TOOL_WAIT_SECONDS,
  DNS_LOOKUP_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  MAX_GIF_DURATION_MS,
  MAX_GIF_FRAMES,
  MAX_IMAGE_URLS,
  MAX_N,
  MAX_OUTPUT_URLS,
  MAX_TOOL_BASE64_BYTES,
  MAX_TOOL_WAIT_SECONDS,
  MIN_GIF_DURATION_MS,
  MIN_GIF_FRAMES,
} from "./constants.mjs"
import {
  detectMediaType,
  formatFromMediaType,
  mapBillingToOpenAIUsage,
  sanitizeBilling,
  toBase64,
} from "./openai.mjs"
import { ReapiError, abortableSleep } from "./reapi.mjs"
import {
  ValidationError,
  normalizeAndValidateRequest,
  redactSecrets,
  validateAccountKey,
  validateTaskId,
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

class ToolBudgetExhaustedError extends Error {
  constructor(message) {
    super(message)
    this.name = "ToolBudgetExhaustedError"
  }
}

const GEN_TOOL_KEYS = new Set([
  "model",
  "prompt",
  "image_urls",
  "mask_url",
  "markup_url",
  "size",
  "aspect_ratio",
  "resolution",
  "width",
  "height",
  "area",
  "quality",
  "complexity",
  "background",
  "output_format",
  "output_compression",
  "frame_count",
  "frame_duration_ms",
  "n",
  "moderation",
  "negative_prompt",
  "seed",
  "thinking_level",
  "google_search",
  "google_image_search",
  "task",
  "grounding",
  "safety_tolerance",
  "prompt_extend",
  "watermark",
  "content_filter",
  "layer_decomposition",
  "version",
  "speed",
  "style",
  "niji",
  "stylize",
  "chaos",
  "weird",
  "tile",
  "raw",
  "draft",
  "hd",
  "cref",
  "sref",
  "dref",
  "wait_seconds",
  "return_base64",
  "account",
])

const TASK_TOOL_KEYS = new Set([
  "task_id",
  "wait_seconds",
  "return_base64",
  "output_format",
  "account",
])

const MODELS_TOOL_KEYS = new Set(["vendor", "include_all"])

function assertKnownKeys(raw, allowedSet, toolName) {
  const unknown = Object.keys(raw).filter((k) => !allowedSet.has(k))
  if (unknown.length === 0) return
  const hints = []
  if (
    unknown.includes("reference_images") ||
    unknown.includes("image_url") ||
    unknown.includes("image") ||
    unknown.includes("images")
  ) {
    hints.push('use "image_urls" (array of public HTTP(S) URLs) for reference images')
  }
  if (unknown.includes("format")) {
    hints.push('use "output_format" instead of "format"')
  }
  const suffix = hints.length > 0 ? ` (${hints.join("; ")})` : ""
  throw new ValidationError(
    `Unknown argument(s) for ${toolName}: ${unknown.join(", ")}${suffix}.`,
    { param: unknown[0] },
  )
}

function parseWaitSeconds(raw, { min = 1, defaultValue = DEFAULT_TOOL_WAIT_SECONDS } = {}) {
  if (raw === undefined || raw === null) return defaultValue
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > MAX_TOOL_WAIT_SECONDS) {
    throw new ValidationError(
      `wait_seconds must be an integer between ${min} and ${MAX_TOOL_WAIT_SECONDS} (kept below typical 60s MCP client timeouts).`,
      { param: "wait_seconds" },
    )
  }
  return raw
}

function parseReturnBase64(raw) {
  if (raw === undefined || raw === null) return false
  if (typeof raw !== "boolean") {
    throw new ValidationError("return_base64 must be a boolean.", { param: "return_base64" })
  }
  return raw
}

function formatCompletedPayload(
  task,
  taskId,
  items,
  outputFormat,
  returnBase64,
  { accountHint = "", base64OmittedReason = "" } = {},
) {
  const usage = mapBillingToOpenAIUsage(task)
  const credits = Number.isFinite(task?.usage?.credits) ? task.usage.credits : null
  const billing = sanitizeBilling(task?.billing)
  const resolvedFormat = items[0]?.format || outputFormat || "unknown"
  const hasBase64 = returnBase64 && items.some((i) => typeof i.b64 === "string")
  return {
    status: "completed",
    task_id: taskId,
    model: task?.model ?? null,
    output_format: resolvedFormat,
    image_urls: items.map((i) => i.url),
    ...(hasBase64
      ? {
          data: items.map((i) => ({
            url: i.url,
            media_type: i.mediaType,
            ...(i.b64 ? { b64_json: i.b64 } : {}),
          })),
        }
      : {}),
    ...(base64OmittedReason ? { base64_omitted_reason: base64OmittedReason } : {}),
    credits,
    billing,
    ...(usage ? { usage } : {}),
    ...(accountHint ? { account_hint: accountHint } : {}),
    note: "reAPI output URLs expire; download or mirror the files if you need to keep them long term.",
  }
}

async function resolveCompletedOutput(
  reapiClient,
  task,
  taskId,
  { outputFormat = "", returnBase64 = false, signal, deadlineMs = null, sleepFn = abortableSleep } = {},
) {
  const rawUrls = Array.isArray(task?.output?.image_urls) ? task.output.image_urls : []
  if (rawUrls.length === 0) {
    if (Array.isArray(task?.output?.video_urls) || Array.isArray(task?.output?.audio_urls)) {
      throw new ReapiError(
        `reAPI task ${taskId} is not an image task (output contains video/audio URLs instead of image_urls).`,
        { status: 400, code: "non_image_task", taskId },
      )
    }
    throw new ReapiError(`reAPI task ${taskId} completed without any output.image_urls.`, {
      status: 502,
      code: 80004,
      taskId,
    })
  }
  if (rawUrls.length > MAX_OUTPUT_URLS) {
    throw new ReapiError(
      `reAPI task ${taskId} returned ${rawUrls.length} output URLs (max allowed: ${MAX_OUTPUT_URLS}).`,
      { status: 502, code: "too_many_outputs", taskId },
    )
  }

  const safeUrls = []
  for (const u of rawUrls) {
    const remVerifyMs = deadlineMs !== null ? deadlineMs - Date.now() : DNS_LOOKUP_TIMEOUT_MS
    if (deadlineMs !== null && remVerifyMs <= 0) {
      throw new ToolBudgetExhaustedError(
        `Tool wait budget expired before output URL verification finished for task ${taskId}.`,
      )
    }
    try {
      safeUrls.push(
        await reapiClient.verifyOutputUrl(u, {
          signal,
          timeoutMs: Math.min(DNS_LOOKUP_TIMEOUT_MS, remVerifyMs),
        }),
      )
    } catch (err) {
      if (signal?.aborted) throw err
      if (deadlineMs !== null && Date.now() >= deadlineMs && err?.code === "ssrf_dns_blocked") {
        throw new ToolBudgetExhaustedError(
          `Tool wait budget expired during DNS verification for task ${taskId}.`,
        )
      }
      throw err
    }
  }

  const effectiveHintFormat = outputFormat || (typeof task?.output_format === "string" ? task.output_format : "")
  let shouldDownload = returnBase64
  let base64OmittedReason = ""

  if (shouldDownload && deadlineMs !== null && deadlineMs - Date.now() < 1500) {
    shouldDownload = false
    base64OmittedReason =
      "Insufficient remaining tool wait budget for base64 download; returning verified image_urls directly."
  }

  const items = []
  let totalBytes = 0

  for (const url of safeUrls) {
    if (!shouldDownload) {
      const mediaType = detectMediaType(null, { url, requestedFormat: effectiveHintFormat })
      const inferredFormat = formatFromMediaType(mediaType, effectiveHintFormat || "")
      items.push({
        url,
        mediaType,
        format: inferredFormat || "unknown",
      })
      continue
    }

    const remainingMs = deadlineMs !== null ? deadlineMs - Date.now() : 30_000
    if (deadlineMs !== null && remainingMs < 1500) {
      base64OmittedReason =
        base64OmittedReason ||
        "Tool wait budget nearly exhausted; remaining outputs returned as verified image_urls."
      const mediaType = detectMediaType(null, { url, requestedFormat: effectiveHintFormat })
      items.push({
        url,
        mediaType,
        format: formatFromMediaType(mediaType, effectiveHintFormat || "") || "unknown",
      })
      continue
    }

    const remainingBytes = MAX_TOOL_BASE64_BYTES - totalBytes
    if (remainingBytes <= 0) {
      base64OmittedReason = `Inline base64 exceeded ${Math.round(MAX_TOOL_BASE64_BYTES / (1024 * 1024))} MiB cap; remaining outputs returned as verified image_urls.`
      const mediaType = detectMediaType(null, { url, requestedFormat: effectiveHintFormat })
      items.push({
        url,
        mediaType,
        format: formatFromMediaType(mediaType, effectiveHintFormat || "") || "unknown",
      })
      continue
    }

    let downloaded = null
    let lastErr = null
    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptMs = deadlineMs !== null ? deadlineMs - Date.now() : 30_000
      if (deadlineMs !== null && attemptMs < 500) break
      try {
        downloaded = await reapiClient.downloadImage(url, {
          signal,
          timeoutMs: attemptMs,
          maxBytes: remainingBytes,
        })
        break
      } catch (err) {
        if (signal?.aborted) throw err
        if (NON_FALLBACK_DOWNLOAD_CODES.has(err?.code)) {
          if (err.code === "output_too_large") {
            base64OmittedReason = `Output exceeded ${Math.round(MAX_TOOL_BASE64_BYTES / (1024 * 1024))} MiB inline base64 limit; returning verified image_urls instead.`
            downloaded = null
            lastErr = null
            break
          }
          throw err
        }
        lastErr = err
        if (err?.code === "cdn_timeout") break
        if (attempt === 0 && (deadlineMs === null || deadlineMs - Date.now() > 2000)) {
          await sleepFn(500, signal)
        } else {
          break
        }
      }
    }

    if (downloaded) {
      const mediaType = detectMediaType(downloaded.bytes, {
        contentType: downloaded.contentType,
        url: downloaded.url,
        requestedFormat: effectiveHintFormat,
        strict: true,
      })
      totalBytes += downloaded.bytes.byteLength
      items.push({
        url: downloaded.url,
        mediaType,
        format: formatFromMediaType(mediaType, effectiveHintFormat || "png"),
        b64: toBase64(downloaded.bytes),
      })
    } else {
      if (lastErr && !base64OmittedReason) {
        base64OmittedReason = `CDN download failed (${lastErr.message}); returning verified image_urls so paid results are preserved.`
      }
      const mediaType = detectMediaType(null, { url, requestedFormat: effectiveHintFormat })
      items.push({
        url,
        mediaType,
        format: formatFromMediaType(mediaType, effectiveHintFormat || "") || "unknown",
      })
    }
  }

  return { items, base64OmittedReason }
}

function formatFailedPayload(result, apiKey, accountHint = "") {
  const billing = sanitizeBilling(result.task?.billing)
  return {
    status: "failed",
    task_id: result.task?.id ?? null,
    model: result.task?.model ?? null,
    error: {
      code: result.errorCode,
      message: redactSecrets(result.errorMessage, [apiKey]),
    },
    credits_charged: result.chargedCredits,
    refunded: result.refunded,
    ...(billing ? { billing } : {}),
    ...(accountHint ? { account_hint: accountHint } : {}),
  }
}

function formatProcessingPayload(taskId, model, status, waitSeconds, accountHint = "") {
  return {
    status: status || "processing",
    task_id: taskId,
    ...(model ? { model } : {}),
    ...(accountHint ? { account_hint: accountHint } : {}),
    do_not_resubmit: true,
    message: `Task ${taskId} is still "${status || "processing"}" on reAPI after ${waitSeconds}s. Poll it free with reapi_image_task using this task_id. Do NOT re-submit or you may be billed twice.`,
  }
}

function formatPostSubmitErrorPayload(taskId, model, err, apiKey, accountHint = "") {
  return {
    status: "unknown",
    task_id: taskId,
    ...(model ? { model } : {}),
    ...(accountHint ? { account_hint: accountHint } : {}),
    do_not_resubmit: true,
    error: redactSecrets(err?.message ?? String(err), [apiKey]),
    message: `Task ${taskId} was already submitted to reAPI, but polling/download encountered an error. Do NOT re-submit (risk of duplicate billing); call reapi_image_task with this task_id to check its status for free.`,
  }
}

export function createPluginTools({
  reapiClient,
  getApiKey,
  getOptions,
  submitOrReuseTask,
  releaseDedupeEntry = () => {},
  sleepFn = abortableSleep,
}) {
  return {
    reapi_image: {
      description:
        "Generate or edit images using any reAPI image model (GPT Image 2.6 Sunburst/Flare, Nano Banana 3/2.1, Gemini Image, Seedream 5.5, FLUX 3/2, Qwen Image 3.0, Wan 2.7, Imagen 4, Grok Imagine 2.0, Midjourney, Kling, MiniMax, MAI, Muse, Z-Image). Respects Magpie's `official_only` option (default ON: official token-billed & direct single-channel models only; hides Standard/Adobe tracks). Supports exact 4K resolutions, complexity, native SVG/GIF, and storage-agnostic URL-based editing (public HTTP(S) URLs only; no data: URIs). Returns task_id if still processing after wait_seconds for free follow-up via reapi_image_task.",
      args: {
        type: "object",
        required: ["prompt"],
        additionalProperties: false,
        properties: {
          model: {
            type: "string",
            default: DEFAULT_MODEL,
            description:
              'reAPI image model ID (default "gpt-image-2.6-sunburst-official"). Call reapi_image_models to list all active models and channels.',
          },
          prompt: {
            type: "string",
            description: "Detailed generation or edit prompt.",
          },
          image_urls: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: MAX_IMAGE_URLS,
            description:
              "Optional public HTTP(S) reference image URLs for image-to-image editing (automatically mapped to each model's wire field). No data: URIs or credentials.",
          },
          mask_url: {
            type: "string",
            description: "Optional public PNG mask URL (GPT Image, Nano Banana, Midjourney).",
          },
          markup_url: {
            type: "string",
            description: "Optional public transparent PNG markup URL (GPT Image 2.6 only; cannot combine with mask_url).",
          },
          size: {
            type: "string",
            description:
              'Output size: "auto", exact "WIDTHxHEIGHT" (e.g. "3840x2160"), aspect ratio ("16:9"), or tier ("1K"/"2K"/"4K"). Automatically adapted to each model family.',
          },
          aspect_ratio: {
            type: "string",
            description: 'Optional aspect ratio (e.g. "16:9", "1:1", "3:4", "auto").',
          },
          resolution: {
            type: "string",
            description: 'Optional resolution tier (e.g. "1K", "2K", "4K", "8k", "768sq", "0.5k", "auto").',
          },
          width: { type: "integer", description: "Optional explicit pixel width (Z-Image / MAI-Image)." },
          height: { type: "integer", description: "Optional explicit pixel height (Z-Image / MAI-Image)." },
          area: { type: "string", enum: ["1K", "2K", "4K"], description: "Optional area tier (MiniMax H3 Image)." },
          quality: {
            type: "string",
            enum: ["auto", "low", "medium", "high", "xhigh", "max"],
            description: "Quality tier (GPT Image / Grok Official).",
          },
          complexity: {
            type: "string",
            enum: ["low", "medium", "high"],
            description: 'Planning complexity (GPT Image 2.6; no extra fee). Use "low" for surgical edits.',
          },
          background: {
            type: "string",
            enum: ["auto", "opaque", "transparent"],
            description: "Background mode (GPT Image, Nano Banana, Seedream, MAI-Image).",
          },
          output_format: {
            type: "string",
            enum: ["png", "jpeg", "gif", "svg", "webp"],
            description: 'Output format ("png", "jpeg", "gif" [GPT 2.6], "svg" [GPT 2.6 / Nano Banana 3], "webp").',
          },
          output_compression: {
            type: "integer",
            minimum: 0,
            maximum: 100,
            description: "JPEG compression quality 0–100.",
          },
          frame_count: {
            type: "integer",
            minimum: MIN_GIF_FRAMES,
            maximum: MAX_GIF_FRAMES,
            description: "Animated GIF frame count 2–16 (GPT Image 2.6 gif only).",
          },
          frame_duration_ms: {
            type: "integer",
            minimum: MIN_GIF_DURATION_MS,
            maximum: MAX_GIF_DURATION_MS,
            description: "Milliseconds per GIF frame 20–60000 (GPT Image 2.6 gif only).",
          },
          n: {
            type: "integer",
            minimum: 1,
            maximum: MAX_N,
            description: "Number of images to generate (capped per model). Each image is billed.",
          },
          moderation: { type: "string", enum: ["auto", "low"], description: "Moderation level (GPT Image)." },
          negative_prompt: { type: "string", description: "Optional negative prompt (Qwen / Wan / Midjourney)." },
          seed: { type: "integer", description: "Optional random seed (Qwen / Wan / Z-Image / Midjourney)." },
          thinking_level: {
            type: "string",
            enum: ["minimal", "medium", "high"],
            description: "Optional thinking level (Nano Banana 3).",
          },
          google_search: { type: "boolean", description: "Enable Google Search grounding (Nano Banana / Gemini)." },
          google_image_search: { type: "boolean", description: "Enable Google Image Search grounding (Nano Banana / Gemini)." },
          task: {
            type: "string",
            enum: ["generate", "upscale", "svg_layering"],
            description: "Optional task mode (Nano Banana 3).",
          },
          grounding: { type: "boolean", description: "Enable search grounding (FLUX 3 Image)." },
          safety_tolerance: { type: "integer", minimum: 0, maximum: 6, description: "Safety tolerance (FLUX)." },
          prompt_extend: { type: "boolean", description: "Enable prompt expansion (Qwen / Wan / Z-Image)." },
          watermark: { type: "boolean", description: "Include watermark (Seedream / Wan / Kling)." },
          content_filter: { type: "boolean", description: "Content moderation toggle (Seedream / Qwen / Muse)." },
          layer_decomposition: { type: "boolean", description: "Enable layer decomposition (Seedream 5.5)." },
          version: { type: "string", description: "Midjourney version (e.g. 8.2, 8.1, 7)." },
          speed: { type: "string", enum: ["relax", "fast", "turbo"], description: "Midjourney speed tier." },
          style: { type: "string", description: "Midjourney style parameter." },
          niji: { type: "boolean", description: "Enable Midjourney Niji mode." },
          stylize: { type: "integer", minimum: 0, maximum: 1000, description: "Midjourney stylize 0–1000." },
          chaos: { type: "integer", minimum: 0, maximum: 100, description: "Midjourney chaos 0–100." },
          weird: { type: "integer", minimum: 0, maximum: 3000, description: "Midjourney weird 0–3000." },
          tile: { type: "boolean", description: "Midjourney seamless tile." },
          raw: { type: "boolean", description: "Midjourney raw mode." },
          draft: { type: "boolean", description: "Midjourney draft mode." },
          hd: { type: "boolean", description: "Midjourney HD mode." },
          cref: { type: "string", description: "Midjourney character reference public URL." },
          sref: { type: "string", description: "Midjourney style reference public URL." },
          dref: { type: "string", description: "Midjourney depth reference public URL." },
          wait_seconds: {
            type: "integer",
            minimum: 1,
            maximum: MAX_TOOL_WAIT_SECONDS,
            default: DEFAULT_TOOL_WAIT_SECONDS,
            description:
              "Total seconds budget across submit, polling, and download before returning task_id for free follow-up polling (1–45, default 35).",
          },
          return_base64: {
            type: "boolean",
            default: false,
            description:
              "When true, downloads output files (up to 8 MiB aggregate) and includes base64 data in JSON (default false: returns verified output URLs and billing only).",
          },
          account: {
            type: "string",
            description: 'Optional Magpie account slot (e.g. "reapi" or "reapi#<slot>"). Defaults to primary account.',
          },
        },
      },
      async execute(args, ctx) {
        const raw = args && typeof args === "object" && !Array.isArray(args) ? args : {}
        assertKnownKeys(raw, GEN_TOOL_KEYS, "reapi_image")

        const requestedAccount = validateAccountKey(raw.account)
        const waitSeconds = parseWaitSeconds(raw.wait_seconds, {
          min: 1,
          defaultValue: DEFAULT_TOOL_WAIT_SECONDS,
        })
        const returnBase64 = parseReturnBase64(raw.return_base64)
        const opts = getOptions()
        const officialOnly = opts.official_only !== false
        const normalized = normalizeAndValidateRequest(
          {
            ...raw,
            model: raw.model ?? DEFAULT_MODEL,
          },
          {
            officialOnly,
            defaultModerationLow: opts.moderation_low === true,
          },
        )

        const authResult = await getApiKey(requestedAccount)
        const apiKey = typeof authResult === "string" ? authResult : authResult?.apiKey || ""
        const accountHint =
          typeof authResult === "object" && authResult?.account
            ? authResult.account
            : requestedAccount || "reapi"
        if (!apiKey) {
          throw new Error(
            requestedAccount
              ? `reAPI account "${requestedAccount}" is not signed in.`
              : 'reAPI is not signed in. Add your API key in Magpie ("magpie plugin login reapi" or Providers -> reAPI (Image Generation)).',
          )
        }

        const startMs = Date.now()
        const hardDeadlineMs = startMs + waitSeconds * 1000
        const submitBudgetMs = Math.min(HTTP_REQUEST_TIMEOUT_MS, Math.max(250, hardDeadlineMs - Date.now()))
        const dedupeEnabled = opts.dedupe_identical !== false

        let submitted
        let dedupeHit = false
        let dedupeKey = ""
        let dedupeEntry = null
        let notFoundGraceUntil = Date.now() + (reapiClient.notFoundGraceMs ?? 10_000)
        try {
          if (typeof submitOrReuseTask === "function") {
            const res = await submitOrReuseTask(apiKey, normalized.payload, {
              signal: ctx?.abort,
              timeoutMs: submitBudgetMs,
              dedupeEnabled,
              officialOnly,
              referenceUrls: normalized.referenceUrls,
            })
            submitted = res.submitted
            dedupeHit = res.dedupeHit
            dedupeKey = res.dedupeKey
            dedupeEntry = res.entry
            notFoundGraceUntil = res.notFoundGraceUntil
          } else {
            submitted = await reapiClient.submitImageTask(apiKey, normalized.payload, {
              signal: ctx?.abort,
              timeoutMs: submitBudgetMs,
              officialOnly,
              referenceUrls: normalized.referenceUrls,
            })
          }
        } catch (err) {
          if (err instanceof ReapiError && err.ambiguous) {
            return JSON.stringify(
              {
                status: "unknown",
                do_not_resubmit: true,
                code: err.code ?? "ambiguous_submit",
                account_hint: accountHint,
                error: redactSecrets(err.message, [apiKey]),
                message:
                  "Submission ended with unknown upstream status. Do NOT blindly resubmit (risk of double billing); check reAPI balance/dashboard before retrying.",
              },
              null,
              2,
            )
          }
          throw new Error(redactSecrets(err?.message ?? String(err), [apiKey]))
        }

        try {
          const remainingForPoll = hardDeadlineMs - Date.now()
          if (remainingForPoll <= 250) {
            return JSON.stringify(
              formatProcessingPayload(submitted.id, submitted.model, submitted.status, waitSeconds, accountHint),
              null,
              2,
            )
          }
          const pollDeadlineMs = returnBase64
            ? Math.max(Date.now() + 250, hardDeadlineMs - Math.min(4000, Math.floor(remainingForPoll * 0.4)))
            : hardDeadlineMs
          const result = await reapiClient.pollTaskUntilDone(apiKey, submitted.id, {
            signal: ctx?.abort,
            deadlineMs: pollDeadlineMs,
            initialDelayMs: dedupeHit ? 0 : Math.min(2000, Math.floor(remainingForPoll * 0.4)),
            notFoundGraceUntil,
          })

          if (result.state === "timeout") {
            return JSON.stringify(
              formatProcessingPayload(
                submitted.id,
                result.lastModel || submitted.model,
                result.lastStatus,
                waitSeconds,
                accountHint,
              ),
              null,
              2,
            )
          }
          if (result.state === "failed") {
            if (result.refunded === true) {
              releaseDedupeEntry(dedupeKey, dedupeEntry)
            }
            return JSON.stringify(formatFailedPayload(result, apiKey, accountHint), null, 2)
          }

          const { items, base64OmittedReason } = await resolveCompletedOutput(
            reapiClient,
            result.task,
            submitted.id,
            {
              outputFormat: normalized.outputFormat,
              returnBase64,
              signal: ctx?.abort,
              deadlineMs: hardDeadlineMs,
              sleepFn,
            },
          )
          releaseDedupeEntry(dedupeKey, dedupeEntry)
          return JSON.stringify(
            formatCompletedPayload(
              result.task,
              submitted.id,
              items,
              normalized.outputFormat,
              returnBase64,
              { accountHint, base64OmittedReason },
            ),
            null,
            2,
          )
        } catch (err) {
          if (ctx?.abort?.aborted) throw err
          if (err instanceof ToolBudgetExhaustedError) {
            return JSON.stringify(
              formatProcessingPayload(submitted.id, submitted.model, "processing", waitSeconds, accountHint),
              null,
              2,
            )
          }
          if (err instanceof ReapiError && err.status === 404 && Date.now() >= notFoundGraceUntil) {
            releaseDedupeEntry(dedupeKey, dedupeEntry)
          }
          return JSON.stringify(
            formatPostSubmitErrorPayload(submitted.id, submitted.model, err, apiKey, accountHint),
            null,
            2,
          )
        }
      },
    },

    reapi_image_task: {
      description:
        "Poll an existing reAPI image generation task by task_id (GET /v1/tasks/{id}?include=billing). Polling consumes zero credits. Use this whenever reapi_image or an HTTP request timed out while a task was still processing.",
      args: {
        type: "object",
        required: ["task_id"],
        additionalProperties: false,
        properties: {
          task_id: {
            type: "string",
            description: "The task_id returned by a previous reAPI submission (e.g. task_01...).",
          },
          wait_seconds: {
            type: "integer",
            minimum: 0,
            maximum: MAX_TOOL_WAIT_SECONDS,
            default: 30,
            description:
              "Total seconds to wait while polling until completion (0 = single status check without polling loop, up to 5s request timeout; max 45).",
          },
          return_base64: {
            type: "boolean",
            default: false,
            description: "When true, downloads completed files (up to 8 MiB aggregate) and includes base64 data.",
          },
          output_format: {
            type: "string",
            enum: ["png", "jpeg", "gif", "svg", "webp"],
            description: "Optional expected output format hint (used when CDN URL lacks a file extension).",
          },
          account: {
            type: "string",
            description: 'Optional Magpie account slot (e.g. "reapi" or "reapi#<slot>").',
          },
        },
      },
      async execute(args, ctx) {
        const raw = args && typeof args === "object" && !Array.isArray(args) ? args : {}
        assertKnownKeys(raw, TASK_TOOL_KEYS, "reapi_image_task")

        const taskId = validateTaskId(raw.task_id)
        const requestedAccount = validateAccountKey(raw.account)
        const waitSeconds = parseWaitSeconds(raw.wait_seconds, { min: 0, defaultValue: 30 })
        const returnBase64 = parseReturnBase64(raw.return_base64)
        const expectedFormat =
          typeof raw.output_format === "string" && raw.output_format.trim()
            ? raw.output_format.trim().toLowerCase()
            : ""

        const authResult = await getApiKey(requestedAccount)
        const apiKey = typeof authResult === "string" ? authResult : authResult?.apiKey || ""
        const accountHint =
          typeof authResult === "object" && authResult?.account
            ? authResult.account
            : requestedAccount || "reapi"
        if (!apiKey) {
          throw new Error(
            requestedAccount
              ? `reAPI account "${requestedAccount}" is not signed in.`
              : 'reAPI is not signed in. Add your API key in Magpie ("magpie plugin login reapi" or Providers -> reAPI (Image Generation)).',
          )
        }

        const hardDeadlineMs = Date.now() + waitSeconds * 1000
        try {
          const result = await reapiClient.pollTaskUntilDone(apiKey, taskId, {
            signal: ctx?.abort,
            timeoutMs: waitSeconds * 1000,
            deadlineMs: waitSeconds === 0 ? Date.now() : hardDeadlineMs,
            maxRetries: waitSeconds === 0 ? 0 : undefined,
          })

          if (result.state === "timeout") {
            return JSON.stringify(
              formatProcessingPayload(taskId, result.lastModel, result.lastStatus, waitSeconds, accountHint),
              null,
              2,
            )
          }
          if (result.state === "failed") {
            return JSON.stringify(formatFailedPayload(result, apiKey, accountHint), null, 2)
          }

          const outputDeadlineMs =
            waitSeconds > 0
              ? hardDeadlineMs
              : Date.now() + (returnBase64 ? 12_000 : 5_000)

          const { items, base64OmittedReason } = await resolveCompletedOutput(
            reapiClient,
            result.task,
            taskId,
            {
              outputFormat: expectedFormat,
              returnBase64,
              signal: ctx?.abort,
              deadlineMs: outputDeadlineMs,
              sleepFn,
            },
          )
          return JSON.stringify(
            formatCompletedPayload(
              result.task,
              taskId,
              items,
              expectedFormat || items[0]?.format || "unknown",
              returnBase64,
              { accountHint, base64OmittedReason },
            ),
            null,
            2,
          )
        } catch (err) {
          if (ctx?.abort?.aborted) throw err
          if (err instanceof ToolBudgetExhaustedError) {
            return JSON.stringify(
              formatProcessingPayload(taskId, null, "processing", waitSeconds, accountHint),
              null,
              2,
            )
          }
          return JSON.stringify(
            formatPostSubmitErrorPayload(taskId, null, err, apiKey, accountHint),
            null,
            2,
          )
        }
      },
    },

    reapi_image_models: {
      description:
        "List available reAPI image generation models, their channels (official / direct / standard / adobe), and supported capabilities (reference edits, SVG, GIF, mask, markup). Free local lookup (zero credits).",
      args: {
        type: "object",
        additionalProperties: false,
        properties: {
          vendor: {
            type: "string",
            description: 'Optional vendor filter (e.g. "OpenAI", "Google", "ByteDance", "Black Forest Labs", "Alibaba", "Midjourney").',
          },
          include_all: {
            type: "boolean",
            default: false,
            description: "When true, lists all catalog channels including hidden Standard/Adobe tracks for reference.",
          },
        },
      },
      async execute(args) {
        const raw = args && typeof args === "object" && !Array.isArray(args) ? args : {}
        assertKnownKeys(raw, MODELS_TOOL_KEYS, "reapi_image_models")
        if (raw.vendor !== undefined && typeof raw.vendor !== "string") {
          throw new ValidationError("vendor must be a string.", { param: "vendor" })
        }
        if (raw.include_all !== undefined && typeof raw.include_all !== "boolean") {
          throw new ValidationError("include_all must be a boolean.", { param: "include_all" })
        }
        const opts = getOptions()
        const activeOfficialOnly = opts.official_only !== false
        const showOfficialOnly = raw.include_all === true ? false : activeOfficialOnly
        const models = listVisibleModels({
          officialOnly: showOfficialOnly,
          vendor: raw.vendor || "",
        })
        return JSON.stringify(
          {
            active_official_only_option: activeOfficialOnly,
            showing_all_channels: !showOfficialOnly,
            count: models.length,
            models,
          },
          null,
          2,
        )
      },
    },
  }
}
