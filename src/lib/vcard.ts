import { normalizeHandle, type SocialPlatform } from "@/lib/roster"
import {
  SOURCE_EMAILS_MAX, SOURCE_GROUPS_MAX, SOURCE_PHONES_MAX, cleanGroupName, normalizeSourcePhone,
  type EmailLabel, type PhoneLabel,
} from "@/lib/sources"

// A small vCard (3.0 and 4.0) reader for the Sources import (issue #134).
// It handles what contact apps and an AI-formatted file produce: folded
// lines, escapes, quoted and repeated parameters, Apple "item1." groups and
// 4.0 tel: URIs. The accepted format is documented in docs/sources.md.
// Pure, so the preview and the commit parse the same text the same way;
// covered by vcard.test.ts.

export interface VCardProperty {
  /** Apple-style group prefix ("item1" in "item1.TEL"), lowercased, or null. */
  group: string | null
  /** Uppercased property name: "TEL", "X-SOCIALPROFILE". */
  name: string
  /** Lowercased parameter names → values (lowercased for TYPE). */
  params: Record<string, string[]>
  /** Still escaped: unescape per property, since ORG and N split on ";" first. */
  raw: string
}

/** Join folded lines: a line starting with a space or tab continues the one before. */
export function unfoldLines(text: string): string[] {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/)
  const out: string[] = []
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length) out[out.length - 1] += line.slice(1)
    else out.push(line)
  }
  return out
}

/** "\n" → newline, "\," "\;" "\\" → the character. */
export function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c))
}

/** Split on an unescaped separator, unescaping each part. */
export function splitEscaped(value: string, separator: ";" | ","): string[] {
  const parts: string[] = []
  let current = ""
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === "\\" && i + 1 < value.length) {
      current += c + value[i + 1]
      i++
    } else if (c === separator) {
      parts.push(current)
      current = ""
    } else {
      current += c
    }
  }
  parts.push(current)
  return parts.map(unescapeText)
}

/** Parse one content line, or null if it has no "name:value" shape. */
export function parseLine(line: string): VCardProperty | null {
  let inQuotes = false
  let colon = -1
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inQuotes = !inQuotes
    else if (line[i] === ":" && !inQuotes) {
      colon = i
      break
    }
  }
  if (colon <= 0) return null
  const head = line.slice(0, colon)
  const raw = line.slice(colon + 1)

  const segments: string[] = []
  let seg = ""
  inQuotes = false
  for (const c of head) {
    if (c === '"') inQuotes = !inQuotes
    if (c === ";" && !inQuotes) {
      segments.push(seg)
      seg = ""
    } else seg += c
  }
  segments.push(seg)

  const fullName = segments[0].trim()
  const dot = fullName.lastIndexOf(".")
  const group = dot > 0 ? fullName.slice(0, dot).toLowerCase() : null
  const name = (dot > 0 ? fullName.slice(dot + 1) : fullName).toUpperCase()

  const params: Record<string, string[]> = {}
  for (const p of segments.slice(1)) {
    const eq = p.indexOf("=")
    // vCard 2.1's bare "TEL;CELL:" means TYPE=CELL.
    const key = (eq === -1 ? "type" : p.slice(0, eq)).trim().toLowerCase()
    const rawValue = eq === -1 ? p : p.slice(eq + 1)
    const values = rawValue
      .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
      .map((v) => v.trim().replace(/^"|"$/g, ""))
      .flatMap((v) => (key === "type" ? v.split(",") : [v]))
      .map((v) => (key === "type" ? v.trim().toLowerCase() : v))
      .filter(Boolean)
    params[key] = [...(params[key] ?? []), ...values]
  }
  return { group, name, params, raw }
}

/** Every BEGIN:VCARD … END:VCARD block's properties. Text outside a block is ignored. */
export function parseVCards(text: string): VCardProperty[][] {
  const cards: VCardProperty[][] = []
  let current: VCardProperty[] | null = null
  for (const line of unfoldLines(text)) {
    if (!line.trim()) continue
    const prop = parseLine(line)
    if (!prop) continue
    if (prop.name === "BEGIN" && prop.raw.trim().toUpperCase() === "VCARD") {
      current = []
    } else if (prop.name === "END" && prop.raw.trim().toUpperCase() === "VCARD") {
      if (current) cards.push(current)
      current = null
    } else if (current) {
      current.push(prop)
    }
  }
  return cards
}

// ─── Mapping to a source ─────────────────────────────────────────────────────

