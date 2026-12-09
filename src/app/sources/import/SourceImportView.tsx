"use client"

import { useState } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { ChevronLeft, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { VCardFormatHelp } from "@/components/sources/VCardFormatHelp"
import { apiPath } from "@/lib/api-path"
import {
  EMAIL_LABEL_NAMES, PHONE_LABEL_NAMES, duplicateReasonText, phoneDisplay, type DuplicateMatch,
} from "@/lib/sources"
import type { ImportedSource } from "@/lib/vcard"
import { SOURCE_IMPORT_MAX_BYTES } from "@/lib/validations"

interface PreviewRow extends ImportedSource {
  groups: string[]
  newGroups: string[]
  duplicates: DuplicateMatch[]
  fileDuplicates: number[]
}

interface Preview {
  rows: PreviewRow[]
  newGroups: string[]
}

interface ImportResult {
  created: number
  failed: { index: number; name: string }[]
  groupsCreated: number
}

async function postJSON<T>(url: string, body: object): Promise<T | null> {
  try {
    const res = await fetch(apiPath(url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(typeof json.error === "string" ? json.error : "Something went wrong")
      return null
    }
    return json as T
  } catch {
    toast.error("Couldn't reach the server. Check your connection and try again.")
    return null
  }
}

/**
 * Pick a .vcf, preview every contact (what it maps to, what was dropped,
 * groups it would create, likely duplicates), untick any to skip, import.
 * Likely duplicates start unticked; there's no merging.
 */
export function SourceImportView() {
  const [fileName, setFileName] = useState("")
  const [vcf, setVcf] = useState("")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ImportResult | null>(null)

  async function onFile(file: File | undefined) {
    setPreview(null)
    setResult(null)
    if (!file) return
    const tooLarge = () => toast.error("That file is too large (1 MB at most). Split it into smaller files.")
    if (file.size > SOURCE_IMPORT_MAX_BYTES) return tooLarge()
    const text = await file.text()
    // The request, not the file, has to fit under the server's limit: JSON
    // escaping adds a little, and the import also sends the chosen rows.
    if (new Blob([JSON.stringify({ vcf: text })]).size > SOURCE_IMPORT_MAX_BYTES) return tooLarge()
    setFileName(file.name)
    setVcf(text)
    setBusy(true)
    const data = await postJSON<Preview>("/api/sources/import/preview", { vcf: text })
    setBusy(false)
    if (!data) return
    setPreview(data)
    setSelected(
      new Set(data.rows.filter((r) => !r.error && r.duplicates.length === 0 && r.fileDuplicates.length === 0).map((r) => r.index))
    )
  }

  async function runImport() {
    if (!preview || selected.size === 0) return
    setBusy(true)
    const data = await postJSON<ImportResult>("/api/sources/import", { vcf, include: [...selected] })
    setBusy(false)
    if (!data) return
    setResult(data)
    setPreview(null)
    if (data.failed.length) toast.error(`${data.failed.length} couldn't be imported`)
    else toast.success(`Imported ${data.created} sources`)
  }

  function toggle(index: number, on: boolean) {
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(index)
      else next.delete(index)
      return next
    })
  }

  const importable = preview?.rows.filter((r) => !r.error) ?? []

  return (
    <div className="space-y-5">
      <Link href="/sources" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" /> Sources
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">Import sources</h1>
      <p className="text-sm text-muted-foreground">
        Choose a vCard file (.vcf) with one or more contacts. Nothing is saved until you review the list and
        import. <code>ORG</code> and <code>CATEGORIES</code> become groups.
      </p>
      <VCardFormatHelp />

      <input
        type="file"
        accept=".vcf,text/vcard,text/x-vcard"
        disabled={busy}
        onChange={(e) => onFile(e.target.files?.[0])}
        className="block w-full text-base file:mr-3 file:rounded-md file:border file:bg-background file:px-3 file:py-1.5 file:text-sm md:text-sm"
      />
      {busy && <p className="text-sm text-muted-foreground">Working…</p>}

      {result && (
        <div className="space-y-1 rounded-md border p-3 text-sm">
          <p>
            Imported <strong>{result.created}</strong> source{result.created === 1 ? "" : "s"}
            {result.groupsCreated ? ` and created ${result.groupsCreated} group${result.groupsCreated === 1 ? "" : "s"}` : ""}.
          </p>
          {result.failed.length > 0 && (
            <p className="text-destructive">
              Not imported (try them again): {result.failed.map((f) => f.name).join(", ")}
            </p>
          )}
          <Link href="/sources?sort=updated" className="underline">
            See them in Sources
          </Link>
        </div>
      )}

      {preview && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              <strong>{fileName}</strong>: {preview.rows.length} contact{preview.rows.length === 1 ? "" : "s"},{" "}
              {selected.size} selected
              {preview.newGroups.length ? `, ${preview.newGroups.length} new group${preview.newGroups.length === 1 ? "" : "s"}` : ""}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setSelected(new Set(importable.map((r) => r.index)))}>
                Select all
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>
                Select none
              </Button>
            </div>
          </div>

          {preview.newGroups.length > 0 && (
            <details className="rounded-md border p-3 text-sm">
              <summary className="cursor-pointer">New groups this would create</summary>
              <ul className="mt-2 list-disc space-y-0.5 pl-5">
                {preview.newGroups.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </details>
          )}

          <ul className="divide-y rounded-lg border">
            {preview.rows.map((r) => (
              <li key={r.index} className={`space-y-1 px-4 py-3 text-sm ${r.error ? "bg-muted/40" : ""}`}>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1 size-4"
                    disabled={!!r.error}
                    checked={selected.has(r.index)}
                    onChange={(e) => toggle(r.index, e.target.checked)}
                  />
                  <span>
                    <span className="font-medium">{r.name || `Contact ${r.index + 1}`}</span>
                    {r.title ? <span className="text-muted-foreground">, {r.title}</span> : null}
                  </span>
                </label>
                <div className="space-y-0.5 pl-6 text-xs text-muted-foreground">
                  {r.error && <p className="font-medium text-destructive">Can&apos;t import: {r.error}</p>}
                  {r.phones.length > 0 && (
                    <p>{r.phones.map((p) => `${PHONE_LABEL_NAMES[p.label]}: ${phoneDisplay(p.number, p.extension)}`).join(" · ")}</p>
                  )}
                  {r.emails.length > 0 && (
                    <p>{r.emails.map((e) => `${EMAIL_LABEL_NAMES[e.label]}: ${e.email}`).join(" · ")}</p>
                  )}
                  {r.groups.length > 0 && <p>Groups: {r.groups.join(" · ")}</p>}
                  {r.warnings.map((w, i) => (
                    <p key={i} className="text-amber-700 dark:text-amber-400">{w}</p>
                  ))}
                  {r.duplicates.map((d) => (
                    <p key={d.id} className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                      <TriangleAlert className="size-3 shrink-0" aria-hidden />
                      <span>
                        Might be{" "}
                        <Link href={`/sources/${d.id}`} target="_blank" className="underline">
                          {d.name}
                        </Link>
                        {d.archived ? " (archived)" : ""}: {duplicateReasonText(d.reasons).toLowerCase()}
                      </span>
                    </p>
                  ))}
                  {r.fileDuplicates.length > 0 && (
                    <p className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                      <TriangleAlert className="size-3 shrink-0" aria-hidden />
                      Looks like {r.fileDuplicates.map((i) => preview.rows[i]?.name || `contact ${i + 1}`).join(", ")} earlier in
                      this file
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <Button onClick={runImport} disabled={busy || selected.size === 0}>
            {busy ? "Importing…" : `Import ${selected.size} source${selected.size === 1 ? "" : "s"}`}
          </Button>
        </div>
      )}
    </div>
  )
}
