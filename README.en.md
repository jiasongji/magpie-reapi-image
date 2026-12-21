# magpie-reapi-image

[简体中文 README](./README.md) | [Security Policy (SECURITY.md)](./SECURITY.md)

Open-source [Magpie](https://github.com/nicepkg/magpie) provider plugin for **all reAPI image generation models** — covering **11 vendors and 61 models** (GPT Image 2.6 Sunburst / Flare, Nano Banana 3 / 2.1, Gemini Image, Seedream 5.5, FLUX 3 / 2, Qwen Image 3.0, Wan 2.7, Imagen 4.0, Grok Imagine 2.0, Midjourney V8 / V7, Kling Image 4.0, MiniMax H3 Image, MAI-Image 2.7, Muse Image 2, Z-Image, and more).

Ships with an **Official & Direct Channels Only (`official_only`) toggle enabled by default**: every model appears **once** (zero duplicate alias/wire-ID rows) while hiding and blocking lower-cost reverse `Standard`, `*-adobe`, and `*-beta` tracks unless explicitly unlocked. Completely open-source and storage-agnostic.

---

## Highlights

- **Single `official_only` toggle (ON by default)**
  - **Enabled (`true`, default)**: Exposes **44 deduplicated models** — all **11** explicit `*-official` token-billed tracks plus **33** native single-channel direct models. Bare names (`gpt-image-2.6-sunburst`, `nano-banana-3`, `gemini-3.1-flash-image-preview`, `grok-imagine-image-2.0`) route strictly to `*-official`, and `*-adobe` / `*-beta` are blocked in both validation and transport layers.
  - **Disabled (`false`)**: Unlocks all **61** models (including `Standard`, `Adobe`, and `Beta` tracks) using unambiguous wire IDs and channel labels.
- **Full parameter translation across 15 model families**:
  - **GPT Image 2.6 Sunburst / Flare**: exact pixel resolutions (edge `<= 3840`, raster pixel area `655,360..8,294,400`, native `3840x2160` 4K), `complexity` (`low` / `medium` / `high`, no extra fee), `quality` (`xhigh` / `max`), native vector `svg` & animated `gif`, transparency, `mask_url` / `markup_url`.
  - **Automatic wire adaptation**: callers pass unified fields (`image_urls`, `size`, `aspect_ratio`, `resolution`, etc.) and the plugin maps them to each model's wire schema (Seedream `image`, MiniMax `images` + `area`, Kling 4.0 `contents` + `settings`, Z-Image `width`/`height`, Nano Banana `thinking_level`/`google_search`/`svg_layering`, Midjourney `cref`/`sref`/`dref`/`version`/`speed`, etc.).
- **Live balance & token billing**: Integrates `GET /v1/balance` for USD + credit display in Magpie and returns sanitized `billing` + OpenAI-compatible `usage` payloads.
- **Anti-double-billing protections**:
  - Synchronous in-flight & retry deduplication keyed on `SHA-256(apiKey + payload)` (`dedupe_identical`, enabled by default).
  - 5-minute cooldown after ambiguous submission errors (`408`/`409`/`5xx`/timeout/truncated body), post-submit `task_id` retention on non-refunded failures, unconditional `x-should-retry: false`, and `x-reapi-task-id` preservation on post-submit errors.
  - Free polling tool `reapi_image_task` (0 credits) to recover timed-out jobs without resubmitting.
- **Storage-agnostic URL image-to-image**: Works with any public `HTTP(S)` image URL — no cloud storage provider is hardcoded.

---

## Installation & Sign-In

```bash
# 1. Install plugin in Magpie
magpie plugin add github:jiasongji/magpie-reapi-image

# 2. Sign in with your API key from https://reapi.ai/settings/apikeys
magpie plugin login reapi

# 3. Verify live balance & model list
magpie quota --json
curl -s "http://127.0.0.1:3425/v1/models?kind=image"
```

---

## Plugin Options

Configure in Magpie UI (**Providers → reAPI (Image Generation)**) or via CLI:

```bash
# Unlock all 61 channels (including Standard / Adobe / Beta)
magpie plugin options reapi '{"official_only":false}'

# Restore default (44 Official + Direct models)
magpie plugin options reapi '{"official_only":true}'
```

| Option | Default | Description |
| --- | --- | --- |
| `official_only` | `true` | Expose only `*-official` (11) and native single-channel direct models (33); hide & block `Standard` / `Adobe` / `Beta`. |
| `return_url` | `false` | Return reAPI's temporary CDN URLs instead of base64 (`b64_json`). Keep off for OpenAI SDKs, Codex, and proper `image/svg+xml` handling. |
| `moderation_low` | `false` | Default `moderation: "low"` on GPT Image models when omitted by the caller. |
| `long_poll_timeout` | `false` | Extend HTTP polling timeout from 3 min to 9 min for 4K/8K/max jobs. |
| `dedupe_identical` | `true` | Reuse in-flight/timed-out `task_id` on identical retries to prevent double billing. |

---

## Usage

### Standard OpenAI-Compatible Endpoint

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "reapi/gpt-image-2.6-sunburst",
    "prompt": "Minimalist geometric sunrise emblem over alpine peaks, clean flat vector paths",
    "size": "1024x1024",
    "quality": "high",
    "complexity": "medium",
    "output_format": "svg"
  }'
```

### Built-In Magpie MCP Tools

- **`reapi_image`**: Generate or edit images across all enabled reAPI models with full advanced parameters and URL-based edits (`image_urls`, `mask_url`, `markup_url`).
- **`reapi_image_task`**: Free polling by `task_id` (`wait_seconds: 0` performs a single status check).
- **`reapi_image_models`**: Free local catalog discovery (supports `vendor` filtering and `include_all: true`).

---

## URL-Based Image-to-Image Notes

reAPI only accepts **publicly reachable `HTTP(S)` image URLs** (no `data:` URIs or binary multipart uploads):

1. Host reference images on any public storage you prefer (Cloudflare R2, AWS S3, GCS, Aliyun OSS, Tencent COS, GitHub Raw, self-hosted HTTPS, or short-lived presigned URLs).
2. Pass them via `image_urls` in the `reapi_image` MCP tool (or JSON `POST /v1/images/generations` / `POST /v1/images/edits`). Binary multipart uploads to `/v1/images/edits` are rejected with actionable guidance.
3. Pre-flight URL and DNS validation blocks `localhost`, private/link-local/ULA IPs, cloud metadata IPs, and credential-bearing URLs. Avoid uploading private/sensitive files to permanent public buckets; prefer expiring presigned URLs, and save reAPI's expiring output CDN files locally if needed.

---

## Testing

```bash
# Unit & adversarial suite (Node >= 20.3)
npm run test:unit

# Isolated local Magpie sandbox E2E (zero paid API calls)
npm run test:sandbox
```

For local mock testing, `MAGPIE_REAPI_BASE_URL` accepts only `https://api.reapi.ai/v1` or loopback (`127.0.0.1` / `localhost` / `[::1]`) to prevent credential exfiltration.

---

## License

[MIT License](./LICENSE)
