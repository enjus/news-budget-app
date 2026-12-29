#!/usr/bin/env node
/**
 * Stage 6b App Proxy smoke test for footage uploads
 * (docs/video-edit-requests.md §10 stage 6b; the steps are in §11).
 *
 * Uploads one file to a Video edit request through the real app URL (App
 * Proxy + Apache + BASE_PATH) with tus, printing each chunk's duration and
 * HTTP status, can cut the upload off partway and resume it, and finishes by
 * downloading the file back through the app and comparing SHA-256 hashes.
 *
 * Usage (from a checkout with node_modules installed, outside the office network):
 *
 *   read -rs SMOKE_COOKIE_HEADER && export SMOKE_COOKIE_HEADER   # paste the cookies, press Return
 *   node scripts/tus-smoke-test.mjs <base-url> <request-id> <file> [options]
 *
 *   <base-url>   the app's URL including BASE_PATH, e.g. https://ornews-advancelocal.msappproxy.net
 *   <request-id> a Video edit request you may upload to (REQUESTED, ASSIGNED or IN_PROGRESS)
 *   <file>       the file to upload
 *
 * Options:
 *   --chunk-mb <n>          chunk size in MiB (default 16, the server default)
 *   --interrupt-after <n>   abort the upload once n MiB have been sent and exit,
 *                           leaving the upload URL in .tus-smoke-<file name>.url
 *   --resume                continue the upload saved in that file from the
 *                           server's offset, then download and compare
 *
 * Auth: production is behind Azure App Proxy with Microsoft pre-authentication,
 * so a script can't sign in. It borrows a signed-in browser's cookies instead:
 * SMOKE_COOKIE_HEADER is a Cookie header line, `name=value` pairs joined by
 * "; ", holding the App Proxy cookies (names starting `AzureAppProxy`) and the
 * app's session cookie (`__Secure-next-auth.session-token`, or its `.0`, `.1`
 * parts), copied from Chrome DevTools → Application → Cookies for
 * https://ornews-advancelocal.msappproxy.net. docs/video-edit-requests.md §11
 * (stage 6b, step 5) says exactly how. It's read from the environment only,
 * never a command-line argument, so it stays out of shell history. Those
 * cookies are a live sign-in: don't paste them anywhere else, and sign out of
 * the app afterwards to end them. A redirect to login.microsoftonline.com means
 * App Proxy didn't accept them; the script stops and says so.
 *
 * Exit codes: 0 finished and hashes match, 2 interrupted on purpose, 1 anything else.
 */
import { createHash } from "node:crypto"
import { createReadStream, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import tus from "tus-js-client"

const MiB = 1024 * 1024

function usage(message) {
  if (message) console.error(`Error: ${message}\n`)
  console.error(
    "Usage: node scripts/tus-smoke-test.mjs <base-url> <request-id> <file>\n" +
      "         [--chunk-mb 16] [--interrupt-after <MiB>] [--resume]\n" +
      "Cookies go in SMOKE_COOKIE_HEADER (read -rs SMOKE_COOKIE_HEADER && export SMOKE_COOKIE_HEADER).",
  )
  process.exit(1)
}

// ─── Arguments ───────────────────────────────────────────────────────────────

const args = process.argv.slice(2)
const positional = []
const options = { chunkMb: 16, interruptAfter: null, resume: false }
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === "--chunk-mb") options.chunkMb = Number(args[++i])
  else if (a === "--interrupt-after") options.interruptAfter = Number(args[++i])
  else if (a === "--resume") options.resume = true
  else if (a === "--help" || a === "-h") usage()
  else if (a.startsWith("--")) usage(`unknown option ${a}`)
  else positional.push(a)
}
if (args.some((a) => /next-auth|AzureAppProxy/i.test(a))) {
  usage("pass cookies in SMOKE_COOKIE_HEADER, never on the command line (it would land in shell history)")
}
if (positional.length !== 3) usage()
const [baseArg, visualId, filePath] = positional
if (!(options.chunkMb > 0)) usage("--chunk-mb must be a positive number")
if (options.interruptAfter !== null && !(options.interruptAfter > 0)) usage("--interrupt-after must be a positive number")
if (options.interruptAfter !== null && options.resume) usage("use --interrupt-after or --resume, not both")
if (!existsSync(filePath)) usage(`no such file: ${filePath}`)

const base = baseArg.replace(/\/+$/, "")
let baseUrl
try {
  baseUrl = new URL(base)
} catch {
  usage(`not a URL: ${baseArg}`)
}
const endpoint = `${base}/api/visuals/uploads`

// ─── Cookies ─────────────────────────────────────────────────────────────────

const cookie = (process.env.SMOKE_COOKIE_HEADER ?? "")
  .replace(/^\s*cookie:\s*/i, "") // tolerate a pasted "Cookie: …" line
  .replace(/[\r\n]+/g, "")
  .trim()
