# magpie-reapi-image

[English README](./README.en.md) | [安全策略 (SECURITY.md)](./SECURITY.md)

面向 [Magpie](https://github.com/nicepkg/magpie) 的 **reAPI 全系生图模型开源插件**：通过统一接口接入 **11 家主流厂商、61 个 reAPI 生图模型**（GPT Image 2.6 Sunburst / Flare、Nano Banana 3 / 2.1、Gemini Image、Seedream 5.5、FLUX 3 / 2、Qwen Image 3.0、Wan 2.7、Imagen 4.0、Grok Imagine 2.0、Midjourney V8 / V7、Kling Image 4.0、MiniMax H3 Image、MAI-Image 2.7、Muse Image 2、Z-Image 等）。

插件内置 **“仅官方与原生直连通道（`official_only`）”开关（默认勾选）**，每个模型只注册一次、绝无重复条目，同时默认拦截低价逆向 `Standard` / `*-adobe` / `*-beta` 变体，确保画质与计费完全可控。完全开源、零存储商绑定。

---

## 核心特性

- **一处开关，自由切换官方与全通道**
  - **默认开启（`official_only: true`）**：暴露 **44 个** 无重复模型 —— 包含全部 **11 个** 官方按 Token 计费的 `*-official` 通道 + **33 个** 原生单通道直连模型。请求裸名（如 `gpt-image-2.6-sunburst`、`nano-banana-3`、`gemini-3.1-flash-image-preview`、`grok-imagine-image-2.0`）自动路由到 `*-official`，并在校验层与发包层双重拦截 `*-adobe` / `*-beta`。
  - **取消勾选（`official_only: false`）**：解锁全部 **61 个** 模型（含 `Standard` / `Adobe` / `Beta` 通道），全部采用明确 wire ID 与标签区分，互不覆盖。
- **零重复模型列表**：不再同时列出别名与 `-official` 两条记录，Magpie 模型下拉框干净明了。
- **完整高级能力支持**：
  - **GPT Image 2.6 Sunburst / Flare**：精准分辨率（最长边 `<= 3840`、栅格总像素 `655,360..8,294,400`，原生支持 `3840x2160` 4K）、`complexity`（`low` / `medium` / `high`，零额外费用）、`quality`（含 `xhigh` / `max`）、原生矢量 `svg` 与多帧动态 `gif`、透明背景、`mask_url` / `markup_url`。
  - **多家族参数自动适配**：调用 `reapi_image` 或 `/v1/images/generations` 时，统一传 `image_urls` / `size` / `aspect_ratio` / `resolution` 等参数，插件按模型家族自动翻译为 reAPI 所需的线缆字段（如 Seedream 的 `image`、MiniMax 的 `images` + `area`、Kling 4.0 的 `contents` + `settings`、Z-Image 的 `width`/`height`、Nano Banana 的 `thinking_level` / `google_search` / `svg_layering`、Midjourney 的 `cref`/`sref`/`dref`/`version`/`speed` 等）。
- **实时余额与 Token 用量**：对接 `GET /v1/balance`，在 Magpie 中实时查看 USD 与 Credits 余额；完成响应带回 `billing` 与标准化 `usage` 字段。
- **防重复扣费机制**：
  - 同一请求在途或超时重试时，基于 `apiKey + payload` 哈希同步合并并复用已有 `task_id`（`dedupe_identical`，默认开启）。
  - 提交阶段若遇 `408`/`409`/`5xx`/网络超时或读流中断，进入 5 分钟冷却期防止客户端盲目重试双倍扣费，并无条件返回 `x-should-retry: false` 与 `x-reapi-task-id`。
  - 内置免费查单工具 `reapi_image_task`（轮询 0 费用），超时后可随时取回成片。
- **存储无关的 URL 图生图**：不绑定任何对象存储或云厂商；只需传入任意公网可访问的 `HTTP(S)` 图片 URL 即可图生图（详见下方说明）。

---

## 快速安装与登录

### 1. 安装插件

```bash
magpie plugin add github:jiasongji/magpie-reapi-image
```

### 2. 登录 reAPI API Key

前往 [reapi.ai/settings/apikeys](https://reapi.ai/settings/apikeys) 获取 API Key，然后执行：

```bash
magpie plugin login reapi
```

或在 Magpie 界面 **Providers → reAPI (Image Generation)** 中粘贴 API Key 并保存。

### 3. 查看余额与模型列表

```bash
magpie quota --json
curl -s "http://127.0.0.1:3425/v1/models?kind=image"
```

---

## 插件选项（Magpie UI 或 CLI）

可在 Magpie UI **Providers → reAPI (Image Generation)** 勾选，或通过 CLI 设置：

```bash
# 例：关闭「仅官方与原生直连通道」以解锁全部 61 个模型（含 Standard / Adobe）
magpie plugin options reapi '{"official_only":false}'

# 恢复默认（仅官方 11 个 + 原生直连 33 个 = 44 个模型）
magpie plugin options reapi '{"official_only":true}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `official_only` | `true` | 仅暴露 `*-official` 官方按 Token 通道（11 个）与原生直连单通道模型（33 个），隐藏并拦截 `Standard` / `Adobe` / `Beta`。 |
| `return_url` | `false` | 返回 reAPI 临时 CDN URL 而非下载为 `b64_json`。保持关闭以兼容 OpenAI SDK/Codex 并准确保留 SVG 的 `image/svg+xml`。 |
| `moderation_low` | `false` | 调用方未传 `moderation` 时，为 GPT Image 系列默认附加 `moderation: "low"`。 |
| `long_poll_timeout` | `false` | 将 HTTP 轮询等待上限从 3 分钟延长至 9 分钟（适合 4K/8K/max 任务；若超 5 分钟请同步调大 Magpie 设置里的「图像生成超时」）。 |
| `dedupe_identical` | `true` | 相同请求在途或超时重试时复用原 `task_id`，避免客户端自动重试造成重复扣费。 |

---

## 支持的模型一览

> 也可随时调用零费用的 MCP 工具 `reapi_image_models`（支持按 `vendor` 筛选或 `include_all: true` 查看全通道明细）。

### A. 官方多通道模型（11 个，默认走 `*-official`）

| 厂商 | 默认模型 ID（`official_only: true`） | 实际发包 Wire ID | 关键特性 |
| --- | --- | --- | --- |
| OpenAI | `gpt-image-2.6-sunburst` | `gpt-image-2.6-sunburst-official` | 最高质量、精准 4K、`complexity`、SVG/GIF、16 图参考、mask/markup |
| OpenAI | `gpt-image-2.6-flare` | `gpt-image-2.6-flare-official` | 高速档、精准 4K、`complexity`、SVG/GIF、16 图参考、mask/markup |
| OpenAI | `gpt-image-2.5-sunburst` / `gpt-image-2.5-flare` / `gpt-image-2` | `*-official` | 经典 GPT Image 系列，16 图参考、mask |
| Google | `nano-banana-3` | `nano-banana-3-official` | 最高 8K、`thinking_level`、`google_search`、`svg_layering`、14 图参考 |
| Google | `nano-banana-2.1` | `nano-banana-2.1-official` | 最高 4K、`google_search`、14 图参考 |
| Google | `gemini-3.1-flash-image-preview` / `gemini-3-pro-image-preview` / `gemini-2.5-flash-image-preview` | `*-official` | Gemini 原生生图、14 图参考、最高 4 张 |
| xAI | `grok-imagine-image-2.0` | `grok-imagine-image-2.0-official` | 最高 4K、10 图参考、最多 12 张 |

> 当关闭 `official_only` 后，还会额外解锁以上模型的 **11 个 `Standard`**、**5 个 `*-adobe`** 与 **1 个 `gpt-image-2-beta`** 通道（全部以明确 wire ID 列出，避免误选）。

### B. 原生单通道直连模型（33 个，默认全部可用）

| 厂商 | 模型 ID | 关键特性 |
| --- | --- | --- |
| ByteDance | `doubao-seedream-5-5`, `doubao-seedream-5-0-pro`, `doubao-seedream-5-0-flash`, `doubao-seedream-5-0-lite` | 10 图参考（自动映射为 `image`）、最高 4K、`layer_decomposition`（5.5） |
| Black Forest Labs | `flux-3-image`, `flux-2-pro`, `flux-2-max`, `flux-2-flex`, `flux-2`, `flux-kontext-max`, `flux-kontext-pro` | 4–10 图参考、最高 4K、`grounding`（FLUX 3）、`safety_tolerance` |
| Alibaba | `qwen-image-3.0-pro`, `qwen-image-3.0`, `qwen-image-2.1`, `qwen-image-2`, `wan2.7-image-pro`, `wan2.7-image`, `z-image-pro`, `z-image` | Qwen/Wan 支持参考图、`negative_prompt`、`prompt_extend`；Z-Image 支持 `256..2560` 自定义宽高 |
| Google | `nano-banana-2-lite`, `imagen-4-0` | Nano Banana 2 Lite（14 图参考）；Imagen 4.0（纯文生图） |
| xAI | `grok-imagine` | 最多 10 张 |
| Meta | `muse-image-2`, `muse-image` | 10 图参考、`content_filter` |
| Microsoft AI | `mai-image-2.7`, `mai-image-2.7-flash`, `mai-image-2.6` | 5 图参考、`width`/`height`、背景模式 |
| MiniMax | `minimax-h3-image`, `minimax-h3-image-highspeed` | 16 图参考（自动映射为 `images`）、`area`（1K/2K/4K）、最多 10 张 |
| Kuaishou | `kling-image-4-0`, `kling-image-4-0-long-image` | 10 图参考（自动映射为 `contents` + `settings`）、最多 9 张 |
| Midjourney | `midjourney` (V8), `mj-v7` (V7) | `version`/`speed`/`style`/`niji`/`stylize`/`chaos`/`weird`/`tile`/`raw`/`cref`/`sref`/`dref` |

---

## 使用方式

### 方式一：标准 OpenAI 兼容接口（文生图）

通过 Magpie 本地网关 `http://127.0.0.1:3425/v1/images/generations` 直接调用：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "reapi/gpt-image-2.6-sunburst",
    "prompt": "Minimalist geometric brand emblem of a sunrise over alpine peaks, clean vector strokes",
    "size": "1024x1024",
    "quality": "high",
    "complexity": "medium",
    "output_format": "svg"
  }'
```

### 方式二：Magpie 内置 MCP 工具（推荐用于高级参数与图生图）

安装后 Magpie 会自动挂载 3 个 MCP 工具：

1. **`reapi_image`**：统一生图与 URL 图生图工具，支持全系高级参数（`complexity`、`output_format: "svg" | "gif"`、`frame_count`、`thinking_level`、`google_search`、`image_urls`、`mask_url`、`markup_url`、`cref`/`sref`/`dref` 等）。
2. **`reapi_image_task`**：免费按 `task_id` 查询进度与取回成片（`wait_seconds: 0` 可做单次状态检查）。
3. **`reapi_image_models`**：本地免费查询当前可用模型、通道与能力矩阵。

---

## 图生图（Image-to-Image）使用说明与注意事项

reAPI 服务端**仅接受公网可访问的 `HTTP(S)` 图片 URL**，不接受 `data:` Base64 URI 或二进制 multipart 上传：

1. **存储完全自由**：你可以把本地原图放到任意你习惯的公网图床或对象存储（如 Cloudflare R2、AWS S3、阿里云 OSS、腾讯云 COS、GitHub Release/Raw、自建 HTTPS 静态服务、临时签名 URL 等）。本插件不硬编码任何存储服务。
2. **推荐使用 `reapi_image` MCP 工具传 `image_urls`**：
   - 标准 `/v1/images/edits` 接口（如 OpenAI SDK）常把图片转成二进制 multipart 上传，会被明确拦截并提示改用 `reapi_image` + 公网 URL。
   - 也可以直接向 `POST /v1/images/generations` 或 `POST /v1/images/edits` 发送 JSON body（含 `image_urls: ["https://..."]`）。
3. **安全与隐私提示**：
   - 插件会在发包前校验参考图 URL 语法与 DNS 解析，自动阻断 `localhost`、内网 IP（RFC1918/ULA/Link-local）、云元数据地址及含凭据 URL（`user:pass@host`）。
   - 请勿把含个人隐私、机密或未授权商业素材的图片公开上传到无过期机制的公共图床；推荐使用带短期过期时间的预签名 URL。
   - reAPI 生成结果返回的 CDN 链接具时效性，需要长期保留请及时下载保存到本地。

---

## 开发与本地测试

```bash
# 运行全部单元测试与对抗测试（Node >= 20.3）
npm run test:unit

# 在隔离的本地 Magpie 沙箱中运行端到端测试（不消耗任何真实额度）
npm run test:sandbox
```

开发调试时可通过环境变量 `MAGPIE_REAPI_BASE_URL` 指向本地 mock 服务（仅允许 `https://api.reapi.ai/v1` 或 `http://127.0.0.1` / `localhost` / `[::1]`，拒绝非受信任公网域名以防止 API Key 泄漏）。

---

## 开源许可

[MIT License](./LICENSE)
