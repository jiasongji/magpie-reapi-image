# magpie-reapi-image

[![CI](https://github.com/jiasongji/magpie-reapi-image/actions/workflows/ci.yml/badge.svg)](https://github.com/jiasongji/magpie-reapi-image/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Install in Magpie](https://img.shields.io/badge/Magpie-One--Click%20Install-F59E0B)](https://usemagpie.ai/p/github/jiasongji/magpie-reapi-image)

**[简体中文文档 → README.md](./README.md)** · **[Security Policy (SECURITY.md)](./SECURITY.md)** · **[Magpie Plugin Docs](https://usemagpie.ai/docs/zh/plugins)**

Open-source [Magpie](https://usemagpie.ai) ([GitHub](https://github.com/yetone/magpie)) & OpenCode provider plugin for **all reAPI image generation models** — covering **11 vendors and 61 models** (GPT Image 2.6 Sunburst / Flare, Nano Banana 3 / 2.1, Gemini Image, Seedream 5.5, FLUX 3 / 2, Qwen Image 3.0, Wan 2.7, Imagen 4.0, Grok Imagine 2.0, Midjourney V8 / V7, Kling Image 4.0, MiniMax H3 Image, MAI-Image 2.7, Muse Image 2, Z-Image, and more).

Ships with the **Official & Direct Channels Only (`official_only`) toggle enabled by default**: every model appears **once** (zero duplicate alias/wire-ID rows) while hiding and blocking lower-cost reverse `Standard`, `*-adobe`, and `*-beta` tracks unless explicitly unlocked. Fully open-source and storage-agnostic.

> [!NOTE]
> This is a local, third-party open-source Magpie provider plugin. It uses only your personal API key from [reapi.ai](https://reapi.ai), sends requests directly to `https://api.reapi.ai/v1` with no intermediary server, and stores credentials locally via Magpie in `~/.config/magpie/plugin-auth.json` (`0600` permissions, OpenCode `auth.json`-compatible).

---

## Screenshots

### 1. Installed Plugin & Auto-Mounted MCP Tools

After installation, **Extensions → Plugins → Installed** displays `reAPI (Image Generation)` along with its 3 built-in MCP tools (`reapi_image`, `reapi_image_task`, `reapi_image_models`):

![Installed plugin and MCP tools in Magpie](./docs/images/magpie-plugins-installed.png)

### 2. Live Credit Balance & Deduplicated Official Models

Under **My Models → Providers → reAPI (Image Generation)**, view your live USD & Credits balance (`GET /v1/balance`) and clean vendor-grouped models with zero duplicate rows:

![reAPI provider balance and models in Magpie](./docs/images/magpie-provider-balance.png)

### 3. Image Model Matrix & `official_only` Toggle

Scroll down inside the provider panel to inspect all **44 enabled image models** and toggle any of the 5 plugin options (including `official_only` and `dedupe_identical`, both enabled by default):

![Image models and plugin options in Magpie](./docs/images/magpie-plugin-options.png)

---

## Key Features

- **Single `official_only` toggle (ON by default)**
  - **Enabled (`true`)**: Exposes **44 deduplicated models** — all **11** explicit `*-official` token-billed tracks plus **33** native single-channel direct models. Bare names (`gpt-image-2.6-sunburst`, `nano-banana-3`, etc.) route strictly to `*-official`, and `*-adobe` / `*-beta` are blocked in both validation and transport layers.
  - **Disabled (`false`)**: Unlocks all **61** models (including `Standard`, `Adobe`, and `Beta` tracks) using unambiguous wire IDs and channel tags.
- **Full parameter translation across 15 model families**
  - **GPT Image 2.6 Sunburst / Flare**: exact pixel resolutions (edge `<= 3840`, raster area `655,360..8,294,400`, native `3840x2160` 4K), `complexity` (`low` / `medium` / `high`, zero extra cost), `quality` (`xhigh` / `max`), native vector `svg` (preserving `image/svg+xml`) & animated `gif`, transparency, `mask_url` / `markup_url`.
  - **Automatic wire adaptation**: callers pass unified fields (`image_urls`, `size`, `aspect_ratio`, `resolution`) and the plugin translates them to each family's wire schema (Seedream `image`, MiniMax `images` + `area`, Kling 4.0 `contents` + `settings`, Z-Image `width`/`height`, Nano Banana `thinking_level`/`google_search`/`svg_layering`, Midjourney `cref`/`sref`/`dref`/`version`/`speed`, etc.).
- **Live balance & token billing**: Integrates `GET /v1/balance` for USD + credit display in Magpie UI & `magpie quota`, returning sanitized `billing` + OpenAI-compatible `usage`.
- **Anti-double-billing protections**: Synchronous in-flight & retry deduplication (`SHA-256(apiKey + payload)`), 5-minute cooldown after ambiguous submit failures (`408`/`409`/`5xx`/timeout), post-submit `task_id` retention on non-refunded failures, unconditional `x-should-retry: false`, and free polling via `reapi_image_task`.
- **Storage-agnostic URL image-to-image**: Works with any public `HTTP(S)` image URL (no hardcoded cloud bucket) with pre-flight SSRF and DNS checks.

---

## Installation & Sign-In Guide

> **Prerequisites**: [Magpie](https://usemagpie.ai/#get) (`>= 0.1.5000`, desktop app, `magpie web`, or CLI) and a [reAPI](https://reapi.ai) account. Magpie automatically manages its embedded Bun runtime — no manual `npm install` or build step required.

### Method 1: One-Click Install Link / Magpie GUI (Recommended)

1. **One-click link**: Click 👉 **[Open magpie-reapi-image in Magpie](https://usemagpie.ai/p/github/jiasongji/magpie-reapi-image)** in your browser. Magpie will open the plugin detail dialog with README and an **Install** button (links never auto-install silently).
2. **Or install manually in Magpie**:
   - Open **Extensions → Plugins → Discover** and search `magpie-reapi-image` (tagged `magpie-plugin` under *Unofficial Plugins · GitHub*);
   - Or paste the repo spec into the **Install plugin** box at the bottom of **Discover**:
     ```text
     github:jiasongji/magpie-reapi-image
     ```
     and click **Install**.
3. **Sign in with your reAPI API key**:
   - Create an API key at [reapi.ai/settings/apikeys](https://reapi.ai/settings/apikeys);
   - Open **My Models → Providers → reAPI (Image Generation)**, paste your API key, and save to view your live balance and 44 enabled image models.

### Method 2: Magpie CLI

```bash
# 1. Install from GitHub
magpie plugin add github:jiasongji/magpie-reapi-image

# 2. Sign in interactively (saved with 0600 permissions in ~/.config/magpie/plugin-auth.json)
magpie plugin login reapi

# 3. Verify plugin status, live balance, and image models
magpie plugin ls
magpie quota --json
curl -s "http://127.0.0.1:3425/v1/models?kind=image"
```

### Method 3: Local Clone / Unzipped Folder

```bash
git clone https://github.com/jiasongji/magpie-reapi-image.git
magpie plugin add ./magpie-reapi-image
magpie plugin login reapi
```

> [!IMPORTANT]
> Per Magpie plugin conventions, pass the **extracted folder path** (not a `.tgz` archive) and keep the folder in place. `magpie plugin update` does not overwrite local path plugins.

### Using Models & MCP Tools in Agents

- **Default image generation model**: Open **Settings → Models → Image** in Magpie and select any enabled model (e.g., `reapi/gpt-image-2.6-sunburst` or `reapi/nano-banana-3`).
- **MCP tools in any Agent**: Click the copy icon on the installed plugin card to copy the Streamable HTTP MCP endpoint `http://127.0.0.1:3425/mcp/magpie/tools` (or run `magpie plugin builtin on tools`), exposing `reapi_image`, `reapi_image_task`, and `reapi_image_models`.

---

## Plugin Options

Toggle in Magpie UI (**Providers → reAPI (Image Generation) → Plugin Options**) or via CLI:

```bash
# Unlock all 61 channels (including Standard / Adobe / Beta)
magpie plugin options reapi '{"official_only":false}'

# Restore default (44 Official + Direct models)
magpie plugin options reapi '{"official_only":true}'
```

| Option Key | Default | Description |
| --- | --- | --- |
| `official_only` | `true` | Expose only `*-official` (11) and native single-channel direct models (33); hide & block `Standard` / `Adobe` / `Beta`. |
| `return_url` | `false` | Return reAPI's temporary CDN URLs instead of base64 (`b64_json`). Keep off for OpenAI SDKs, Codex, and proper `image/svg+xml` handling. |
| `moderation_low` | `false` | Default `moderation: "low"` on GPT Image models when omitted by the caller. |
| `long_poll_timeout` | `false` | Extend HTTP polling timeout from 3 min to 9 min for 4K/8K/`max` jobs. |
| `dedupe_identical` | `true` | Reuse in-flight/timed-out `task_id` on identical retries to prevent double billing. |

---

## Supported Models

> Call the free local MCP tool `reapi_image_models` anytime (supports `vendor` filter and `include_all: true` to inspect all 61 channels).

### A. Official Multi-Track Models (11 models, routed to `*-official` by default)

| Vendor | Default ID (`official_only: true`) | Upstream Wire ID | Highlights |
| --- | --- | --- | --- |
| OpenAI | `gpt-image-2.6-sunburst` | `gpt-image-2.6-sunburst-official` | Top quality, exact 4K, `complexity`, SVG/GIF, 16 refs, mask/markup |
| OpenAI | `gpt-image-2.6-flare` | `gpt-image-2.6-flare-official` | Fast tier, exact 4K, `complexity`, SVG/GIF, 16 refs, mask/markup |
| OpenAI | `gpt-image-2.5-sunburst` / `gpt-image-2.5-flare` / `gpt-image-2` | `*-official` | Legacy GPT Image series, 16 refs, mask |
| Google | `nano-banana-3` | `nano-banana-3-official` | Up to 8K, `thinking_level`, `google_search`, `svg_layering`, 14 refs |
| Google | `nano-banana-2.1` | `nano-banana-2.1-official` | Up to 4K, `google_search`, 14 refs |
| Google | `gemini-3.1-flash-image-preview` / `gemini-3-pro-image-preview` / `gemini-2.5-flash-image-preview` | `*-official` | Gemini native image generation, 14 refs, up to 4 images |
| xAI | `grok-imagine-image-2.0` | `grok-imagine-image-2.0-official` | Up to 4K, 10 refs, up to 12 images |

> Disabling `official_only` additionally unlocks **11 `Standard`**, **5 `*-adobe`**, and **1 `gpt-image-2-beta`** tracks under unambiguous wire IDs.

### B. Native Single-Channel Direct Models (33 models, enabled by default)

| Vendor | Model IDs | Highlights |
| --- | --- | --- |
| ByteDance | `doubao-seedream-5-5`, `doubao-seedream-5-0-pro`, `doubao-seedream-5-0-flash`, `doubao-seedream-5-0-lite` | 10 refs (mapped to `image`), up to 4K, `layer_decomposition` (5.5) |
| Black Forest Labs | `flux-3-image`, `flux-2-pro`, `flux-2-max`, `flux-2-flex`, `flux-2`, `flux-kontext-max`, `flux-kontext-pro` | 4–10 refs, up to 4K, `grounding` (FLUX 3), `safety_tolerance` |
| Alibaba | `qwen-image-3.0-pro`, `qwen-image-3.0`, `qwen-image-2.1`, `qwen-image-2`, `wan2.7-image-pro`, `wan2.7-image`, `z-image-pro`, `z-image` | Qwen/Wan ref edits, `negative_prompt`, `prompt_extend`; Z-Image `256..2560` custom `width`/`height` |
| Google | `nano-banana-2-lite`, `imagen-4-0` | Nano Banana 2 Lite (14 refs); Imagen 4.0 (text-to-image) |
| xAI | `grok-imagine` | Up to 10 images |
| Meta | `muse-image-2`, `muse-image` | 10 refs, `content_filter` |
| Microsoft AI | `mai-image-2.7`, `mai-image-2.7-flash`, `mai-image-2.6` | 5 refs, `width`/`height`, background control |
| MiniMax | `minimax-h3-image`, `minimax-h3-image-highspeed` | 16 refs (mapped to `images`), `area` (`1K`/`2K`/`4K`), up to 10 images |
| Kuaishou | `kling-image-4-0`, `kling-image-4-0-long-image` | 10 refs (mapped to `contents` + `settings`), up to 9 images |
| Midjourney | `midjourney` (V8), `mj-v7` (V7) | `version`/`speed`/`style`/`niji`/`stylize`/`chaos`/`weird`/`tile`/`raw`/`cref`/`sref`/`dref` |

---

## Usage Examples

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

### URL-Based Image-to-Image Notes

reAPI only accepts **publicly reachable `HTTP(S)` image URLs** (no `data:` URIs or binary multipart uploads):

1. Host reference images on any public storage you prefer (Cloudflare R2, AWS S3, GCS, Aliyun OSS, Tencent COS, GitHub Raw, self-hosted HTTPS, or short-lived presigned URLs).
2. Pass them via `image_urls` in the `reapi_image` MCP tool (or JSON `POST /v1/images/generations` / `POST /v1/images/edits`). Binary multipart uploads to `/v1/images/edits` are rejected with actionable guidance.
3. Pre-flight URL & DNS validation blocks `localhost`, private/link-local/ULA IPs, cloud metadata IPs, and credential-bearing URLs. Avoid uploading private/sensitive files to permanent public buckets; prefer expiring presigned URLs and save expiring output CDN files locally if needed.

---

## Updating, Uninstalling & Local Development

### Update & Uninstall

```bash
# Update to latest commit
magpie plugin update github:jiasongji/magpie-reapi-image

# Optional: enable automatic updates
magpie plugin autoupdate github:jiasongji/magpie-reapi-image on

# Sign out or uninstall
magpie plugin logout reapi
magpie plugin rm github:jiasongji/magpie-reapi-image
```

### Local Testing

```bash
# Run all 49 unit & adversarial tests (Node >= 20.3 or Bun)
npm run test:unit

# Isolated local Magpie sandbox E2E (zero paid API calls, never touches ~/.config/magpie)
npm run test:sandbox
```

For local mock testing, `MAGPIE_REAPI_BASE_URL` accepts only `https://api.reapi.ai/v1` or loopback (`127.0.0.1` / `localhost` / `[::1]`) to prevent credential exfiltration.

---

## License

[MIT License](./LICENSE)
