"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { mutate as mutateGlobal } from "swr"
import { Archive, ArchiveRestore, Ban, ChevronLeft, Mail, MessageSquare, Pencil, Phone, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { CommentSection } from "@/components/story/CommentSection"
import { SocialLinks } from "@/components/roster/SocialLinks"
import { DoNotContactDialog } from "@/components/sources/DoNotContactDialog"
import { SourceActivity } from "@/components/sources/SourceActivity"
import { SourceHistory } from "@/components/sources/SourceHistory"
import { apiPath } from "@/lib/api-path"
import { useSource } from "@/lib/hooks/useSources"
import {
  EMAIL_LABEL_NAMES, PHONE_LABEL_NAMES, canAdministerSources, canSetDoNotContact, canWriteSources,
  phoneDisplay, telHref, type EmailLabel, type PhoneLabel,
} from "@/lib/sources"
import { displayName, formatTimestampPacific } from "@/lib/utils"
import type { SourceDetail } from "@/types/index"

const tapClass =
  "inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors hover:bg-muted active:bg-muted"

/**
 * The source page, mobile first: tap to call, text or email, then groups,
 * notes, the contact log and (collapsed) history.
 */
export function SourceDetailView({ id }: { id: string }) {
  const router = useRouter()
  const { data: session } = useSession()
  const role = session?.user?.appRole ?? ""
  const { source, isLoading, error, mutate } = useSource(id)
  const [dncOpen, setDncOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  if (error) {
    return (
      <div className="space-y-2 py-12 text-center">
        <p className="text-sm text-muted-foreground">This source couldn&apos;t be found. It may have been deleted.</p>
        <Link href="/sources" className="text-sm underline">
          Back to Sources
        </Link>
      </div>
    )
  }
  if (isLoading || !source) return <Skeleton className="h-96 w-full" />

  const canWrite = canWriteSources(role)

  // The /sources list revalidates itself when it remounts, so only this
  // page's own caches need refreshing.
  function saved(updated: SourceDetail) {
    mutate(updated, { revalidate: false })
    mutateGlobal(`/api/sources/${id}/history`)
  }

  async function setArchived(archived: boolean) {
    setBusy(true)
    try {
      const res = await fetch(apiPath(`/api/sources/${id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived, version: source!.version }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Couldn't save")
        return
      }
      toast.success(archived ? "Archived" : "Restored")
      saved(json as SourceDetail)
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }

  async function hardDelete() {
    setBusy(true)
    try {
      const res = await fetch(apiPath(`/api/sources/${id}`), { method: "DELETE" })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        toast.error(typeof json.error === "string" ? json.error : "Couldn't delete")
        return
      }
      toast.success("Deleted")
      router.push("/sources")
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <Link href="/sources" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" /> Sources
      </Link>

      {source.doNotContact && (
        <div role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3">
          <p className="flex items-center gap-1.5 font-semibold text-destructive">
            <Ban className="size-4" aria-hidden /> Do not contact
          </p>
          {source.doNotContactReason && <p className="text-sm">{source.doNotContactReason}</p>}
          <p className="text-xs text-muted-foreground">
            {source.doNotContactSetByName ? `Set by ${displayName(source.doNotContactSetByName)}` : "Set"}
            {source.doNotContactSetAt ? ` · ${formatTimestampPacific(source.doNotContactSetAt)}` : ""}
          </p>
        </div>
      )}

      {source.archivedAt && (
        <div className="rounded-md border bg-muted/50 p-3 text-sm">
          Archived {formatTimestampPacific(source.archivedAt)}. It&apos;s hidden from the list unless &ldquo;Show
          archived&rdquo; is on.
        </div>
      )}

      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{source.name}</h1>
        {(source.title || source.pronouns) && (
          <p className="text-muted-foreground">
            {source.title}
            {source.title && source.pronouns ? " · " : ""}
            {source.pronouns}
          </p>
        )}
        <SourceActivity {...source} className="pt-1" />
      </header>

      {(source.phones.length > 0 || source.emails.length > 0) && (
        <section className="space-y-3" aria-label="Contact">
          {source.phones.map((p) => (
            <div key={p.id} className="space-y-1.5">
              <p className="text-xs text-muted-foreground">{PHONE_LABEL_NAMES[p.label as PhoneLabel] ?? p.label}</p>
              <div className="flex flex-wrap gap-2">
                <a href={telHref(p.number, p.extension)} className={tapClass}>
                  <Phone className="size-4" aria-hidden />
                  {phoneDisplay(p.number, p.extension)}
                </a>
                {p.label === "CELL" && (
                  <a href={`sms:${p.number}`} className={tapClass} aria-label={`Text ${phoneDisplay(p.number)}`}>
                    <MessageSquare className="size-4" aria-hidden /> Text
                  </a>
                )}
              </div>
            </div>
          ))}
          {source.emails.map((e) => (
            <div key={e.id} className="space-y-1.5">
              <p className="text-xs text-muted-foreground">{EMAIL_LABEL_NAMES[e.label as EmailLabel] ?? e.label}</p>
              <a href={`mailto:${e.email}`} className={`${tapClass} max-w-full`}>
                <Mail className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{e.email}</span>
              </a>
            </div>
          ))}
        </section>
      )}

      {source.groups.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Groups</h2>
          <ul className="flex flex-wrap gap-2">
            {source.groups.map((g) => (
              <li key={g.groupId} className="rounded-md border px-1 py-0.5 text-sm">
                {/* One link per level: a parent's filter includes this group's members too. */}
                {g.levels.map((level, i) => {
                  const last = i === g.levels.length - 1
                  return (
                    <span key={level.id}>
                      {i > 0 && <span aria-hidden className="text-muted-foreground"> › </span>}
                      <Link
                        href={`/sources?group=${level.id}`}
                        className={`inline-block rounded px-1.5 py-1 hover:bg-muted ${last ? "font-medium" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        {level.name}
                      </Link>
                    </span>
                  )
                })}
                {(g.role || g.archived) && (
                  <span className="pr-1.5 text-muted-foreground">
                    {g.role ? ` · ${g.role}` : ""}
                    {g.archived ? " (archived)" : ""}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <SocialLinks person={source} />

      {source.notes && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Notes</h2>
          <p className="whitespace-pre-wrap text-sm">{source.notes}</p>
        </section>
      )}

      {(canWrite || canSetDoNotContact(role)) && (
        <div className="flex flex-wrap gap-2">
          {canWrite && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/sources/${id}/edit`}>
                <Pencil className="size-3.5" /> Edit
              </Link>
            </Button>
          )}
          {canWrite && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setArchived(!source.archivedAt)}>
              {source.archivedAt ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
              {source.archivedAt ? "Restore" : "Archive"}
            </Button>
          )}
          {canSetDoNotContact(role) && (
            <Button size="sm" variant="outline" onClick={() => setDncOpen(true)}>
              <Ban className="size-3.5" />
              {source.doNotContact ? "Clear do not contact" : "Do not contact"}
            </Button>
          )}
          {canAdministerSources(role) && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" /> Delete
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent size="sm">
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {source.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes the source, its contact log and its history. It can&apos;t be undone.
                    To just hide a source, archive it instead.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={hardDelete}>
                    Delete permanently
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      )}

      <CommentSection
        sourceId={source.id}
        comments={source.comments}
        onUpdate={() => mutate()}
        readOnly={!canWrite}
      />

      <SourceHistory sourceId={source.id} />

      {canSetDoNotContact(role) && (
        <DoNotContactDialog source={source} open={dncOpen} onOpenChange={setDncOpen} onSaved={saved} />
      )}
    </div>
  )
}