if (!cookie) {
  usage(
    "set SMOKE_COOKIE_HEADER to the browser's cookies, `name=value` pairs joined by \"; \" " +
      "(see docs/video-edit-requests.md §11, stage 6b step 5)",
  )
}
const cookieNames = cookie
  .split(";")
  .map((pair) => pair.trim())
  .filter(Boolean)
  .map((pair) => (pair.includes("=") ? pair.slice(0, pair.indexOf("=")).trim() : null))
if (cookieNames.includes(null)) {
  usage("SMOKE_COOKIE_HEADER must be `name=value` pairs joined by \"; \"; one entry has no \"=\"")
}
const hasSession = cookieNames.some((n) => /^(__Secure-)?next-auth\.session-token(\.\d+)?$/.test(n))
const hasAppProxy = cookieNames.some((n) => n.startsWith("AzureAppProxy"))
// Names only, never values.
console.log(`Cookies: ${cookieNames.join(", ")}`)
if (!hasSession) usage("SMOKE_COOKIE_HEADER has no next-auth.session-token cookie (the app's sign-in)")
if (!hasAppProxy && baseUrl.hostname.endsWith(".msappproxy.net")) {
  usage("SMOKE_COOKIE_HEADER has no AzureAppProxy… cookie, which App Proxy needs before the request reaches the app")
}

/**
 * Null for a non-redirect; otherwise why the script must stop. App Proxy
 * answers an unaccepted or expired pre-authentication cookie with a redirect
 * to Microsoft's sign-in page, which a script can't follow.
 */
function redirectProblem(status, location) {
  if (status < 300 || status >= 400) return null
  let host = ""
  try {
    host = new URL(location ?? "", base).hostname
  } catch {
    // keep host blank
  }
  if (host === "login.microsoftonline.com" || host.endsWith(".microsoftonline.com") || host.endsWith(".microsoft.com")) {
    return (
      `Redirected to ${host} (Microsoft sign-in): App Proxy didn't accept the AzureAppProxy… cookies, ` +
      "or they've expired. Sign in again in Chrome, copy the cookies again " +
      "(docs/video-edit-requests.md §11, stage 6b step 5) and re-run."
    )
  }
  return `Redirected (${status}) to ${location || "an empty Location"}, where an API response was expected. Check the base URL and the cookies.`
}

function stopOnRedirect(res) {
  const problem = redirectProblem(res.status, res.headers.get("location"))
  if (problem) {
    console.error(`\n${problem}`)
    process.exit(1)
  }
}

const size = statSync(filePath).size
const chunkSize = Math.floor(options.chunkMb * MiB)
const stateFile = `.tus-smoke-${path.basename(filePath)}.url`

// ─── Preflight: signed in, uploads on ────────────────────────────────────────

const config = await fetch(`${base}/api/visuals/uploads/config`, { headers: { Cookie: cookie }, redirect: "manual" })
stopOnRedirect(config)
if (config.status === 401) {
  console.error("401 from the app: App Proxy let the request through, but the next-auth session cookie is missing or expired.")
  process.exit(1)
}
if (!(config.headers.get("content-type") ?? "").includes("application/json")) {
  console.error(`The config endpoint answered ${config.status} with ${config.headers.get("content-type") || "no content type"}, not JSON: probably a sign-in or error page. Check the base URL and the cookies.`)
  process.exit(1)
}
const configBody = await config.json().catch(() => null)
if (!config.ok || !configBody) {
  console.error(`Config endpoint returned ${config.status}.`)
  process.exit(1)
}
console.log(
  `Uploads ${configBody.enabled ? "on" : "OFF"}; server chunk size ${configBody.chunkBytes / MiB} MiB, ` +
    `max file ${(configBody.maxFileBytes / 1024 ** 3).toFixed(1)} GiB. Using ${options.chunkMb} MiB chunks.`,
)
if (!configBody.enabled) {
  console.error("Uploads are off on the server: is VISUAL_UPLOAD_DIR set, the folder there and writable, and the app restarted?")
  process.exit(1)
}

// ─── Upload ──────────────────────────────────────────────────────────────────

let uploadUrl
if (options.resume) {
  if (!existsSync(stateFile)) usage(`nothing to resume: ${stateFile} not found (run with --interrupt-after first)`)
  uploadUrl = readFileSync(stateFile, "utf8").trim()
  console.log(`Resuming ${uploadUrl}`)
}

const timings = [] // { method, status, ms, bytes }
const started = Date.now()
let interrupted = false
let redirected = false