export interface ImportedSource {
  /** Position in the file, 0-based: what the commit's `include` refers to. */
  index: number
  name: string
  title: string | null
  pronouns: string | null
  notes: string | null
  xHandle: string | null
  blueskyHandle: string | null
  linkedinSlug: string | null
  instagramHandle: string | null
  phones: { label: PhoneLabel; number: string; extension: string | null }[]
  emails: { label: EmailLabel; email: string }[]
  /** Each a list of group names from the top down. */
  groupPaths: string[][]
  /** Values that were dropped; the row can still be imported. */
  warnings: string[]
  /** Why the row can't be imported at all, or null. */
  error: string | null
}

const NOTES_MAX = 10_000
const NAME_MAX = 150
const GROUP_NAME_MAX = 100

/** TYPE tokens, plus an Apple "item1.X-ABLabel" label in the same group. */
function typeTokens(prop: VCardProperty, labels: Map<string, string>): string[] {
  const tokens = [...(prop.params.type ?? [])]
  if (prop.group && labels.has(prop.group)) tokens.push(labels.get(prop.group)!)
  return tokens.map((t) => t.toLowerCase().replace(/^_\$!<|>!\$_$/g, "").trim())
}

export function phoneLabelFor(tokens: string[]): PhoneLabel {
  const has = (...words: string[]) => tokens.some((t) => words.some((w) => t === w || t === `x-${w}`))
  if (has("fax")) return "FAX"
  if (has("cell", "mobile", "iphone")) return "CELL"
  if (has("media", "pio", "press")) return "MEDIA"
  if (has("main")) return "MAIN"
  if (has("work", "voice", "office")) return "OFFICE"
  return "OTHER"
}

export function emailLabelFor(tokens: string[]): EmailLabel {
  const has = (...words: string[]) => tokens.some((t) => words.some((w) => t === w || t === `x-${w}`))
  if (has("press", "media")) return "PRESS"
  if (has("work")) return "WORK"
  if (has("home", "personal")) return "PERSONAL"
  return "OTHER"
}

const PLATFORM_WORDS: [SocialPlatform, string[]][] = [
  ["x", ["x", "twitter"]],
  ["bluesky", ["bluesky", "bsky"]],
  ["linkedin", ["linkedin"]],
  ["instagram", ["instagram"]],
]

const PLATFORM_HOSTS: [SocialPlatform, RegExp][] = [
  ["x", /(^|\.)(x|twitter)\.com$/],
  ["bluesky", /(^|\.)bsky\.app$/],
  ["linkedin", /(^|\.)linkedin\.com$/],
  ["instagram", /(^|\.)instagram\.com$/],
]

function socialPlatform(tokens: string[], value: string): SocialPlatform | null {
  for (const [platform, words] of PLATFORM_WORDS) if (tokens.some((t) => words.includes(t))) return platform
  try {
    const host = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase()
    for (const [platform, pattern] of PLATFORM_HOSTS) if (pattern.test(host)) return platform
  } catch {
    // not a URL
  }
  return null
}

const SOCIAL_FIELD: Record<SocialPlatform, "xHandle" | "blueskyHandle" | "linkedinSlug" | "instagramHandle"> = {
  x: "xHandle",
  bluesky: "blueskyHandle",
  linkedin: "linkedinSlug",
  instagram: "instagramHandle",
}

