"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { Plus, Send, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DateTimePicker } from "@/components/ui/date-time-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PersonSelect } from "@/components/people/PersonSelect"
import { apiPath } from "@/lib/api-path"
import { useUnsavedChangesWarning } from "@/lib/hooks/useUnsavedChangesWarning"
import { useUploadConfig } from "@/lib/hooks/useUploadConfig"
import { useFootageUploads } from "@/lib/hooks/useFootageUploads"
import { checkPickedFiles, formatBytes } from "@/lib/visual-uploads"
import { FootageDropZone, UploadProgressRow, uploadLimitsText } from "@/components/visuals/FootageUploadParts"
import {
  VISUAL_LINKS_MAX,
  parseVisualLinks,
  videoEditProblems,
  visualLinks,
  type VideoEditField,
  type VideoEditFields as VideoEditColumns,
} from "@/lib/visual-requests"
import { REQUEST_TYPE_LABELS, type VisualTypeValue } from "@/lib/visual-types"
import {
  VideoEditFields,
  videoEditBody,
  videoEditFormState,
  type VideoEditFormState,
} from "@/components/visuals/VideoEditFields"

export const UNLINKED_ACCOUNT_MESSAGE =
  "Your account isn't linked to a Person yet. Ask an admin to link it before filing a visual request."

const TEXTAREA_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:text-sm"

/** The fields of a request that "Edit details" can change, as GET /api/visuals/[id] returns them. */
export interface EditableRequestFields extends VideoEditColumns {
  type: string
  priority: string
  description: string | null
  eventDateTime: string | null
  location: string | null
  deadline: string | null
  notes: string | null
  /** Prefilled through visualLinks(): `links`, or the legacy `dataUrl` on an older request. */
  links: string[]
  dataUrl: string | null
  editorId: string | null
  /** Shown in the picker when the editor isn't in its list (e.g. since deactivated). */
  editor?: { name: string } | null
}

/** One row of the Links field; `key` keeps React rows stable as rows are removed. */
interface LinkRow {
  key: number
  value: string
}

interface VisualRequestFormProps {
  /**
   * The story to file the request on. Without it (and without `editing`) the
   * form files a standalone request through POST /api/visuals, for /requests/new.
   * Ignored when `editing`.
   */
  storyId?: string
  /** No longer read: the description placeholder is a fixed example. Kept so callers needn't change. */
  budgetLine?: string
  /** Prefills the deadline: the story's online pub date (newsroom-time-as-UTC ISO), when it has one. */
  defaultDeadline?: string | null
  /** Prefills the Editor picker: the story's EDITOR assignment (defaultRequestEditorId). Ignored when `editing`. */
  defaultEditorId?: string | null
  /**
   * Edit an existing request instead of filing one: PATCHes /api/visuals/[id]
   * with every field. `fileCount` is its uploaded files not deleted, which
   * count as footage (the server counts them the same way).
   */
  editing?: { id: string; initial: EditableRequestFields; fileCount?: number }
  /** Called after a successful save, with the request the server returned. */
  onSubmitted: (visual: { id: string }) => void
  onCancel: () => void
}

/** Optional date/time: the shared DateTimePicker plus a way to clear it (the picker has none). */
function OptionalDateTime({ value, onChange }: { value: string | null; onChange: (iso: string | null) => void }) {
  return (
    <div className="flex items-center gap-1">
      <DateTimePicker value={value} onChange={onChange} className="h-8" />
      {value && (
        <Button type="button" size="icon-xs" variant="ghost" onClick={() => onChange(null)} aria-label="Clear date">
          <X className="size-3" />
        </Button>
      )}
    </div>
  )
}

/**
 * "Request" form in a story's Visuals section: files a REQUESTED visual that the
 * visuals desk can pick up. The requester is the signed-in user's Person, so the
 * account has to be linked to one. eventDateTime/deadline come from DateTimePicker
 * already in newsroom-time-as-UTC (the same values StoryForm sends for pub dates)
 * and are passed through untouched.
 *
 * With no `storyId` it files a standalone request (POST /api/visuals), which
 * can be attached to a story later from its request page. That's a whole page
 * of its own, so it gets the unsaved-changes guard StoryForm uses.
 *
 * With `editing`, the same form edits an existing request's details on its
 * request page: prefilled, PATCHed, and no linked Person needed (the server's
 * "update" rule decides who may edit).
 */
