"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { ArrowLeft, Ban, CheckCircle2, ExternalLink, Hand, Link2, Pencil, Play, StickyNote, Trash2, Undo2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { PersonSelect } from "@/components/people/PersonSelect"
import { VisualRequestForm } from "@/components/story/VisualRequestForm"
import { apiPath } from "@/lib/api-path"
import { formatPubDate, formatTimestampPacific } from "@/lib/utils"
import {
  availableVisualActions,
  deliveredLinkLabel,
  deliveredLinkRowLabel,
  DESK_NOTE_MAX,
  linkHref,
  parseDataUrl,
  visualLinks,
  type VisualButton,
} from "@/lib/visual-requests"
import { VisualLinkList } from "./VisualLinkList"
import { visualTypeLabel } from "@/lib/visual-types"
import type { VisualRequestDetail } from "@/types/index"
import { AttachStoryDialog } from "./AttachStoryDialog"
import { FootageSection } from "./FootageSection"
import { useUploadConfig } from "@/lib/hooks/useUploadConfig"
import { UrgentBadge, VisualStatusBadge } from "./VisualStatusBadge"

const TEXTAREA_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:text-sm"

const DESK_NOTE_LABEL = "Note for the photog and reporter"

const CONFIRM_COPY = {
  cancel: {
    title: "Cancel this request?",
    body: "The desk stops working on it. This can't be undone.",
    keep: "Keep request",
    action: "Cancel request",
  },
  delete: {
    title: "Delete this request?",
    body: "It's removed for good, including from any story it's on.",
    keep: "Keep it",
    action: "Delete",
  },
  release: {
    title: "Release this request?",
    body: "You're taken off it and it goes back to the queue, unassigned, for someone else to pick up.",
    keep: "Keep it",
    action: "Release",
  },
} as const

interface RequestDetailProps {
  request: VisualRequestDetail
  onUpdate: () => void
}

/** One label/value row; nothing is rendered for an empty value. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === "") return null
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

/** An https link, re-checked before it becomes an href; shown as text if it somehow fails. */
function SafeLink({ url }: { url: string | null }) {
  if (!url) return null
  const href = linkHref(url)
  if (!href) return <>{url}</>
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">
      {href}
    </a>
  )
}

const yesNo = (v: boolean | null) => (v === null ? null : v ? "Yes" : "No")

/**
 * The Video edit fields (docs/video-edit-requests.md §2), after the
 * description. Nothing for other types, or for a VIDEO request filed before
 * the fields existed.
 */
function VideoEditBlock({ request }: { request: VisualRequestDetail }) {
  if (request.type !== "VIDEO") return null
  const any = [
    request.videoHeadline,
    request.videoDescription,
    request.videoShotByRequester,
    request.videoWithStory,
    request.videoEvergreen,
    request.footageUrl,
  ].some((v) => v !== null && v !== "")
  if (!any) return null
  const shotBy =
    request.videoShotByRequester === null ? null : request.videoShotByRequester ? (
      "The requester"
    ) : (
      <>
        Not the requester{request.videoCredit && <>. Credit: {request.videoCredit}</>}
        {request.videoPermission && <span className="block text-muted-foreground">Written permission confirmed</span>}
      </>
    )
  return (
    <section aria-label="Video edit" className="space-y-1">
      <h2 className="text-sm font-medium">Video edit</h2>
      <dl className="divide-y rounded-lg border px-4 py-1">
        <Row label="Suggested headline">{request.videoHeadline}</Row>
        <Row label="Suggested description">
          {request.videoDescription && <span className="whitespace-pre-wrap">{request.videoDescription}</span>}
        </Row>
        <Row label="Shot by">{shotBy}</Row>
        <Row label="Video link">{request.videoSourceUrl && <SafeLink url={request.videoSourceUrl} />}</Row>
        <Row label="Publish with story">{yesNo(request.videoWithStory)}</Row>
        <Row label="Evergreen">{yesNo(request.videoEvergreen)}</Row>
        <Row label="Footage folder">{request.footageUrl && <SafeLink url={request.footageUrl} />}</Row>
      </dl>
    </section>
  )
}

/**
 * A visual request's page (/requests/[id]): the one place its lifecycle is
 * worked. Buttons come from availableVisualActions(), so each one shown is an
 * action the PATCH/DELETE routes would accept; the server still checks.
 */
