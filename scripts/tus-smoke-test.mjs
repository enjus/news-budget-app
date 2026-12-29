#!/usr/bin/env node
/**
 * Stage 6b App Proxy smoke test for footage uploads
 * (docs/video-edit-requests.md §10, stage 6b; steps in docs/aws-vps-deployment.md §13).
 *
 * Uploads one file to a Video edit request through the real app URL (App
 * Proxy + Apache + BASE_PATH) with tus, printing each chunk's duration and
 * HTTP status, can cut the upload off partway and resume it, and finishes by
 * downloading the file back through the app and comparing SHA-256 hashes.
 *
 * Usage (from a checkout with node_modules installed, outside the office network):
 *
 *   SMOKE_SESSION_COOKIE=<value> node scripts/tus-smoke-test.mjs <base-url> <request-id> <file> [options]
 *
 *   <base-url>   the app's URL including BASE_PATH, e.g. https://newsbudget.example.com/news-budget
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
 * SMOKE_SESSION_COOKIE is the session cookie's value, copied from a signed-in
 * browser (DevTools → Application → Cookies): `__Secure-next-auth.session-token`
 * on https, `next-auth.session-token` on http. Give either the bare value or
 * the whole `name=value` pair. Never a password. The cookie is a live login:
 * don't paste it into chat or commit it, and sign out afterwards to end it.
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
    "Usage: SMOKE_SESSION_COOKIE=<value> node scripts/tus-smoke-test.mjs <base-url> <request-id> <file>\n" +
      "         [--chunk-mb 16] [--interrupt-after <MiB>] [--resume]",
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
if (positional.length !== 3) usage()
const [baseArg, visualId, filePath] = positional
if (!(options.chunkMb > 0)) usage("--chunk-mb must be a positive number")
if (options.interruptAfter !== null && !(options.interruptAfter > 0)) usage("--interrupt-after must be a positive number")
if (options.interruptAfter !== null && options.resume) usage("use --interrupt-after or --resume, not both")
if (!existsSync(filePath)) usage(`no such file: ${filePath}`)

const base = baseArg.replace(/\/+$/, "")
const baseUrl = new URL(base)
const endpoint = `${base}/api/visuals/uploads`
const rawCookie = (process.env.SMOKE_SESSION_COOKIE ?? "").trim()
if (!rawCookie) usage("set SMOKE_SESSION_COOKIE to the browser's session cookie value")
const cookieName = baseUrl.protocol === "https:" ? "__Secure-next-auth.session-token" : "next-auth.session-token"
const cookie = rawCookie.includes("=") && /^[\w.-]+=/.test(rawCookie) ? rawCookie : `${cookieName}=${rawCookie}`

const size = statSync(filePath).size
const chunkSize = Math.floor(options.chunkMb * MiB)
const stateFile = `.tus-smoke-${path.basename(filePath)}.url`

// ─── Preflight: signed in, uploads on ────────────────────────────────────────

const config = await fetch(`${base}/api/visuals/uploads/config`, { headers: { Cookie: cookie } })
if (config.status === 401) {
  console.error("401 from the config endpoint: the session cookie is missing, expired or for another site.")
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
const res = await fetch(`${base}/api/visuals/${visualId}/files/${fileId}`, { headers: { Cookie: cookie } })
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