export function VisualRequestForm({
  storyId,
  defaultDeadline,
  defaultEditorId,
  editing,
  onSubmitted,
  onCancel,
}: VisualRequestFormProps) {
  const { data: session, status: sessionStatus } = useSession()
  const unlinked = !editing && sessionStatus === "authenticated" && !session?.user?.personId
  const initial = editing?.initial
  const standalone = !editing && storyId === undefined

  const [type, setType] = useState<VisualTypeValue>((initial?.type as VisualTypeValue) ?? "PHOTO")
  const [description, setDescription] = useState(initial?.description ?? "")
  const [priority, setPriority] = useState<"NORMAL" | "URGENT">(initial?.priority === "URGENT" ? "URGENT" : "NORMAL")
  const [eventDateTime, setEventDateTime] = useState<string | null>(initial?.eventDateTime ?? null)
  const [location, setLocation] = useState(initial?.location ?? "")
  const [deadline, setDeadline] = useState<string | null>(initial ? initial.deadline : (defaultDeadline ?? null))
  const [notes, setNotes] = useState(initial?.notes ?? "")
  // Editing: the saved editor. New on a story: its EDITOR assignment. Standalone: blank.
  const [editorId, setEditorId] = useState<string | null>(initial ? initial.editorId : (defaultEditorId ?? null))
  // Always at least one row, so the field never vanishes.
  const [linkRows, setLinkRows] = useState<LinkRow[]>(() => {
    const start = initial ? visualLinks(initial) : []
    return (start.length > 0 ? start : [""]).map((value, key) => ({ key, value }))
  })
  const [nextLinkKey, setNextLinkKey] = useState(VISUAL_LINKS_MAX + 1)
  const [submitting, setSubmitting] = useState(false)
  // Video edit fields (shown only when Type is Video edit), and whether to show
  // their problems yet: only after a first try, so a new form isn't all red.
  const [video, setVideo] = useState<VideoEditFormState>(() => videoEditFormState(initial))
  const [attempted, setAttempted] = useState(false)
  const isVideo = type === "VIDEO"

  // Footage picked on the filing form (docs/video-edit-requests.md §6): kept
  // here until "Request visual", then uploaded to the new request before
  // leaving the form. Only while uploads are on, and never when editing (the
  // request page has its own Footage section).
  const router = useRouter()
  const { config: uploadConfig } = useUploadConfig(isVideo && !editing)
  const canQueue = isVideo && !editing && uploadConfig?.enabled === true
  const [queued, setQueued] = useState<File[]>([])
  const [refused, setRefused] = useState<{ name: string; error: string }[]>([])
  // Set once the request is filed and its footage is uploading from here.
  const [filedId, setFiledId] = useState<string | null>(null)
  const uploads = useFootageUploads({ chunkBytes: uploadConfig?.chunkBytes ?? 16 * 1024 * 1024 })
  const filesQueued = canQueue && queued.length > 0

  // Same checks the server runs (requestVisualSchema, via parseVisualLinks);
  // the inline errors just save a round trip. Errors are keyed by row position.
  const links = parseVisualLinks(linkRows.map((r) => r.value))
  const linkErrors = new Map<number, string>()
  if (!links.ok) for (const e of links.errors) if (e.index !== null) linkErrors.set(e.index, e.message)
  const listError = !links.ok ? links.errors.find((e) => e.index === null)?.message : undefined
  const hasDescription = description.trim() !== ""
  // The server's request rules (videoEditProblems), run here for inline errors.
  // Footage: a folder link, the online link, or files (uploaded, or queued here).
  const problems = videoEditProblems({
    type,
    description,
    ...videoEditBody(video),
    fileCount: editing?.fileCount ?? 0,
    filesQueued,
  })
  const problemByField = new Map<VideoEditField, string>()
  for (const p of problems) if (!problemByField.has(p.field)) problemByField.set(p.field, p.message)
  const shownProblems = attempted ? problemByField : new Map<VideoEditField, string>()
  // A missing description keeps the button disabled, as before; a Video edit's
  // many required fields are reported on the first try instead.
  const canSubmit =
    sessionStatus === "authenticated" &&
    !unlinked &&
    (isVideo || hasDescription) &&
    links.ok &&
    !submitting &&
    filedId === null

  function setLink(index: number, value: string) {
    setLinkRows((rows) => rows.map((r, i) => (i === index ? { ...r, value } : r)))
  }
  function addLink() {
    if (linkRows.length >= VISUAL_LINKS_MAX) return
    setLinkRows((rows) => [...rows, { key: nextLinkKey, value: "" }])
    setNextLinkKey((k) => k + 1)
  }
  function removeLink(index: number) {
    // Removing the only row empties it instead.
    setLinkRows((rows) => (rows.length === 1 ? [{ ...rows[0], value: "" }] : rows.filter((_, i) => i !== index)))
  }

  // Only the standalone page: the inline story form sits inside a page that
  // has its own guards, and a reload there loses little.
  const [saved, setSaved] = useState(false)
  const dirty =
    [description, location, notes, ...linkRows.map((r) => r.value)].some((v) => v.trim() !== "") ||
    (isVideo &&
      [video.videoHeadline, video.videoDescription, video.videoCredit, video.videoSourceUrl, video.footageUrl].some(
        (v) => v.trim() !== "",
      )) ||
    eventDateTime !== null ||
    deadline !== null ||
    editorId !== null ||
    queued.length > 0
  useUnsavedChangesWarning(standalone && dirty && !saved, "Leave this page? Your visual request hasn't been filed yet.")

  async function handleSubmit() {
    if (!canSubmit || !links.ok) return
    if (problems.length > 0) {
      setAttempted(true)
      toast.error(problems.length === 1 ? problems[0].message : "Some required fields are missing. See the form.")
      return
    }
    setSubmitting(true)
    try {
      let res: Response
      if (editing) {
        // Every field, with null clearing what was emptied. `links` is the whole
        // list ([] clears it); the server also clears the legacy dataUrl.
        const body = {
          type,
          priority,
          description: description.trim(),
          eventDateTime,
          location: location.trim() || null,
          deadline,
          notes: notes.trim() || null,
          links: links.value,
          editorId,
          // Every video field for a Video edit; none otherwise (changing the type
          // away from Video edit makes the server clear them).
          ...(isVideo ? videoEditBody(video) : {}),
        }
        res = await fetch(apiPath(`/api/visuals/${editing.id}`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      } else {
        const body: Record<string, unknown> = { status: "REQUESTED", type, priority }
        if (description.trim()) body.description = description.trim()
        if (isVideo) Object.assign(body, videoEditBody(video))
        if (eventDateTime) body.eventDateTime = eventDateTime
        if (location.trim()) body.location = location.trim()
        if (deadline) body.deadline = deadline
        if (notes.trim()) body.notes = notes.trim()
        if (links.value.length > 0) body.links = links.value
        if (editorId) body.editorId = editorId
        // The desk email then says footage is on its way (decision 6).
        if (filesQueued) body.filesQueued = true
        res = await fetch(apiPath(standalone ? "/api/visuals" : `/api/stories/${storyId}/visuals`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      }
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        // A 400 names its problems per field; the first is more useful than "Validation failed".
        const fieldMessage = json?.fieldErrors
          ? (Object.values(json.fieldErrors as Record<string, string[]>).flat()[0] as string | undefined)
          : undefined
        throw new Error(fieldMessage ?? json?.error ?? `Failed to ${editing ? "save request" : "file request"} (${res.status})`)
      }
      const json = await res.json().catch(() => ({}))
      setSaved(true)
      if (filesQueued && json?.id) {
        // Filed: now upload the footage to it, here, before leaving the form.
        toast.success("Visual requested. Uploading footage…")
        setFiledId(json.id)
        uploads.add(json.id, queued)
        return
      }
      toast.success(editing ? "Request updated" : "Visual requested")
      onSubmitted({ id: json?.id ?? editing?.id ?? "" })
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : editing ? "Failed to save request" : "Failed to file request")
    } finally {
      setSubmitting(false)
    }
  }

  function queueFiles(picked: File[]) {
    if (!uploadConfig) return
    const same = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified
    const fresh = picked.filter((f) => !queued.some((q) => same(q, f)))
    const checks = checkPickedFiles(
      fresh.map((f) => ({ name: f.name, size: f.size })),
      { count: queued.length, bytes: queued.reduce((sum, f) => sum + f.size, 0) },
      uploadConfig,
    )
    setRefused(fresh.flatMap((f, i) => (checks[i].ok ? [] : [{ name: f.name, error: (checks[i] as { error: string }).error }])))
    setQueued((list) => [...list, ...fresh.filter((_, i) => checks[i].ok)])
  }

  // Once every queued file has finished (or stopped), leave the form: on to
  // the request as usual if all went up, or to the request page, where its
  // "didn't finish" notice explains how to resume, if any didn't.
  const uploadItems = uploads.items.filter((i) => i.visualId === filedId)
  const uploadsOver = filedId !== null && uploadItems.length > 0 && !uploads.active
  const allUploaded = uploadsOver && uploadItems.every((i) => i.status === "done")
  // onSubmitted is usually an inline function, so the effect re-runs with each
  // render: the ref makes sure the form is left once.
  const left = useRef(false)
  useEffect(() => {
    if (!allUploaded || !filedId || left.current) return
    left.current = true
    // The standalone form opens the request page next; the story form closes
    // on the story page (stage 7 decision 1), so its toast links to the request.
    const id = filedId
    toast.success(
      "Footage uploaded",
      standalone ? undefined : { action: { label: "View request", onClick: () => router.push(`/requests/${id}`) } },
    )
    onSubmitted({ id })
  }, [allUploaded, filedId, onSubmitted, standalone, router])

  return (
    <div className="space-y-3 rounded-lg border border-dashed p-3">
      <p className="text-sm font-medium">{editing ? "Edit request" : "Request a visual"}</p>

      {unlinked && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {UNLINKED_ACCOUNT_MESSAGE}
        </p>
      )}

      <div className="flex flex-wrap items-start gap-3">
        <div className="space-y-1.5">
          <Label>Type</Label>
          <Select value={type} onValueChange={(v) => setType(v as VisualTypeValue)}>
            <SelectTrigger className="h-8 w-[130px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(REQUEST_TYPE_LABELS) as VisualTypeValue[]).map((t) => (
                <SelectItem key={t} value={t}>
                  {REQUEST_TYPE_LABELS[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label>Priority</Label>
          <Select value={priority} onValueChange={(v) => setPriority(v as "NORMAL" | "URGENT")}>
            <SelectTrigger className="h-8 w-[110px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="NORMAL">Normal</SelectItem>
              <SelectItem value="URGENT">Urgent</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="min-w-[200px] flex-1 space-y-1.5">
          <Label htmlFor="vr-description">What do you need?{isVideo && " (optional)"}</Label>
          <textarea
            id="vr-description"
            className={TEXTAREA_CLASS}
            rows={2}
            maxLength={500}
            autoComplete="off"
            required={!isVideo}
            aria-required={!isVideo}
            placeholder={
              isVideo
                ? "e.g. A 60-second vertical cut for social"
                : "e.g. Photos of the new light-rail station before Tuesday's opening"
            }
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          {isVideo ? (
            <p className="text-xs text-muted-foreground">
              Optional: anything about the edit itself, such as length or vertical for social.
            </p>
          ) : (
            !hasDescription && (
              <p className="text-xs text-muted-foreground">
                {standalone
                  ? "Required: say what the visuals desk should produce, and what it's for."
                  : "Required: say what the visuals desk should produce."}
              </p>
            )
          )}
        </div>
      </div>

      <p className="-mt-1 text-xs text-muted-foreground">Photographers shoot video too when it makes sense.</p>

      {isVideo && (
        <VideoEditFields
          value={video}
          onChange={(patch) => setVideo((v) => ({ ...v, ...patch }))}
          errors={shownProblems}
          footageUpload={
            canQueue && uploadConfig && filedId === null ? (
              <div className="space-y-1.5">
                <p className="text-sm font-medium leading-none">Upload footage</p>
                <FootageDropZone onFiles={queueFiles} disabled={submitting}>
                  <p className="text-xs text-muted-foreground">
                    Uploaded after you file the request; keep this page open until it&apos;s done.{" "}
                    {uploadLimitsText(uploadConfig)} Keep your originals until the request is delivered.
                  </p>
                </FootageDropZone>
                {refused.length > 0 && (
                  <ul role="alert" className="space-y-0.5 text-xs text-destructive">
                    {refused.map((r, i) => (
                      <li key={`${r.name}-${i}`}>
                        {r.name}: {r.error}
                      </li>
                    ))}
                  </ul>
                )}
                {queued.length > 0 && (
                  <ul className="divide-y rounded-md border px-3 text-sm" aria-label="Footage to upload">
                    {queued.map((file, i) => (
                      <li key={`${file.name}-${file.size}-${file.lastModified}`} className="flex items-center gap-2 py-1.5">
                        <span className="min-w-0 flex-1 truncate" title={file.name}>
                          {file.name}
                        </span>
                        <span className="text-xs text-muted-foreground">{formatBytes(file.size)}</span>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          onClick={() => setQueued((list) => list.filter((_, j) => j !== i))}
                          aria-label={`Remove ${file.name}`}
                          disabled={submitting}
                        >
                          <X className="size-3" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null
          }
        />
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label>Event date &amp; time</Label>
          <OptionalDateTime value={eventDateTime} onChange={setEventDateTime} />
        </div>
        <div className="min-w-[200px] flex-1 space-y-1.5">
          <Label htmlFor="vr-location">Location</Label>
          <Input
            id="vr-location"
            className="h-8"
            maxLength={200}
            autoComplete="off"
            placeholder="Where is it happening?"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Needed by</Label>
          <OptionalDateTime value={deadline} onChange={setDeadline} />
          {isVideo && <p className="text-xs text-muted-foreground">Expected publish date</p>}
        </div>
        <div className="w-[200px] space-y-1.5">
          <Label htmlFor="vr-editor">Editor (optional)</Label>
          <PersonSelect
            id="vr-editor"
            className="h-8"
            value={editorId}
            onChange={setEditorId}
            fallbackLabel={initial?.editor?.name ?? null}
            placeholder="No editor"
            noneLabel="No editor"
          />
          {isVideo && <p className="text-xs text-muted-foreground">Words editor</p>}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="vr-notes">Notes (optional)</Label>
        <textarea
          id="vr-notes"
          className={TEXTAREA_CLASS}
          rows={2}
          maxLength={2000}
          autoComplete="off"
          placeholder={
            isVideo
              ? "Timeline and priority: when should it run, and how urgent is it?"
              : "Contact on site, shots you need, anything else the desk should know"
          }
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      <fieldset className="space-y-1.5" aria-describedby="vr-links-hint">
        <legend className="text-sm font-medium leading-none">Links</legend>
        <p id="vr-links-hint" className="text-xs text-muted-foreground">
          Share links to data, files or references. Make sure the visuals desk can open them.
        </p>
        {linkRows.map((row, index) => {
          const error = linkErrors.get(index)
          const errorId = `vr-link-${row.key}-error`
          return (
            <div key={row.key} className="space-y-1">
              <div className="flex items-center gap-1">
                <Input
                  type="url"
                  inputMode="url"
                  className="h-8"
                  autoComplete="off"
                  placeholder="https://"
                  aria-label={`Link ${index + 1}`}
                  value={row.value}
                  onChange={(e) => setLink(index, e.target.value)}
                  aria-invalid={error !== undefined}
                  aria-describedby={error ? errorId : undefined}
                />
                {(linkRows.length > 1 || row.value !== "") && (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    onClick={() => removeLink(index)}
                    aria-label={`Remove link ${index + 1}`}
                  >
                    <X className="size-3" />
                  </Button>
                )}
              </div>
              {error && (
                <p id={errorId} className="text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
          )
        })}
        {listError && <p className="text-xs text-destructive">{listError}</p>}
        {linkRows.length < VISUAL_LINKS_MAX ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={addLink}>
            <Plus className="size-3" />
            Add another
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">Up to {VISUAL_LINKS_MAX} links.</p>
        )}
      </fieldset>

      {filedId !== null && (
        <div className="space-y-2 rounded-md border bg-muted/20 p-3" aria-live="polite">
          <p className="text-sm font-medium">
            {uploadsOver
              ? allUploaded
                ? "Footage uploaded."
                : "Your request is filed, but some footage didn't upload."
              : "Your request is filed. Uploading footage: keep this page open until it's done."}
          </p>
          <ul className="divide-y rounded-md border bg-background px-3">
            {uploadItems.map((item) => (
              <UploadProgressRow key={item.key} item={item} onCancel={() => uploads.cancel(item.key)} />
            ))}
          </ul>
          {uploadsOver && !allUploaded && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-muted-foreground">Add the missing files on the request page to finish.</p>
              <Button type="button" size="sm" onClick={() => router.push(`/requests/${filedId}`)}>
                Go to the request page
              </Button>
            </div>
          )}
        </div>
      )}

      <div className={filedId !== null ? "hidden" : "flex items-center gap-2"}>
        <Button type="button" size="sm" onClick={handleSubmit} disabled={!canSubmit}>
          {!editing && <Send className="size-4" />}
          {editing ? (submitting ? "Saving..." : "Save changes") : submitting ? "Requesting..." : "Request visual"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