export function RequestDetail({ request, onUpdate }: RequestDetailProps) {
  const router = useRouter()
  const { data: session } = useSession()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [declineOpen, setDeclineOpen] = useState(false)
  const [declineReason, setDeclineReason] = useState("")
  const [confirm, setConfirm] = useState<"cancel" | "delete" | "release" | null>(null)
  // Assign/Reassign: the person picked but not yet saved, and the desk note to
  // save with it (null = untouched, so the current note is kept as is).
  const [assignTo, setAssignTo] = useState<string | null>(null)
  const [assignNote, setAssignNote] = useState<string | null>(null)
  // "Edit desk note" later on: saved alone, and sends no email.
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState("")
  // Mark delivered (with an optional finished-work link), or adding/fixing the
  // link on a request that's already delivered: one dialog, two modes.
  const [deliverMode, setDeliverMode] = useState<"deliver" | "link" | null>(null)
  const [linkDraft, setLinkDraft] = useState("")

  const actor = session?.user ? { role: session.user.appRole, personId: session.user.personId ?? null } : null
  const buttons = new Set<VisualButton>(actor ? availableVisualActions(actor, request) : [])
  // Only Video edit requests have footage; other types skip the config request.
  const { config: uploadConfig } = useUploadConfig(request.type === "VIDEO")

  const typeLabel = visualTypeLabel(request.type, request.status)
  // A Video edit may have no description; its suggested headline stands in.
  const lead = request.description || (request.type === "VIDEO" ? request.videoHeadline : null)
  const parsedLink = parseDataUrl(linkDraft)
  // `links`, or the legacy single dataUrl on an older request.
  const links = visualLinks(request)

  /** PATCH the request; toasts the server's error and returns false on failure. */
  async function patch(body: Record<string, unknown>, success: string): Promise<boolean> {
    setBusy(true)
    try {
      const res = await fetch(apiPath(`/api/visuals/${request.id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json?.error ?? `Failed to update request (${res.status})`)
      }
      toast.success(success)
      onUpdate()
      return true
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update request")
      onUpdate() // someone else may have changed it; show the current state
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    setBusy(true)
    try {
      const res = await fetch(apiPath(`/api/visuals/${request.id}`), { method: "DELETE" })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json?.error ?? `Failed to delete request (${res.status})`)
      }
      toast.success("Request deleted")
      router.push(request.story ? `/stories/${request.story.id}` : "/requests")
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to delete request")
      setBusy(false)
    }
  }

  async function handleDecline() {
    const reason = declineReason.trim()
    if (!reason) return
    if (await patch({ status: "DECLINED", declineReason: reason }, "Request declined")) {
      setDeclineOpen(false)
      setDeclineReason("")
    }
  }

  async function handleAssign() {
    if (!assignTo) return
    const body: Record<string, unknown> = { personId: assignTo }
    // Sent in the same PATCH, so the assignment emails carry it.
    if (assignNote !== null) body.deskNote = assignNote
    if (await patch(body, request.personId ? "Request reassigned" : "Request assigned")) {
      setAssignTo(null)
      setAssignNote(null)
    }
  }

  async function handleSaveNote() {
    const note = noteDraft.trim()
    if (await patch({ deskNote: note }, note ? "Desk note saved" : "Desk note removed")) {
      setNoteOpen(false)
    }
  }

  function openDeliver(mode: "deliver" | "link") {
    setLinkDraft(mode === "link" ? (request.deliveredUrl ?? "") : "")
    setDeliverMode(mode)
  }

  async function handleDeliver() {
    if (!parsedLink.ok || !deliverMode) return
    const ok =
      deliverMode === "deliver"
        ? await patch(
            parsedLink.value ? { status: "DELIVERED", deliveredUrl: parsedLink.value } : { status: "DELIVERED" },
            "Marked delivered",
          )
        : await patch({ deliveredUrl: parsedLink.value }, parsedLink.value ? "Link saved" : "Link removed")
    if (ok) setDeliverMode(null)
  }

  // The assign block and the Footage section have their own places; the rest are buttons in one row.
  const hasActions = [...buttons].some(
    (b) => b !== "assign" && b !== "upload" && b !== "downloadAll" && b !== "extendFootage",
  )

  return (
    <div className="space-y-6">
      <Link
        href="/requests"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Requests
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">{typeLabel} request</h1>
          <VisualStatusBadge status={request.status} />
          {request.priority === "URGENT" && <UrgentBadge />}
        </div>
        {lead && <p className="whitespace-pre-wrap text-base">{lead}</p>}
      </header>

      <VideoEditBlock request={request} />

      <FootageSection request={request} actor={actor} buttons={buttons} config={uploadConfig} onUpdate={onUpdate} />

      <section className="rounded-lg border px-4 py-3">
        {request.story ? (
          <div className="space-y-0.5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Story</p>
            <Link href={`/stories/${request.story.id}`} className="font-medium underline-offset-4 hover:underline">
              {request.story.slug}
            </Link>
            <p className="text-sm text-muted-foreground">{request.story.budgetLine}</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Not attached to a story.</p>
        )}
      </section>

      {buttons.has("assign") && !editing && (
        <section aria-label="Assign" className="space-y-3 rounded-lg border px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="request-assignee" className="text-sm">
              {request.personId ? "Reassign" : "Assign"}
            </Label>
            <PersonSelect
              id="request-assignee"
              value={assignTo ?? request.personId}
              fallbackLabel={request.person?.name}
              placeholder="Choose a person"
              noneLabel="Unassigned"
              className="h-8 w-[200px]"
              onChange={(personId) => {
                // A request's assignee can't be cleared, so "none" (or the current one) picks nobody new.
                setAssignTo(personId && personId !== request.personId ? personId : null)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="request-desk-note" className="text-sm">
              {DESK_NOTE_LABEL} <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <textarea
              id="request-desk-note"
              className={TEXTAREA_CLASS}
              rows={2}
              maxLength={DESK_NOTE_MAX}
              autoComplete="off"
              value={assignNote ?? request.deskNote ?? ""}
              onChange={(e) => setAssignNote(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Sent with the assignment emails. You can edit it later; that sends no email.
            </p>
          </div>
          <Button size="sm" disabled={busy || !assignTo} onClick={handleAssign}>
            {request.personId ? "Reassign" : "Assign"}
          </Button>
        </section>
      )}

      {hasActions && !editing && (
        <section aria-label="Actions" className="flex flex-wrap items-center gap-2">
          {buttons.has("claim") && actor?.personId && (
            <Button size="sm" disabled={busy} onClick={() => patch({ personId: actor.personId }, "You claimed this request")}>
              <Hand className="size-4" /> Claim
            </Button>
          )}
          {buttons.has("start") && (
            <Button size="sm" disabled={busy} onClick={() => patch({ status: "IN_PROGRESS" }, "Marked in progress")}>
              <Play className="size-4" /> Start
            </Button>
          )}
          {buttons.has("deliver") && (
            <Button size="sm" disabled={busy} onClick={() => openDeliver("deliver")}>
              <CheckCircle2 className="size-4" /> Mark delivered
            </Button>
          )}
          {buttons.has("deliveredLink") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => openDeliver("link")}>
              <ExternalLink className="size-4" /> {request.deliveredUrl ? "Edit finished link" : "Add finished link"}
            </Button>
          )}
          {buttons.has("release") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("release")}>
              <Undo2 className="size-4" /> Release
            </Button>
          )}
          {buttons.has("edit") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
              <Pencil className="size-4" /> Edit details
            </Button>
          )}
          {buttons.has("deskNote") && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setNoteDraft(request.deskNote ?? "")
                setNoteOpen(true)
              }}
            >
              <StickyNote className="size-4" /> {request.deskNote ? "Edit desk note" : "Add desk note"}
            </Button>
          )}
          {buttons.has("attach") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAttachOpen(true)}>
              <Link2 className="size-4" /> {request.story ? "Change story" : "Attach to story"}
            </Button>
          )}
          {buttons.has("decline") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclineOpen(true)}>
              <XCircle className="size-4" /> Decline
            </Button>
          )}
          {buttons.has("cancel") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm("cancel")}>
              <Ban className="size-4" /> Cancel request
            </Button>
          )}
          {buttons.has("delete") && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirm("delete")}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-4" /> Delete
            </Button>
          )}
        </section>
      )}

      {editing && (
        <VisualRequestForm
          editing={{
            id: request.id,
            initial: request,
            // Files count as footage, so a request with uploads needs no folder link.
            fileCount: request.files.filter((f) => !f.deletedAt).length,
          }}
          onSubmitted={() => {
            setEditing(false)
            onUpdate()
          }}
          onCancel={() => setEditing(false)}
        />
      )}

      <dl className="divide-y rounded-lg border px-4 py-1">
        <Row label="Requested by">{request.requestedBy?.name ?? "A deleted person"}</Row>
        <Row label="Editor">
          {request.editor && (
            <>
              {request.editor.name}
              {!request.editor.isActive && <span className="text-muted-foreground"> (inactive)</span>}
            </>
          )}
        </Row>
        <Row label="Filed">{formatTimestampPacific(request.createdAt)}</Row>
        <Row label="Assigned to">
          {request.person ? (
            <>
              {request.person.name}
              {!request.person.isActive && <span className="text-muted-foreground"> (inactive)</span>}
            </>
          ) : (
            <span className="italic text-muted-foreground">Unassigned</span>
          )}
        </Row>
        <Row label="Desk note">
          {request.deskNote && <span className="whitespace-pre-wrap">{request.deskNote}</span>}
        </Row>
        <Row label="Event">{request.eventDateTime && formatPubDate(request.eventDateTime, false)}</Row>
        <Row label="Location">{request.location}</Row>
        <Row label="Needed by">{request.deadline && formatPubDate(request.deadline, false)}</Row>
        <Row label={links.length > 1 ? "Links" : "Link"}>
          {links.length > 0 ? <VisualLinkList links={links} /> : null}
        </Row>
        <Row label="Notes">{request.notes && <span className="whitespace-pre-wrap">{request.notes}</span>}</Row>
        <Row label={deliveredLinkRowLabel(request.type)}>
          {request.status === "DELIVERED" && request.deliveredUrl ? <SafeLink url={request.deliveredUrl} /> : null}
        </Row>
        <Row label="Decline reason">{request.status === "DECLINED" ? request.declineReason : null}</Row>
        <Row label="Last updated">{formatTimestampPacific(request.updatedAt)}</Row>
      </dl>

      <AttachStoryDialog
        open={attachOpen}
        onOpenChange={setAttachOpen}
        currentStoryId={request.storyId}
        currentStorySlug={request.story?.slug ?? null}
        onPick={(story) =>
          story
            ? patch({ storyId: story.id }, request.story ? `Moved to ${story.slug}` : `Attached to ${story.slug}`)
            : patch({ storyId: null }, request.story ? `Unattached from ${request.story.slug}` : "Unattached")
        }
      />

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Decline this request?</DialogTitle>
            <DialogDescription>The reason is shown on the request and the story.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="decline-reason">Reason</Label>
            <textarea
              id="decline-reason"
              className={TEXTAREA_CLASS}
              rows={3}
              maxLength={500}
              autoComplete="off"
              required
              aria-required
              placeholder="e.g. No photographer free that night; use a file photo"
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeclineOpen(false)} disabled={busy}>
              Keep request
            </Button>
            <Button variant="destructive" onClick={handleDecline} disabled={busy || !declineReason.trim()}>
              Decline
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deliverMode !== null} onOpenChange={(open) => !open && setDeliverMode(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {deliverMode === "deliver" ? "Mark delivered?" : request.deliveredUrl ? "Edit the finished link" : "Add the finished link"}
            </DialogTitle>
            <DialogDescription>
              {deliverMode === "deliver"
                ? "The requester and editor are emailed that it's done. Add a link to the finished work if there is one."
                : "Shown on the request. Saving a change here doesn't send an email."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="delivered-url">
              {deliveredLinkLabel(request.type)}
              {deliverMode === "deliver" && <span className="font-normal text-muted-foreground"> (optional)</span>}
            </Label>
            <Input
              id="delivered-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://"
              value={linkDraft}
              onChange={(e) => setLinkDraft(e.target.value)}
              aria-invalid={!parsedLink.ok}
              aria-describedby={!parsedLink.ok ? "delivered-url-error" : undefined}
            />
            {!parsedLink.ok && (
              <p id="delivered-url-error" className="text-xs text-destructive">
                {parsedLink.error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeliverMode(null)} disabled={busy}>
              Cancel
            </Button>
            <Button
              onClick={handleDeliver}
              disabled={
                busy ||
                !parsedLink.ok ||
                (deliverMode === "link" && (parsedLink.value ?? null) === (request.deliveredUrl ?? null))
              }
            >
              {deliverMode === "deliver" ? "Mark delivered" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={noteOpen} onOpenChange={setNoteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Desk note</DialogTitle>
            <DialogDescription>
              For the photographer and reporter. Saving a change here doesn&apos;t send an email.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="desk-note-edit">{DESK_NOTE_LABEL}</Label>
            <textarea
              id="desk-note-edit"
              className={TEXTAREA_CLASS}
              rows={4}
              maxLength={DESK_NOTE_MAX}
              autoComplete="off"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setNoteOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveNote}
              disabled={busy || noteDraft.trim() === (request.deskNote ?? "")}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{CONFIRM_COPY[confirm ?? "cancel"].title}</AlertDialogTitle>
            <AlertDialogDescription>{CONFIRM_COPY[confirm ?? "cancel"].body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{CONFIRM_COPY[confirm ?? "cancel"].keep}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                confirm === "delete"
                  ? handleDelete()
                  : confirm === "release"
                    ? patch({ status: "REQUESTED" }, "Released back to the queue")
                    : patch({ status: "CANCELED" }, "Request canceled")
              }
            >
              {CONFIRM_COPY[confirm ?? "cancel"].action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
