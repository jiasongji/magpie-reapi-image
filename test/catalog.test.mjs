import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  ALL_WIRE_IDS,
  MODEL_CATALOG,
  OFFICIAL_AND_DIRECT_WIRE_IDS,
  PLUGIN_MANAGED_KEYS,
  buildPluginModels,
  isOfficialOrDirectEntry,
  listVisibleModels,
  lookupModelEntry,
} from "../src/catalog.mjs"

describe("catalog", () => {
  it("contains 61 models across 11 vendors with exact channel counts and unique wireIds", () => {
    assert.equal(MODEL_CATALOG.length, 61)
    assert.equal(ALL_WIRE_IDS.size, 61)

    const counts = { official: 0, direct: 0, standard: 0, adobe: 0, beta: 0 }
    const vendors = new Set()
    for (const m of MODEL_CATALOG) {
      counts[m.channel] = (counts[m.channel] || 0) + 1
      vendors.add(m.vendor)
    }
    assert.deepEqual(counts, { official: 11, direct: 33, standard: 11, adobe: 5, beta: 1 })
    assert.equal(vendors.size, 11)
    assert.equal(OFFICIAL_AND_DIRECT_WIRE_IDS.size, 44)
  })

  it("exposes 44 deduplicated models when official_only=true and ZERO duplicate alias/wire-ID rows", () => {
    const models = buildPluginModels({ officialOnly: true })
    const keys = Object.keys(models)
    assert.equal(keys.length, 44)

    // No wireId appears twice under both bare key and -official key
    const wireIds = Object.values(models).map((m) => m.id)
    assert.equal(new Set(wireIds).size, 44)

    // Bare official keys route strictly to *-official wire IDs
    assert.equal(models["gpt-image-2.6-sunburst"].id, "gpt-image-2.6-sunburst-official")
    assert.equal(models["gpt-image-2.6-flare"].id, "gpt-image-2.6-flare-official")
    assert.equal(models["nano-banana-3"].id, "nano-banana-3-official")
    assert.equal(models["gemini-3.1-flash-image-preview"].id, "gemini-3.1-flash-image-preview-official")
    assert.equal(models["grok-imagine-image-2.0"].id, "grok-imagine-image-2.0-official")

    // Must NOT also register duplicate -official keys in official_only mode
    assert.equal(models["gpt-image-2.6-sunburst-official"], undefined)
    assert.equal(models["nano-banana-3-official"], undefined)

    // Direct single-channel models are included
    assert.equal(models["flux-3-image"].id, "flux-3-image")
    assert.equal(models["doubao-seedream-5-5"].id, "doubao-seedream-5-5")
    assert.equal(models["qwen-image-3.0-pro"].id, "qwen-image-3.0-pro")
    assert.equal(models["imagen-4-0"].id, "imagen-4-0")
    assert.equal(models["midjourney"].id, "midjourney")

    // Standard, Adobe, Beta models are hidden
    assert.equal(models["gpt-image-2.6-sunburst-adobe"], undefined)
    assert.equal(models["gpt-image-2-beta"], undefined)
    assert.equal(models["grok-imagine-image-2-0"], undefined)
  })

  it("exposes all 61 unambiguous wire-ID models when official_only=false", () => {
    const models = buildPluginModels({ officialOnly: false })
    const keys = Object.keys(models)
    assert.equal(keys.length, 61)
    assert.equal(new Set(Object.values(models).map((m) => m.id)).size, 61)

    // Official, Standard, Adobe, and Beta are cleanly separated
    assert.equal(models["gpt-image-2.6-sunburst-official"].id, "gpt-image-2.6-sunburst-official")
    assert.equal(models["gpt-image-2.6-sunburst-official"].tag, "Official")
    assert.equal(models["gpt-image-2.6-sunburst"].id, "gpt-image-2.6-sunburst")
    assert.equal(models["gpt-image-2.6-sunburst"].tag, "Standard")
    assert.equal(models["gpt-image-2.6-sunburst-adobe"].id, "gpt-image-2.6-sunburst-adobe")
    assert.equal(models["gpt-image-2.6-sunburst-adobe"].tag, "Adobe")
    assert.equal(models["gpt-image-2-beta"].tag, "Beta")

    // Every registered key in either mode is tracked in PLUGIN_MANAGED_KEYS
    for (const k of Object.keys(buildPluginModels({ officialOnly: true }))) {
      assert.ok(PLUGIN_MANAGED_KEYS.has(k), `missing managed key: ${k}`)
    }
    for (const k of keys) {
      assert.ok(PLUGIN_MANAGED_KEYS.has(k), `missing managed key: ${k}`)
    }
  })

  it("resolves aliases and blocks non-official channels under official_only=true", () => {
    // Bare alias and provider-prefixed alias map to *-official
    assert.equal(
      lookupModelEntry("gpt-image-2.6-sunburst", { officialOnly: true }).entry.wireId,
      "gpt-image-2.6-sunburst-official",
    )
    assert.equal(
      lookupModelEntry("reapi/gpt-image-2.6-flare", { officialOnly: true }).entry.wireId,
      "gpt-image-2.6-flare-official",
    )
    assert.equal(
      lookupModelEntry("gpt-image-2.6-sunburst-official", { officialOnly: true }).entry.wireId,
      "gpt-image-2.6-sunburst-official",
    )
    assert.equal(
      lookupModelEntry("nano-banana-3", { officialOnly: true }).entry.wireId,
      "nano-banana-3-official",
    )
    assert.equal(
      lookupModelEntry("seedream-5.5", { officialOnly: true }).entry.wireId,
      "doubao-seedream-5-5",
    )
    assert.equal(
      lookupModelEntry("imagen-4.0", { officialOnly: true }).entry.wireId,
      "imagen-4-0",
    )
    assert.equal(
      lookupModelEntry("grok-imagine-image-2-0", { officialOnly: true }).entry.wireId,
      "grok-imagine-image-2.0-official",
    )

    // Adobe and Beta explicitly blocked when official_only=true
    const adobe = lookupModelEntry("gpt-image-2.6-sunburst-adobe", { officialOnly: true })
    assert.equal(adobe.code, "non_official_model_blocked")
    assert.match(adobe.error, /official_only/i)

    const beta = lookupModelEntry("gpt-image-2-beta", { officialOnly: true })
    assert.equal(beta.code, "non_official_model_blocked")
  })

  it("resolves exact wire IDs without alias shadowing when official_only=false", () => {
    assert.equal(
      lookupModelEntry("gpt-image-2.6-sunburst-official", { officialOnly: false }).entry.channel,
      "official",
    )
    assert.equal(
      lookupModelEntry("gpt-image-2.6-sunburst", { officialOnly: false }).entry.channel,
      "standard",
    )
    assert.equal(
      lookupModelEntry("gpt-image-2.6-sunburst-adobe", { officialOnly: false }).entry.channel,
      "adobe",
    )
    assert.equal(
      lookupModelEntry("nano-banana-3", { officialOnly: false }).entry.channel,
      "standard",
    )
    assert.equal(
      lookupModelEntry("nano-banana-3-official", { officialOnly: false }).entry.channel,
      "official",
    )
    assert.equal(
      lookupModelEntry("grok-imagine-image-2-0", { officialOnly: false }).entry.channel,
      "standard",
    )
    assert.equal(
      lookupModelEntry("grok-imagine-image-2.0-official", { officialOnly: false }).entry.channel,
      "official",
    )
    // Convenience dot alias for grok prefers official
    assert.equal(
      lookupModelEntry("grok-imagine-image-2.0", { officialOnly: false }).entry.channel,
      "official",
    )
  })

  it("is immune to prototype-chain keys like constructor and __proto__", () => {
    for (const bad of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      assert.equal(lookupModelEntry(bad, { officialOnly: true }).code, "model_not_found")
      assert.equal(lookupModelEntry(bad, { officialOnly: false }).code, "model_not_found")
    }
  })

  it("supports vendor filtering in listVisibleModels", () => {
    const googleOfficial = listVisibleModels({ officialOnly: true, vendor: "Google" })
    assert.ok(googleOfficial.length >= 6)
    assert.ok(googleOfficial.every((m) => m.vendor === "Google" && isOfficialOrDirectEntry(m)))

    const openaiAll = listVisibleModels({ officialOnly: false, vendor: "openai" })
    assert.equal(openaiAll.length, 16)
  })
})