const result = await new Promise((resolve) => {
  const requestStart = new Map()
  const upload = new tus.Upload(createReadStream(filePath), {
    endpoint,
    uploadUrl,
    uploadSize: size,
    chunkSize,
    retryDelays: [0, 1000, 3000, 5000, 10000],
    headers: { Cookie: cookie },
    metadata: { visualId, filename: path.basename(filePath), filetype: "application/octet-stream" },
    // Don't let a stored fingerprint pick a different upload than the one we name.
    storeFingerprintForResuming: false,
    onBeforeRequest(req) {
      requestStart.set(req, Date.now())
    },
    onAfterResponse(req, res) {
      const ms = Date.now() - (requestStart.get(req) ?? Date.now())
      const method = req.getMethod()
      const status = res.getStatus()
      // A cookie can expire mid-upload: stop rather than retry into a sign-in page.
      const problem = redirectProblem(status, res.getHeader("Location"))
      if (problem && !redirected) {
        redirected = true
        console.log(`${method.padEnd(5)} ${status} ${String(ms).padStart(6)} ms  -> ${res.getHeader("Location") ?? ""}`)
        upload.abort(false).then(() => resolve({ error: new Error(problem) }))
        return
      }
      const offset = res.getHeader("Upload-Offset")
      timings.push({ method, status, ms })
      const at = offset ? ` offset ${(Number(offset) / MiB).toFixed(1)} MiB` : ""
      const flag = method === "PATCH" && ms > 60_000 ? "  <-- over 60 s" : ""
      console.log(`${method.padEnd(5)} ${status} ${String(ms).padStart(6)} ms${at}${flag}`)
      if (status >= 400) console.log(`      ${String(res.getBody() ?? "").trim()}`)
    },
    onUploadUrlAvailable() {
      writeFileSync(stateFile, `${upload.url}\n`)
      if (!options.resume) console.log(`Upload URL saved to ${stateFile}`)
    },
    onProgress(sent) {
      if (options.interruptAfter !== null && !interrupted && sent >= options.interruptAfter * MiB) {
        interrupted = true
        console.log(`\nInterrupting at ${(sent / MiB).toFixed(1)} MiB sent (mid-chunk unless it lands on a boundary).`)
        // abort(false) cuts the request in flight and keeps the upload on the server.
        upload.abort(false).then(() => resolve({ interrupted: true }))
      }
    },
    onError(error) {
      resolve({ error })
    },
    onSuccess() {
      resolve({ url: upload.url })
    },
  })
  upload.start()
})

function summary() {
  const patches = timings.filter((t) => t.method === "PATCH")
  if (patches.length === 0) return
  const slowest = patches.reduce((a, b) => (b.ms > a.ms ? b : a))
  const failed = timings.filter((t) => t.status >= 400).length
  console.log(
    `\n${patches.length} PATCH requests, slowest ${slowest.ms} ms (status ${slowest.status}), ` +
      `${failed} responses ≥ 400, ${((Date.now() - started) / 1000).toFixed(1)} s total.`,
  )
}

if (result.interrupted) {
  summary()
  console.log(`Interrupted on purpose. Run again with --resume to continue from the server's offset.`)
  process.exit(2)
}
if (result.error) {
  summary()
  console.error(`\nUpload failed: ${result.error.message}`)
  process.exit(1)
}
summary()
console.log(`Upload finished: ${size} bytes.`)

// ─── Download back and compare ───────────────────────────────────────────────

// The upload URL's last segment is base64url("<visualId>/<fileId>").
const encoded = new URL(result.url).pathname.split("/").filter(Boolean).pop()
const [urlVisualId, fileId] = Buffer.from(encoded, "base64url").toString("utf8").split("/")
if (urlVisualId !== visualId || !fileId) {
  console.error(`Couldn't read the file id from the upload URL ${result.url}`)
  process.exit(1)
}

async function sha256File(p) {
  const hash = createHash("sha256")
  await pipeline(createReadStream(p), hash)
  return hash.digest("hex")
}

console.log("Hashing the local file…")
const localHash = await sha256File(filePath)
console.log(`Downloading /api/visuals/${visualId}/files/${fileId}…`)
const dlStarted = Date.now()
const res = await fetch(`${base}/api/visuals/${visualId}/files/${fileId}`, { headers: { Cookie: cookie }, redirect: "manual" })
stopOnRedirect(res)
if (!res.ok || !res.body) {
  console.error(`Download returned ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`)
  process.exit(1)
}
const remote = createHash("sha256")
let received = 0
for await (const chunk of Readable.fromWeb(res.body)) {
  received += chunk.length
  remote.update(chunk)
}
const remoteHash = remote.digest("hex")
console.log(`Downloaded ${received} bytes in ${((Date.now() - dlStarted) / 1000).toFixed(1)} s.`)
console.log(`local  sha256 ${localHash}`)
console.log(`server sha256 ${remoteHash}`)
if (localHash !== remoteHash || received !== size) {
  console.error("MISMATCH: the downloaded file differs from the original.")
  process.exit(1)
}
if (existsSync(stateFile)) unlinkSync(stateFile)
console.log("OK: hashes match.")
