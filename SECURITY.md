# Security Policy

## Reporting a Vulnerability

If you discover a security issue in `magpie-reapi-image`, please open a private security advisory on GitHub (`jiasongji/magpie-reapi-image` → Security → Advisories) or contact the maintainer directly before posting public details.

---

## Security & Safety Guarantees

1. **Strict Model & Channel Allowlisting (`official_only` Defense-in-Depth)**
   - Both request validation (`src/validate.mjs`) and the reAPI transport client (`src/reapi.mjs`) independently enforce the active model allowlist.
   - When `official_only` is enabled (default), only the 11 `*-official` tracks and 33 native single-channel direct models can be submitted; `Standard`, `*-adobe`, and `*-beta` channels are rejected pre-flight.

2. **Credential Isolation & Fail-Closed Auth**
   - `MAGPIE_REAPI_BASE_URL` only accepts `https://api.reapi.ai/v1` or loopback (`http://127.0.0.1`, `http://localhost`, `http://[::1]`) so API keys can never be redirected to untrusted hosts.
   - All API calls disable automatic HTTP redirects (`redirect: "manual"`) and reject any `300..399` status to prevent Bearer token leakage across origins.
   - Active API keys are checked live via `getAuth()` on every request and fail closed (`401`) immediately after sign-out.
   - Error messages and response headers pass through secret redaction (`redactSecrets`) and CRLF sanitization.

3. **SSRF & DNS Rebinding Protection (Inputs & Outputs)**
   - Reference URLs across all model families (`image_urls`, `image`, `images`, `mask_url`, `markup_url`, `cref`, `sref`, `dref`, Kling `contents[].url`) are syntax-checked and DNS-resolved pre-flight as local defense-in-depth to block loopback, RFC1918, CGNAT, link-local, ULA, IPv4-mapped/6to4/Teredo/NAT64/multicast/IANA-reserved IPv6, double-dot/single-label/`.local`/`.internal` hostnames, credential-bearing URLs, and control characters (upstream reAPI performs the actual remote fetch of reference images).
   - Output CDN downloads verify every redirect hop (max 5 hops), enforce `HTTPS` on non-loopback targets, resolve DNS and connect directly to the validated IP via pinned `node:https` sockets with `agent: false` (preventing keep-alive pool bypass), SNI, and TLS verification (`rejectUnauthorized: true`) whenever the active runtime does not route HTTPS fetches through an explicit proxy (`HTTPS_PROXY`/`NO_PROXY`-aware; Node ignores env proxies unless `NODE_USE_ENV_PROXY=1`).

4. **Strict Media Verification & Untrusted SVG Notice**
   - Downloaded image bytes are verified by magic bytes (PNG, JPEG, GIF, WebP, or strict `<svg` XML root sniffing after bounded 16 KiB preamble & comment stripping, rejecting HTML5/script-wrapped responses).
   - **SVG Safety Notice**: Upstream-generated SVGs are untrusted XML documents. Do not inline raw SVG markup directly into privileged web pages without sanitization or `<img src>` / sandboxed CSP isolation.

5. **Bounded Memory & Anti-Double-Billing**
   - Request bodies (JSON & multipart), upstream API JSON responses, and CDN downloads are stream-bounded with abort-safe byte readers (`readBoundedBytes`), pending submission concurrency limits (`MAX_PENDING_DEDUPE = 64`), and aggregate download caps.
   - Synchronous in-flight deduplication (`SHA-256(apiKey + payload)`), 5-minute cooldown after ambiguous submission failures (`408`/`409`/`5xx`/timeout/stream errors), post-submit `task_id` retention across non-refunded failures and download/verify errors, pre-grace 404 retention, and unconditional `x-should-retry: false` protect users against accidental double billing.
