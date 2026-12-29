"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { CalendarPlus, Download, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { apiPath } from "@/lib/api-path"
import { useFootageUploads, type UploadItem } from "@/lib/hooks/useFootageUploads"
import { footageFileActions, type VisualActor, type VisualButton } from "@/lib/visual-requests"
import {
  FOOTAGE_EXTENSION_DAYS,
  FOOTAGE_RETENTION_DAYS,
  checkPickedFiles,
  footageDateLabel,
  footageRetentionNotice,
  formatBytes,
  sanitizeFilename,
  stalledOwnUploads,
  type PublicUploadConfig,
} from "@/lib/visual-uploads"
import type { VisualFileItem, VisualRequestDetail } from "@/types/index"
import { FootageDropZone, ProgressBar, UploadProgressRow, uploadLimitsText } from "./FootageUploadParts"

interface FootageSectionProps {
  request: VisualRequestDetail
  actor: VisualActor | null
  /** From availableVisualActions(): "upload", "downloadAll" and "extendFootage" are read here. */
  buttons: ReadonlySet<VisualButton>
  /** Undefined while loading or when the config can't be read: treated as off. */
  config: PublicUploadConfig | undefined
  onUpdate: () => void
}

/** A picked file that matches one of the viewer's unfinished uploads, by its stored (sanitized) name and size. */
function resumes(file: File, stalled: readonly VisualFileItem[]): boolean {
  const name = sanitizeFilename(file.name)
  return stalled.some((f) => f.filename === name && f.size === file.size)
}

/**
 * The Footage block on a Video edit request's page (docs/video-edit-requests.md
 * §5–§7): upload (pick or drop, three at a time, with progress), the list of
 * files with Download and Delete where allowed, and Download all. Anyone who
 * can read the request sees the list; only the requester, editor, assignee and
 * the desk get download links. Then retention (§8): the 60-day rule while
 * open, the delete date once closed with Keep 30 more days for the assignee
 * and the desk, and the date it was deleted. The warning email links here with
 * ?keep=1, which scrolls to this section and points at the Keep button; only
 * the button extends, never the link.
 */
