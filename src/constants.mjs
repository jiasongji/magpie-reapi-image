// Core constants and safety limits for the Magpie reAPI Image Generation plugin.

export const PROVIDER_ID = "reapi"
export const PROVIDER_NAME = "reAPI (Image Generation)"
export const DEFAULT_API_BASE = "https://api.reapi.ai/v1"
export const WEBSITE_URL = "https://reapi.ai"
export const KEYS_URL = "https://reapi.ai/settings/apikeys"
export const API_BASE_ENV = "MAGPIE_REAPI_BASE_URL"

export const DEFAULT_MODEL = "gpt-image-2.6-sunburst-official"

export const VALID_QUALITIES = Object.freeze(
  new Set(["auto", "low", "medium", "high", "xhigh", "max"]),
)
export const VALID_COMPLEXITIES = Object.freeze(new Set(["low", "medium", "high"]))
export const VALID_BACKGROUNDS = Object.freeze(
  new Set(["auto", "opaque", "transparent"]),
)
export const VALID_OUTPUT_FORMATS = Object.freeze(
  new Set(["png", "jpeg", "gif", "svg", "webp"]),
)
export const VALID_GPT26_OUTPUT_FORMATS = Object.freeze(
  new Set(["png", "jpeg", "gif", "svg"]),
)
export const VALID_MODERATIONS = Object.freeze(new Set(["auto", "low"]))
export const VALID_RESPONSE_FORMATS = Object.freeze(new Set(["b64_json", "url"]))
export const VALID_RESOLUTIONS = Object.freeze(
  new Set(["auto", "0.5k", "768sq", "1k", "1.5k", "2k", "4k", "8k", "4mp", "quality"]),
)

export const MAX_PROMPT_CHARS = 32_000
export const MAX_EXTENDED_PROMPT_CHARS = 50_000
export const MAX_IMAGE_URLS = 16
export const MAX_URL_LENGTH = 4096
export const MAX_N = 12
export const MAX_OUTPUT_URLS = 12

export const MIN_RASTER_PIXELS = 655_360
export const MAX_RASTER_PIXELS = 8_294_400
export const MAX_EDGE_PIXELS = 3840
export const SIZE_MULTIPLE = 16

export const MIN_GIF_FRAMES = 2
export const MAX_GIF_FRAMES = 16
export const DEFAULT_GIF_FRAMES = 9
export const MIN_GIF_DURATION_MS = 20
export const MAX_GIF_DURATION_MS = 60_000

export const DEFAULT_POLL_INTERVAL_MS = 2500
export const MIN_POLL_INTERVAL_MS = 100
export const DEFAULT_POLL_TIMEOUT_MS = 180_000
export const LONG_POLL_TIMEOUT_MS = 540_000 // 9 min — stays under OpenAI SDK 10 min default timeout
export const HTTP_REQUEST_TIMEOUT_MS = 30_000
export const BALANCE_TIMEOUT_MS = 15_000
export const DOWNLOAD_TIMEOUT_MS = 120_000
export const DNS_LOOKUP_TIMEOUT_MS = 3_000
export const NOT_FOUND_GRACE_MS = 10_000

// Kept safely below typical 60s MCP client timeouts so task_id is always returned on slow jobs.
export const DEFAULT_TOOL_WAIT_SECONDS = 35
export const MAX_TOOL_WAIT_SECONDS = 45

export const MAX_JSON_BODY_BYTES = 1024 * 1024 // 1 MiB incoming JSON / text multipart cap
export const MAX_API_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB upstream JSON API response cap
export const MAX_MULTIPART_FIELDS = 64
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024 // 64 MiB per output file
export const MAX_TOTAL_DOWNLOAD_BYTES = 96 * 1024 * 1024 // 96 MiB aggregate cap per HTTP request
export const MAX_TOOL_BASE64_BYTES = 8 * 1024 * 1024 // 8 MiB aggregate cap for MCP inline base64
export const MAX_REDIRECTS = 5
export const MAX_POLL_RETRIES = 3
export const MIN_RETRY_AFTER_MS = 250
export const MAX_RETRY_AFTER_MS = 30_000

export const DEDUPE_TTL_MS = 15 * 60 * 1000
export const DEDUPE_MAX_ENTRIES = 256
export const MAX_PENDING_DEDUPE = 64
export const AMBIGUOUS_SUBMIT_COOLDOWN_MS = 5 * 60 * 1000
export const SINGLE_CHECK_TIMEOUT_MS = 5_000

export const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/
export const ACCOUNT_ID_PATTERN = /^reapi(?:#[A-Za-z0-9_-]{1,32})?$/
