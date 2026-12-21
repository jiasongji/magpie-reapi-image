// Complete, data-driven catalog of reAPI image generation models.
//
// Channel taxonomy:
// - "official": Explicit `*-official` token-billed / official direct channel for multi-track models.
// - "direct":   Native single-channel image models on reAPI (no reverse Standard/Adobe split).
// - "standard": Lower-cost Standard / reverse channel variant of a model that ALSO has `*-official`.
// - "adobe":    Adobe Firefly-proxied (`*-adobe`) variant of OpenAI GPT Image models.
// - "beta":     Experimental/beta variant (`gpt-image-2-beta`).
//
// When `official_only` is ON (default):
// - Magpie exposes ONLY `official` + `direct` models, each appearing ONCE (no duplicate alias/wire-ID rows).
// - Calling a bare alias like `gpt-image-2.6-sunburst` or `nano-banana-3` unconditionally routes to `*-official`.
// - Calling `*-adobe` or `*-beta` is rejected pre-flight with an actionable error.
//
// When `official_only` is OFF:
// - Magpie exposes ALL channels (`official`, `direct`, `standard`, `adobe`, `beta`) using unambiguous
//   wire IDs so callers can clearly distinguish Official vs Standard vs Adobe.

import { PROVIDER_ID } from "./constants.mjs"

function defineModel({
  wireId,
  officialKey = wireId,
  name,
  vendor,
  channel,
  family,
  maxRefImages = 0,
  refField = "image_urls",
  maxN = 1,
  supportsSvg = false,
  supportsGif = false,
  supportsMask = false,
  supportsMarkup = false,
  supportsThinking = false,
  supportsGrounding = false,
  supportsLayerDecomposition = false,
  supportsWatermark = false,
  supportsContentFilter = false,
  aliases = [],
}) {
  return Object.freeze({
    wireId,
    officialKey,
    allModeKey: wireId,
    name,
    vendor,
    channel,
    family,
    maxRefImages,
    refField: maxRefImages > 0 ? refField : null,
    maxN,
    supportsSvg,
    supportsGif,
    supportsMask,
    supportsMarkup,
    supportsThinking,
    supportsGrounding,
    supportsLayerDecomposition,
    supportsWatermark,
    supportsContentFilter,
    aliases: Object.freeze([...aliases]),
  })
}