/** One group-path level: cleaned, capped; ">" can't appear (it splits CATEGORIES). */
function groupPart(name: string): string {
  return cleanGroupName(name.replace(/>/g, " ")).slice(0, GROUP_NAME_MAX)
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Map one card's properties to a source. Never throws: problems become warnings or the row's error. */
export function mapVCard(props: VCardProperty[], index: number): ImportedSource {
  const out: ImportedSource = {
    index,
    name: "",
    title: null,
    pronouns: null,
    notes: null,
    xHandle: null,
    blueskyHandle: null,
    linkedinSlug: null,
    instagramHandle: null,
    phones: [],
    emails: [],
    groupPaths: [],
    warnings: [],
    error: null,
  }
  const labels = new Map<string, string>()
  for (const p of props) {
    if (p.name === "X-ABLABEL" && p.group) labels.set(p.group, unescapeText(p.raw))
  }

  const notes: string[] = []
  const links: string[] = []
  let role: string | null = null
  let nameFromN: string | null = null

  for (const prop of props) {
    const encoding = prop.params.encoding?.[0]?.toLowerCase()
    if (encoding === "quoted-printable" && prop.name !== "PHOTO") {
      out.warnings.push(`Skipped a quoted-printable ${prop.name}: save the file as vCard 3.0 or 4.0`)
      continue
    }
    const text = () => unescapeText(prop.raw).trim()
    const tokens = typeTokens(prop, labels)

    switch (prop.name) {
      case "FN":
        if (text()) out.name = text()
        break
      case "N": {
        const [family = "", given = "", additional = ""] = splitEscaped(prop.raw, ";").map((s) => s.trim())
        const joined = [given, additional, family].filter(Boolean).join(" ")
        if (joined) nameFromN = joined
        break
      }
      case "TITLE":
        if (text()) out.title = text().slice(0, 200)
        break
      case "ROLE":
        if (text()) role = text().slice(0, 200)
        break
      case "PRONOUNS":
      case "X-PRONOUNS":
        if (text()) out.pronouns = text().slice(0, 40)
        break
      case "NOTE":
        if (text()) notes.push(text())
        break
      case "URL":
        if (text()) links.push(text())
        break
      case "TEL": {
        const raw = text()
        const phone = normalizeSourcePhone(raw)
        if (!phone) {
          if (raw) out.warnings.push(`Skipped phone “${raw}”: not a valid number`)
          break
        }
        if (out.phones.length >= SOURCE_PHONES_MAX) {
          out.warnings.push(`Skipped phone “${raw}”: at most ${SOURCE_PHONES_MAX} phones`)
          break
        }
        if (!out.phones.some((p) => p.number === phone.number && p.extension === phone.extension)) {
          out.phones.push({ label: phoneLabelFor(tokens), ...phone })
        }
        break
      }
      case "EMAIL": {
        const email = text().replace(/^mailto:/i, "").toLowerCase()
        if (!EMAIL_PATTERN.test(email) || email.length > 200) {
          if (email) out.warnings.push(`Skipped email “${email}”: not a valid address`)
          break
        }
        if (out.emails.length >= SOURCE_EMAILS_MAX) {
          out.warnings.push(`Skipped email “${email}”: at most ${SOURCE_EMAILS_MAX} emails`)
          break
        }
        if (!out.emails.some((e) => e.email === email)) out.emails.push({ label: emailLabelFor(tokens), email })
        break
      }
      case "SOCIALPROFILE":
      case "X-SOCIALPROFILE": {
        const value = prop.params["x-user"]?.[0] ?? text()
        const platform = socialPlatform(tokens, text())
        if (!platform) {
          if (text()) links.push(text())
          break
        }
        const handle = normalizeHandle(platform, value)
        if (!handle) out.warnings.push(`Skipped ${platform === "x" ? "X" : platform} profile “${value}”: not a valid handle`)
        else out[SOCIAL_FIELD[platform]] = handle
        break
      }
      case "ORG": {
        const path = splitEscaped(prop.raw, ";").map(groupPart).filter(Boolean)
        if (path.length) out.groupPaths.push(path)
        break
      }
      case "CATEGORIES":
        for (const item of splitEscaped(prop.raw, ",")) {
          const path = item.split(">").map(groupPart).filter(Boolean)
          if (path.length) out.groupPaths.push(path)
        }
        break
    }
  }

  if (!out.name && nameFromN) out.name = nameFromN
  if (!out.title && role) out.title = role
  if (out.name.length > NAME_MAX) {
    out.warnings.push(`Name shortened to ${NAME_MAX} characters`)
    out.name = out.name.slice(0, NAME_MAX).trim()
  }
  if (!out.name) out.error = "No name (FN or N)"

  // Same path twice (ORG and CATEGORIES both naming it) is one membership.
  const seen = new Set<string>()
  out.groupPaths = out.groupPaths.filter((p) => {
    const key = p.map((x) => x.toLowerCase()).join(">")
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (out.groupPaths.length > SOURCE_GROUPS_MAX) {
    out.warnings.push(`Only the first ${SOURCE_GROUPS_MAX} groups kept`)
    out.groupPaths = out.groupPaths.slice(0, SOURCE_GROUPS_MAX)
  }

  if (links.length) notes.push(`Links: ${links.join(" ")}`)
  if (notes.length) {
    let joined = notes.join("\n\n")
    if (joined.length > NOTES_MAX) {
      out.warnings.push(`Notes shortened to ${NOTES_MAX.toLocaleString("en-US")} characters`)
      joined = joined.slice(0, NOTES_MAX)
    }
    out.notes = joined
  }
  return out
}

/** Parse a .vcf file into sources, in file order. */
export function parseSourceVCards(text: string): ImportedSource[] {
  return parseVCards(text).map((props, i) => mapVCard(props, i))
}