export function FootageSection({ request, actor, buttons, config, onUpdate }: FootageSectionProps) {
  const uploadsOn = config?.enabled === true
  const canUpload = uploadsOn && buttons.has("upload")
  const canDownload = buttons.has("downloadAll")
  const { items, add, cancel, dismiss } = useFootageUploads({
    chunkBytes: config?.chunkBytes ?? 16 * 1024 * 1024,
    onServerChange: onUpdate,
  })
  const [refused, setRefused] = useState<{ name: string; error: string }[]>([])
  const [confirmDelete, setConfirmDelete] = useState<VisualFileItem | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [extending, setExtending] = useState(false)
  // Arrived from the warning email's link (?keep=1): scroll here and point at Keep 30 more days.
  const [keepHighlight, setKeepHighlight] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("keep") !== "1") return
    setKeepHighlight(true)
    requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))
  }, [])
  // For telling a stalled upload from one still moving in another tab.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const files = request.files
  const live = files.filter((f) => !f.deletedAt)
  const complete = live.filter((f) => f.status === "COMPLETE")
  const serverIds = useMemo(() => new Set(files.map((f) => f.id)), [files])
  // Uploads from this tab, by the server row they belong to once known.
  const itemByFileId = new Map<string, UploadItem>()
  for (const item of items) if (item.fileId && item.visualId === request.id) itemByFileId.set(item.fileId, item)
  // This tab's uploads not (yet) in the server list: queued, starting, failed before creating, or just canceled.
  const looseItems = items.filter((i) => i.visualId === request.id && !(i.fileId && serverIds.has(i.fileId)))
  const runningIds = new Set(
    items.filter((i) => i.fileId && (i.status === "uploading" || i.status === "queued")).map((i) => i.fileId!),
  )
  const stalled = stalledOwnUploads(live, actor?.personId ?? null, runningIds, new Date(now))
  const stalledIds = new Set(stalled.map((f) => f.id))

  if (request.type !== "VIDEO") return null
  // Nothing to show: no files ever, and no way to add any.
  if (files.length === 0 && items.length === 0 && !canUpload) return null

  function handleFiles(picked: File[]) {
    if (!config) return
    // Re-adding an unfinished upload resumes it: it's already counted on the server.
    const fresh = picked.filter((f) => !resumes(f, stalled))
    const pendingHere = looseItems.filter((i) => i.status === "queued" || i.status === "uploading")
    const checks = checkPickedFiles(
      fresh.map((f) => ({ name: f.name, size: f.size })),
      {
        count: live.length + pendingHere.length,
        bytes: live.reduce((s, f) => s + f.size, 0) + pendingHere.reduce((s, i) => s + i.total, 0),
      },
      config,
    )
    const ok = picked.filter((f) => !fresh.includes(f))
    const bad: { name: string; error: string }[] = []
    fresh.forEach((f, i) => {
      const c = checks[i]
      if (c.ok) ok.push(f)
      else bad.push({ name: f.name, error: c.error })
    })
    setRefused(bad)
    if (ok.length > 0) {
      const skipped = add(request.id, ok)
      if (skipped > 0) toast.info(skipped === 1 ? "That file is already uploading" : `${skipped} of those files are already uploading`)
    }
  }

  async function handleExtend() {
    setExtending(true)
    try {
      const res = await fetch(apiPath(`/api/visuals/${request.id}/footage/extend`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error ?? `Couldn't keep the footage longer (${res.status})`)
      toast.success(`Footage kept until ${footageDateLabel(json.footageDeleteAfter)}`)
      setKeepHighlight(false)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Couldn't keep the footage longer")
    } finally {
      setExtending(false)
      onUpdate()
    }
  }

  async function handleDelete(file: VisualFileItem) {
    setDeleting(true)
    try {
      const res = await fetch(apiPath(`/api/visuals/${request.id}/files/${file.id}`), { method: "DELETE" })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json?.error ?? `Couldn't delete the file (${res.status})`)
      }
      toast.success(`Deleted ${file.filename}`)
      setConfirmDelete(null)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Couldn't delete the file")
    } finally {
      setDeleting(false)
      onUpdate()
    }
  }

  const totalBytes = complete.reduce((s, f) => s + f.size, 0)
  const retention = footageRetentionNotice({ ...request, hasFiles: live.length > 0 })
  const canKeep = buttons.has("extendFootage")

  return (
    <section ref={sectionRef} aria-label="Footage" id="footage" className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">
          Footage
          {complete.length > 0 && (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {complete.length} {complete.length === 1 ? "file" : "files"}, {formatBytes(totalBytes)}
            </span>
          )}
        </h2>
        {canDownload && complete.length > 1 && (
          <Button asChild size="sm" variant="outline">
            <a href={apiPath(`/api/visuals/${request.id}/files/zip`)} download>
              <Download className="size-4" /> Download all
            </a>
          </Button>
        )}
      </div>

      {retention.kind === "policy" && (
        <p className="text-xs text-muted-foreground">
          Footage is kept for {FOOTAGE_RETENTION_DAYS} days after this request is delivered, declined or canceled.
        </p>
      )}
      {retention.kind === "deleted" && <p className="text-sm text-muted-foreground">Footage was deleted on {retention.date}.</p>}
      {retention.kind === "scheduled" && (
        <div
          className={
            keepHighlight && canKeep
              ? "flex flex-wrap items-center gap-2 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2"
              : "flex flex-wrap items-center gap-2"
          }
        >
          <p className="text-sm">Footage will be deleted on {retention.date}.</p>
          {canKeep && (
            <Button type="button" size="sm" variant={keepHighlight ? "default" : "outline"} disabled={extending} onClick={handleExtend}>
              <CalendarPlus className="size-4" /> Keep {FOOTAGE_EXTENSION_DAYS} more days
            </Button>
          )}
        </div>
      )}

      {stalled.length > 0 && canUpload && (
        <div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <p className="font-medium">Some footage didn&apos;t finish uploading. Add the same files here to resume.</p>
          <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
            {stalled.map((f) => (
              <li key={f.id}>
                {f.filename}: {formatBytes(f.receivedBytes)} of {formatBytes(f.size)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {canUpload && config && (
        <FootageDropZone onFiles={handleFiles}>
          <p className="text-xs text-muted-foreground">
            {uploadLimitsText(config)} Keep your originals until the request is delivered.
          </p>
        </FootageDropZone>
      )}
      {!uploadsOn && buttons.has("upload") && config && (
        <p className="text-xs text-muted-foreground">Footage uploads aren&apos;t available right now.</p>
      )}

      {refused.length > 0 && (
        <ul role="alert" className="space-y-0.5 text-xs text-destructive">
          {refused.map((r, i) => (
            <li key={`${r.name}-${i}`}>
              {r.name}: {r.error}
            </li>
          ))}
        </ul>
      )}

      {looseItems.length > 0 && (
        <ul className="divide-y rounded-lg border px-4" aria-label="Uploading from this page">
          {looseItems.map((item) => (
            <UploadProgressRow key={item.key} item={item} onCancel={() => cancel(item.key)} onDismiss={() => dismiss(item.key)} />
          ))}
        </ul>
      )}

      {files.length > 0 && (
        <ul className="divide-y rounded-lg border px-4" aria-label="Uploaded footage">
          {files.map((file) => {
            const item = itemByFileId.get(file.id)
            // Running here, or just finished here and the list hasn't caught up yet.
            if (
              item &&
              (item.status === "uploading" || item.status === "queued" || (item.status === "done" && file.status === "UPLOADING"))
            ) {
              return <UploadProgressRow key={file.id} item={item} onCancel={() => cancel(item.key)} />
            }
            const can = actor
              ? footageFileActions(actor, request, file)
              : { download: false, delete: false }
            const own = actor?.personId != null && file.uploadedById === actor.personId
            return (
              <li key={file.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className={file.deletedAt ? "truncate text-muted-foreground line-through" : "truncate"} title={file.filename}>
                    {file.filename}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {file.status === "COMPLETE" || file.deletedAt ? formatBytes(file.size) : `${formatBytes(file.receivedBytes)} of ${formatBytes(file.size)}`}
                    {file.uploadedBy && <> · {file.uploadedBy.name}</>}
                    {file.deletedAt
                      ? " · Deleted"
                      : file.status === "UPLOADING"
                        ? own && stalledIds.has(file.id)
                          ? " · Not finished. Add the same file to resume."
                          : " · Uploading"
                        : null}
                  </p>
                  {item?.status === "failed" && item.error && file.status === "UPLOADING" && (
                    <p role="alert" className="text-xs text-destructive">
                      {item.error}
                    </p>
                  )}
                  {file.status === "UPLOADING" && !file.deletedAt && (
                    <div className="mt-1 max-w-xs">
                      <ProgressBar value={file.receivedBytes} max={file.size} label={`${file.filename} received so far`} />
                    </div>
                  )}
                </div>
                {can.download && (
                  <Button asChild size="xs" variant="outline">
                    <a href={apiPath(`/api/visuals/${request.id}/files/${file.id}`)} download>
                      <Download /> Download
                    </a>
                  </Button>
                )}
                {can.delete && (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => setConfirmDelete(file)}
                    aria-label={`Delete ${file.filename}`}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {complete.length > 0 && !canDownload && (
        <p className="text-xs text-muted-foreground">
          Footage can be downloaded by the requester, editor, assignee and the desk.
        </p>
      )}

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && setConfirmDelete(null)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirmDelete?.filename}?</AlertDialogTitle>
            <AlertDialogDescription>It&apos;s removed from the server for good. The request stays.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep it</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={() => confirmDelete && handleDelete(confirmDelete)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