export const MODEL_CATALOG = Object.freeze([
  // ── OpenAI GPT Image 2.6 (Multi-track: Official / Standard / Adobe) ──
  defineModel({
    wireId: "gpt-image-2.6-sunburst-official",
    officialKey: "gpt-image-2.6-sunburst",
    name: "GPT Image 2.6 Sunburst [Official]",
    vendor: "OpenAI",
    channel: "official",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
    aliases: ["gpt-image-2.6-sunburst"],
  }),
  defineModel({
    wireId: "gpt-image-2.6-flare-official",
    officialKey: "gpt-image-2.6-flare",
    name: "GPT Image 2.6 Flare [Official]",
    vendor: "OpenAI",
    channel: "official",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
    aliases: ["gpt-image-2.6-flare"],
  }),
  defineModel({
    wireId: "gpt-image-2.6-sunburst",
    name: "GPT Image 2.6 Sunburst [Standard]",
    vendor: "OpenAI",
    channel: "standard",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
  }),
  defineModel({
    wireId: "gpt-image-2.6-flare",
    name: "GPT Image 2.6 Flare [Standard]",
    vendor: "OpenAI",
    channel: "standard",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
  }),
  defineModel({
    wireId: "gpt-image-2.6-sunburst-adobe",
    name: "GPT Image 2.6 Sunburst [Adobe]",
    vendor: "OpenAI",
    channel: "adobe",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
  }),
  defineModel({
    wireId: "gpt-image-2.6-flare-adobe",
    name: "GPT Image 2.6 Flare [Adobe]",
    vendor: "OpenAI",
    channel: "adobe",
    family: "gpt-image-2.6",
    maxRefImages: 16,
    maxN: 10,
    supportsSvg: true,
    supportsGif: true,
    supportsMask: true,
    supportsMarkup: true,
  }),

  // ── OpenAI GPT Image 2.5 & 2 (Multi-track: Official / Standard / Adobe) ──
  defineModel({
    wireId: "gpt-image-2.5-sunburst-official",
    officialKey: "gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst [Official]",
    vendor: "OpenAI",
    channel: "official",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
    aliases: ["gpt-image-2.5-sunburst"],
  }),
  defineModel({
    wireId: "gpt-image-2.5-flare-official",
    officialKey: "gpt-image-2.5-flare",
    name: "GPT Image 2.5 Flare [Official]",
    vendor: "OpenAI",
    channel: "official",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
    aliases: ["gpt-image-2.5-flare"],
  }),
  defineModel({
    wireId: "gpt-image-2-official",
    officialKey: "gpt-image-2",
    name: "GPT Image 2 [Official]",
    vendor: "OpenAI",
    channel: "official",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
    aliases: ["gpt-image-2"],
  }),
  defineModel({
    wireId: "gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst [Standard]",
    vendor: "OpenAI",
    channel: "standard",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2.5-flare",
    name: "GPT Image 2.5 Flare [Standard]",
    vendor: "OpenAI",
    channel: "standard",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2",
    name: "GPT Image 2 [Standard]",
    vendor: "OpenAI",
    channel: "standard",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2.5-sunburst-adobe",
    name: "GPT Image 2.5 Sunburst [Adobe]",
    vendor: "OpenAI",
    channel: "adobe",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2.5-flare-adobe",
    name: "GPT Image 2.5 Flare [Adobe]",
    vendor: "OpenAI",
    channel: "adobe",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2-adobe",
    name: "GPT Image 2 [Adobe]",
    vendor: "OpenAI",
    channel: "adobe",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),
  defineModel({
    wireId: "gpt-image-2-beta",
    name: "GPT Image 2 [Beta]",
    vendor: "OpenAI",
    channel: "beta",
    family: "gpt-image-legacy",
    maxRefImages: 16,
    maxN: 10,
    supportsMask: true,
  }),

  // ── Google Nano Banana (Multi-track: Official / Standard + Direct Lite) ──
  defineModel({
    wireId: "nano-banana-3-official",
    officialKey: "nano-banana-3",
    name: "Nano Banana 3 [Official]",
    vendor: "Google",
    channel: "official",
    family: "nano-banana",
    maxRefImages: 14,
    maxN: 1,
    supportsSvg: true,
    supportsMask: true,
    supportsThinking: true,
    aliases: ["nano-banana-3"],
  }),
  defineModel({
    wireId: "nano-banana-2.1-official",
    officialKey: "nano-banana-2.1",
    name: "Nano Banana 2.1 [Official]",
    vendor: "Google",
    channel: "official",
    family: "nano-banana",
    maxRefImages: 14,
    maxN: 1,
    supportsMask: true,
    aliases: ["nano-banana-2.1"],
  }),
  defineModel({
    wireId: "nano-banana-3",
    name: "Nano Banana 3 [Standard]",
    vendor: "Google",
    channel: "standard",
    family: "nano-banana",
    maxRefImages: 14,
    maxN: 1,
    supportsSvg: true,
    supportsMask: true,
    supportsThinking: true,
  }),
  defineModel({
    wireId: "nano-banana-2.1",
    name: "Nano Banana 2.1 [Standard]",
    vendor: "Google",
    channel: "standard",
    family: "nano-banana",
    maxRefImages: 14,
    maxN: 1,
    supportsMask: true,
  }),
  defineModel({
    wireId: "nano-banana-2-lite",
    name: "Nano Banana 2 Lite",
    vendor: "Google",
    channel: "direct",
    family: "nano-banana",
    maxRefImages: 14,
    maxN: 1,
  }),

  // ── Google Gemini Image Preview (Multi-track: Official / Standard) ──
  defineModel({
    wireId: "gemini-3.1-flash-image-preview-official",
    officialKey: "gemini-3.1-flash-image-preview",
    name: "Gemini 3.1 Flash Image [Official]",
    vendor: "Google",
    channel: "official",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
    aliases: ["gemini-3.1-flash-image-preview", "gemini-3-1-flash-image-preview"],
  }),
  defineModel({
    wireId: "gemini-3-pro-image-preview-official",
    officialKey: "gemini-3-pro-image-preview",
    name: "Gemini 3 Pro Image [Official]",
    vendor: "Google",
    channel: "official",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
    aliases: ["gemini-3-pro-image-preview"],
  }),
  defineModel({
    wireId: "gemini-2.5-flash-image-preview-official",
    officialKey: "gemini-2.5-flash-image-preview",
    name: "Gemini 2.5 Flash Image [Official]",
    vendor: "Google",
    channel: "official",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
    aliases: ["gemini-2.5-flash-image-preview", "gemini-2-5-flash-image-preview"],
  }),
  defineModel({
    wireId: "gemini-3.1-flash-image-preview",
    name: "Gemini 3.1 Flash Image [Standard]",
    vendor: "Google",
    channel: "standard",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
    aliases: ["gemini-3-1-flash-image-preview"],
  }),
  defineModel({
    wireId: "gemini-3-pro-image-preview",
    name: "Gemini 3 Pro Image [Standard]",
    vendor: "Google",
    channel: "standard",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
  }),
  defineModel({
    wireId: "gemini-2.5-flash-image-preview",
    name: "Gemini 2.5 Flash Image [Standard]",
    vendor: "Google",
    channel: "standard",
    family: "gemini-image",
    maxRefImages: 14,
    maxN: 4,
    aliases: ["gemini-2-5-flash-image-preview"],
  }),

  // ── xAI Grok Imagine Image ──
  defineModel({
    wireId: "grok-imagine-image-2.0-official",
    officialKey: "grok-imagine-image-2.0",
    name: "Grok Imagine Image 2.0 [Official]",
    vendor: "xAI",
    channel: "official",
    family: "grok-image",
    maxRefImages: 10,
    maxN: 12,
    aliases: ["grok-imagine-image-2.0", "grok-imagine-image-2-0"],
  }),
  defineModel({
    wireId: "grok-imagine-image-2-0",
    name: "Grok Imagine Image 2.0 [Standard]",
    vendor: "xAI",
    channel: "standard",
    family: "grok-image",
    maxRefImages: 0,
    maxN: 12,
    aliases: ["grok-imagine-image-2.0"],
  }),
  defineModel({
    wireId: "grok-imagine",
    name: "Grok Imagine",
    vendor: "xAI",
    channel: "direct",
    family: "grok-image",
    maxRefImages: 0,
    maxN: 10,
  }),

  // ── ByteDance Seedream (Direct single-channel) ──
  defineModel({
    wireId: "doubao-seedream-5-5",
    name: "Seedream 5.5",
    vendor: "ByteDance",
    channel: "direct",
    family: "seedream",
    maxRefImages: 10,
    refField: "image",
    maxN: 1,
    supportsLayerDecomposition: true,
    supportsWatermark: true,
    supportsContentFilter: true,
    aliases: ["seedream-5-5", "seedream-5.5"],
  }),
  defineModel({
    wireId: "doubao-seedream-5-0-pro",
    name: "Seedream 5.0 Pro",
    vendor: "ByteDance",
    channel: "direct",
    family: "seedream",
    maxRefImages: 10,
    refField: "image",
    maxN: 1,
    supportsWatermark: true,
    supportsContentFilter: true,
    aliases: ["seedream-5-0-pro"],
  }),
  defineModel({
    wireId: "doubao-seedream-5-0-flash",
    name: "Seedream 5.0 Flash",
    vendor: "ByteDance",
    channel: "direct",
    family: "seedream",
    maxRefImages: 10,
    refField: "image",
    maxN: 1,
    supportsWatermark: true,
    supportsContentFilter: true,
    aliases: ["seedream-5-0-flash"],
  }),
  defineModel({
    wireId: "doubao-seedream-5-0-lite",
    name: "Seedream 5.0 Lite",
    vendor: "ByteDance",
    channel: "direct",
    family: "seedream",
    maxRefImages: 10,
    refField: "image",
    maxN: 1,
    supportsWatermark: true,
    supportsContentFilter: true,
    aliases: ["seedream-5-0-lite"],
  }),

  // ── Black Forest Labs FLUX (Direct single-channel) ──
  defineModel({
    wireId: "flux-3-image",
    name: "FLUX 3 Image",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 10,
    maxN: 1,
    supportsGrounding: true,
  }),
  defineModel({
    wireId: "flux-2-pro",
    name: "FLUX.2 Pro",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 10,
    maxN: 1,
  }),
  defineModel({
    wireId: "flux-2-max",
    name: "FLUX.2 Max",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 10,
    maxN: 1,
  }),
  defineModel({
    wireId: "flux-2-flex",
    name: "FLUX.2 Flex",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 10,
    maxN: 1,
  }),
  defineModel({
    wireId: "flux-2",
    name: "FLUX.2",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 10,
    maxN: 1,
  }),
  defineModel({
    wireId: "flux-kontext-max",
    name: "FLUX Kontext Max",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 4,
    maxN: 1,
  }),
  defineModel({
    wireId: "flux-kontext-pro",
    name: "FLUX Kontext Pro",
    vendor: "Black Forest Labs",
    channel: "direct",
    family: "flux",
    maxRefImages: 4,
    maxN: 1,
  }),

  // ── Alibaba Qwen Image / Wan 2.7 / Z-Image (Direct single-channel) ──
  defineModel({
    wireId: "qwen-image-3.0-pro",
    name: "Qwen Image 3.0 Pro",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 3,
    maxN: 6,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "qwen-image-3.0",
    name: "Qwen Image 3.0",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 3,
    maxN: 6,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "qwen-image-2.1",
    name: "Qwen Image 2.1",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 3,
    maxN: 4,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "qwen-image-2",
    name: "Qwen Image 2",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 3,
    maxN: 4,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "wan2.7-image-pro",
    name: "Wan 2.7 Image Pro",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 9,
    maxN: 12,
    supportsWatermark: true,
  }),
  defineModel({
    wireId: "wan2.7-image",
    name: "Wan 2.7 Image",
    vendor: "Alibaba",
    channel: "direct",
    family: "qwen-wan",
    maxRefImages: 9,
    maxN: 12,
    supportsWatermark: true,
  }),
  defineModel({
    wireId: "z-image-pro",
    name: "Z-Image Pro",
    vendor: "Alibaba",
    channel: "direct",
    family: "z-image",
    maxRefImages: 0,
    maxN: 1,
  }),
  defineModel({
    wireId: "z-image",
    name: "Z-Image",
    vendor: "Alibaba",
    channel: "direct",
    family: "z-image",
    maxRefImages: 0,
    maxN: 1,
  }),

  // ── Google Imagen / Meta Muse / Microsoft MAI / MiniMax / Kling / Midjourney (Direct) ──
  defineModel({
    wireId: "imagen-4-0",
    name: "Imagen 4.0",
    vendor: "Google",
    channel: "direct",
    family: "imagen",
    maxRefImages: 0,
    maxN: 1,
    aliases: ["imagen-4.0"],
  }),
  defineModel({
    wireId: "muse-image-2",
    name: "Muse Image 2",
    vendor: "Meta",
    channel: "direct",
    family: "muse",
    maxRefImages: 10,
    maxN: 1,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "muse-image",
    name: "Muse Image",
    vendor: "Meta",
    channel: "direct",
    family: "muse",
    maxRefImages: 10,
    maxN: 1,
    supportsContentFilter: true,
  }),
  defineModel({
    wireId: "mai-image-2.7",
    name: "MAI-Image-2.7",
    vendor: "Microsoft AI",
    channel: "direct",
    family: "mai-image",
    maxRefImages: 5,
    maxN: 1,
  }),
  defineModel({
    wireId: "mai-image-2.7-flash",
    name: "MAI-Image-2.7 Flash",
    vendor: "Microsoft AI",
    channel: "direct",
    family: "mai-image",
    maxRefImages: 5,
    maxN: 1,
  }),
  defineModel({
    wireId: "mai-image-2.6",
    name: "MAI Image 2.6",
    vendor: "Microsoft AI",
    channel: "direct",
    family: "mai-image",
    maxRefImages: 5,
    maxN: 1,
  }),
  defineModel({
    wireId: "minimax-h3-image",
    name: "MiniMax H3 Image",
    vendor: "MiniMax",
    channel: "direct",
    family: "minimax-image",
    maxRefImages: 16,
    refField: "images",
    maxN: 10,
  }),
  defineModel({
    wireId: "minimax-h3-image-highspeed",
    name: "MiniMax H3 Image Highspeed",
    vendor: "MiniMax",
    channel: "direct",
    family: "minimax-image",
    maxRefImages: 16,
    refField: "images",
    maxN: 10,
  }),
  defineModel({
    wireId: "kling-image-4-0",
    name: "Kling Image 4.0",
    vendor: "Kuaishou",
    channel: "direct",
    family: "kling-image",
    maxRefImages: 10,
    maxN: 9,
    supportsWatermark: true,
  }),
  defineModel({
    wireId: "kling-image-4-0-long-image",
    name: "Kling Image 4.0 Long Image",
    vendor: "Kuaishou",
    channel: "direct",
    family: "kling-image",
    maxRefImages: 10,
    maxN: 9,
    supportsWatermark: true,
  }),
  defineModel({
    wireId: "midjourney",
    name: "Midjourney V8",
    vendor: "Midjourney",
    channel: "direct",
    family: "midjourney",
    maxRefImages: 10,
    maxN: 1,
    supportsMask: true,
    aliases: ["midjourney-v8"],
  }),
  defineModel({
    wireId: "mj-v7",
    name: "Midjourney V7",
    vendor: "Midjourney",
    channel: "direct",
    family: "midjourney",
    maxRefImages: 10,
    maxN: 1,
    supportsMask: true,
    aliases: ["midjourney-v7"],
  }),
])

// Null-prototype lookup tables (immune to prototype-chain keys like `constructor` / `toString`).
const OFFICIAL_MODE_LOOKUP = Object.create(null)
const ALL_MODE_LOOKUP = Object.create(null)
export const ALL_WIRE_IDS = new Set()
export const OFFICIAL_AND_DIRECT_WIRE_IDS = new Set()
export const PLUGIN_MANAGED_KEYS = new Set()

// Pass 1: register every exact wireId first so ALL_MODE_LOOKUP never lets an alias
// shadow a real wireId (e.g. `gpt-image-2.6-sunburst` -> Standard when official_only is false).
for (const entry of MODEL_CATALOG) {
  ALL_WIRE_IDS.add(entry.wireId)
  PLUGIN_MANAGED_KEYS.add(entry.officialKey)
  PLUGIN_MANAGED_KEYS.add(entry.allModeKey)

  ALL_MODE_LOOKUP[entry.wireId.toLowerCase()] = entry

  if (entry.channel === "official" || entry.channel === "direct") {
    OFFICIAL_AND_DIRECT_WIRE_IDS.add(entry.wireId)
    OFFICIAL_MODE_LOOKUP[entry.wireId.toLowerCase()] = entry
    OFFICIAL_MODE_LOOKUP[entry.officialKey.toLowerCase()] = entry
  }
}

// Pass 2: register non-colliding convenience aliases.
for (const entry of MODEL_CATALOG) {
  for (const alias of entry.aliases) {
    const aLower = alias.toLowerCase()
    if (!ALL_MODE_LOOKUP[aLower]) {
      ALL_MODE_LOOKUP[aLower] = entry
    }
    if ((entry.channel === "official" || entry.channel === "direct") && !OFFICIAL_MODE_LOOKUP[aLower]) {
      OFFICIAL_MODE_LOOKUP[aLower] = entry
    }
  }
}

Object.freeze(OFFICIAL_MODE_LOOKUP)
Object.freeze(ALL_MODE_LOOKUP)

export function isOfficialOrDirectEntry(entry) {
  return Boolean(entry && (entry.channel === "official" || entry.channel === "direct"))
}

/**
 * Build the exact Magpie `cfg.provider.reapi.models` dictionary for the active `official_only` setting.
 * Guarantees ZERO duplicate rows:
 * - `officialOnly: true`  -> exposes `official` + `direct` models once each (`officialKey`).
 * - `officialOnly: false` -> exposes ALL models (`official`, `direct`, `standard`, `adobe`, `beta`)
 *   under their exact unambiguous `wireId`.
 */
export function buildPluginModels({ officialOnly = true } = {}) {
  const models = {}
  for (const entry of MODEL_CATALOG) {
    if (officialOnly && !isOfficialOrDirectEntry(entry)) continue
    const key = officialOnly ? entry.officialKey : entry.allModeKey
    const tag =
      entry.channel === "official"
        ? "Official"
        : entry.channel === "direct"
          ? "Direct"
          : entry.channel === "adobe"
            ? "Adobe"
            : entry.channel === "beta"
              ? "Beta"
              : "Standard"
    models[key] = {
      id: entry.wireId,
      name: entry.name,
      api: { id: entry.wireId, npm: "@ai-sdk/openai-compatible" },
      modalities: {
        input: entry.maxRefImages > 0 ? ["text", "image"] : ["text"],
        output: ["image"],
      },
      tag,
    }
  }
  return models
}

/**
 * List visible models for documentation / MCP discovery (`reapi_image_models`).
 */
export function listVisibleModels({ officialOnly = true, vendor = "" } = {}) {
  const vendorFilter = String(vendor || "").trim().toLowerCase()
  const out = []
  for (const entry of MODEL_CATALOG) {
    if (officialOnly && !isOfficialOrDirectEntry(entry)) continue
    if (vendorFilter && !entry.vendor.toLowerCase().includes(vendorFilter)) continue
    out.push({
      id: officialOnly ? entry.officialKey : entry.allModeKey,
      wire_id: entry.wireId,
      name: entry.name,
      vendor: entry.vendor,
      channel: entry.channel,
      family: entry.family,
      max_reference_images: entry.maxRefImages,
      max_n: entry.maxN,
      supports_svg: entry.supportsSvg,
      supports_gif: entry.supportsGif,
      supports_mask: entry.supportsMask,
      supports_markup: entry.supportsMarkup,
    })
  }
  return out
}

/**
 * Resolve a caller model identifier to its catalog entry under the active `officialOnly` policy.
 * Returns `{ entry }` on success, or `{ error, code }` when blocked or unknown.
 */
export function lookupModelEntry(rawModel, { officialOnly = true } = {}) {
  if (typeof rawModel !== "string" || !rawModel.trim()) {
    return {
      error:
        'model is required (e.g. "gpt-image-2.6-sunburst", "nano-banana-3", "doubao-seedream-5-5", "flux-3-image").',
      code: "model_not_found",
    }
  }
  let lower = rawModel.trim().toLowerCase()
  const prefix = `${PROVIDER_ID}/`
  if (lower.startsWith(prefix)) {
    lower = lower.slice(prefix.length)
  }

  if (officialOnly) {
    const match = OFFICIAL_MODE_LOOKUP[lower]
    if (match) return { entry: match }

    const nonOfficial = ALL_MODE_LOOKUP[lower]
    if (nonOfficial) {
      return {
        error: `Model "${rawModel}" targets reAPI's ${nonOfficial.channel} channel, which is hidden while "official_only" is enabled. Use an official/direct model or uncheck "official_only" in Magpie -> Providers -> reAPI.`,
        code: "non_official_model_blocked",
      }
    }
    return {
      error: `Unsupported reAPI image model "${rawModel}". Call reapi_image_models to list available models.`,
      code: "model_not_found",
    }
  }

  const allMatch = ALL_MODE_LOOKUP[lower]
  if (allMatch) return { entry: allMatch }
  return {
    error: `Unsupported reAPI image model "${rawModel}". Call reapi_image_models to list available models.`,
    code: "model_not_found",
  }
}
