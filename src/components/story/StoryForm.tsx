"use client"

import { useRef, useState, useEffect, forwardRef, useImperativeHandle } from "react"
import { useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { useForm, Controller, type FieldErrors } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { toast } from "sonner"
import { useUnsavedChangesWarning } from "@/lib/hooks/useUnsavedChangesWarning"
import { useVersionedAutoSave } from "@/lib/hooks/useVersionedAutoSave"
import { VISUAL_REQUESTS_ENABLED } from "@/lib/features"
import { X, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  createStorySchema,
  updateStorySchema,
  type CreateStoryInput,
} from "@/lib/validations"
import { format } from "date-fns"
import { STORY_STATUS_LABELS, todayString, canEditPrint, cn, displayName, BUILTIN_INDICATORS, nextRoundHourStamp, statusNeedsPubTime, PUB_TIME_REQUIRED_MESSAGE } from "@/lib/utils"
import { useTags } from "@/lib/hooks/useTags"
import { tagChipClass, humanizeTagKey } from "@/lib/tags"
import { DateTimePicker } from "@/components/ui/date-time-picker"
import { AddMeChip } from "@/components/people/AddMeChip"
import { usePendingAddMe, pendingAssignmentBody, withPendingGuest, type PendingAssignment } from "@/lib/hooks/usePendingAddMe"
import { assigneeRoleLabel } from "@/lib/guests"
import { PersonBadge } from "@/components/people/PersonBadge"
import { PersonPicker } from "@/components/people/PersonPicker"
import { VisualAddRow, VISUAL_TYPE_LABELS, visualRequestBody, type NewVisual } from "./VisualSection"
import type { StoryWithRelations } from "@/types/index"
import { apiPath } from "@/lib/api-path"

const STATUS_OPTIONS = [
  "DRAFT",
  "SCHEDULED",
  "PUBLISHED_ITERATING",
  "PUBLISHED_FINAL",
] as const

interface StoryFormInitialValues {
  onlinePubDate?: string | null
  onlinePubDateTBD?: boolean
  printPubDate?: string | null
  printPubDateTBD?: boolean
  isEnterprise?: boolean
}

export interface StoryFormHandle {
  submitNormal: () => void
  submitNotify: () => void
  /** The version to send with a request made outside the form; waits for auto-saves. */
  currentVersion: () => Promise<number | undefined>
  /** Take the version from such a request once it's accepted. */
  adoptVersion: (version: unknown) => void
  /** What the form shows now, saved or not, for copying the budget line. */
  copyValues: () => Pick<StoryWithRelations, "slug" | "budgetLine" | "wordCount">
}

/** Edit mode saves these on their own (a held status aside). */
const AUTO_SAVED_FIELDS = ["status", "isEnterprise", "aiContributed"]

interface StoryFormProps {
  story?: StoryWithRelations
  initialValues?: StoryFormInitialValues
  onSuccess?: (id: string) => void
  /** Edit mode: whether the form holds changes that haven't been saved. */
  onUnsavedChange?: (unsaved: boolean) => void
}

function toLocalDateValue(date: Date | string | null | undefined): string {
  if (!date) return ""
  const d = typeof date === "string" ? new Date(date) : date
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export const StoryForm = forwardRef<StoryFormHandle, StoryFormProps>(
function StoryForm({ story, initialValues, onSuccess, onUnsavedChange }, ref) {
  const isEdit = !!story
  const router = useRouter()

  const [pendingAssignments, setPendingAssignments] = useState<PendingAssignment[]>([])
  const [pendingVisuals, setPendingVisuals] = useState<NewVisual[]>([])
  const [showVisuals, setShowVisuals] = useState(false)

  const {
    register,
    handleSubmit,
    control,
    watch,
    clearErrors,
    getValues,
    setValue,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<CreateStoryInput>({
    // Edit mode must validate against updateStorySchema, not createStorySchema:
    // onBudget/sortOrder aren't real form fields, and createStorySchema's
    // .default() for them (onBudget: true, sortOrder: 0) would otherwise get
    // silently injected into every edit submission — flipping a pitch or draft
    // onto the budget (no assignment, so not even a real "claim") and resetting
    // its position in the column, on every single save.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(isEdit ? updateStorySchema : createStorySchema) as any,
    defaultValues: story
      ? {
          slug: story.slug,
          budgetLine: story.budgetLine,
          isEnterprise: story.isEnterprise,
          status: story.status as CreateStoryInput["status"],
          onlinePubDate: story.onlinePubDate
            ? new Date(story.onlinePubDate).toISOString()
            : null,
          onlinePubDateTBD: story.onlinePubDateTBD,
          printPubDate: story.printPubDate
            ? new Date(story.printPubDate).toISOString()
            : null,
          printPubDateTBD: story.printPubDateTBD,
          notes: story.notes ?? "",
          wordCount: story.wordCount ?? null,
          notifyTeam: story.notifyTeam,
          aiContributed: story.aiContributed,
          postUrl: story.postUrl ?? "",
          workingDraftUrl: story.workingDraftUrl ?? "",
        }
      : {
          slug: "",
          budgetLine: "",
          isEnterprise: initialValues?.isEnterprise ?? false,
          status: "DRAFT",
          onlinePubDate: initialValues?.onlinePubDate ?? null,
          onlinePubDateTBD: initialValues?.onlinePubDateTBD ?? true,
          printPubDate: initialValues?.printPubDate ?? null,
          printPubDateTBD: initialValues?.printPubDateTBD ?? true,
          notes: "",
          wordCount: null,
          notifyTeam: false,
          aiContributed: false,
          postUrl: "",
          workingDraftUrl: "",
        },
  })

  // Editorial campaign tags (StoryTag rows) — kept as local state since they're
  // not Story columns. Edit mode auto-saves each toggle immediately, mirroring
  // the isEnterprise/aiContributed/status auto-save below. Create mode posts
  // them after the story is created, like pendingAssignments.
  const [selectedTags, setSelectedTags] = useState<string[]>(
    () => story?.tags.map((t) => t.tag) ?? []
  )

  const { tags: allTags, tagByKey, isLoading: tagsLoading } = useTags()
  // Picker offers active tags plus any archived ones already on this story, so
  // an archived tag can still be toggled off.
  const pickerTags = allTags.filter((t) => !t.archivedAt || selectedTags.includes(t.key))
  // Keys on this story with no Tag row at all (written outside the app) — shown
  // so they can still be removed. Waits for the hook: an empty list while
  // loading would otherwise make every key look orphaned.
  const orphanTagKeys = tagsLoading ? [] : selectedTags.filter((k) => !tagByKey.has(k))

  // Create mode only: edit mode auto-saves some fields, so isDirty there would
  // nag about changes that are already saved.
  useUnsavedChangesWarning(
    !isEdit && !isSubmitting &&
      (isDirty || pendingAssignments.length > 0 || pendingVisuals.length > 0 || selectedTags.length > 0),
    "This story hasn't been created yet. Leave the page and lose what you've entered?"
  )

  const { data: session } = useSession()
  const canEditPrintDate = canEditPrint(session?.user?.appRole ?? "")

  const onlinePubDateTBD = watch("onlinePubDateTBD")
  const printPubDateTBD = watch("printPubDateTBD")
  const printPubDate = watch("printPubDate")
  const watchedStatus = watch("status")
  const watchedIsEnterprise = watch("isEnterprise")

  // Scheduled/published with a TBD date: can't be saved (see requirePubTimeForStatus).
  const missingPubTime = onlinePubDateTBD && statusNeedsPubTime(watchedStatus)
  // Status auto-saves on its own in edit mode, so it's held back while the
  // *saved* story has no pub time, and goes out with the date on Save Changes.
  const holdStatus =
    statusNeedsPubTime(watchedStatus) && (!story?.onlinePubDate || story.onlinePubDateTBD)
  const watchedAiContributed = watch("aiContributed")

  const { onBlur: slugOnBlur, ...slugRegister } = register("slug")

  const notifyRef = useRef(false)
  const draftRef = useRef(false)

  const { autoSave, currentVersion, adoptVersion } = useVersionedAutoSave(
    story ? `/api/stories/${story.id}` : null,
    story?.version
  )
  // A timed status picked while the saved story has no pub time: not saved yet.
  const [statusHeld, setStatusHeld] = useState(false)
  // The publish time the form guessed, until the user opens the picker.
  const suggestedPubDate = useRef<string | null>(null)

  const hasUnsavedChanges =
    isEdit && (statusHeld || Object.keys(dirtyFields).some((f) => !AUTO_SAVED_FIELDS.includes(f)))
  useEffect(() => {
    onUnsavedChange?.(hasUnsavedChanges)
  }, [hasUnsavedChanges, onUnsavedChange])

  // Auto-save status, isEnterprise, aiContributed on change (edit mode only).
  // Does NOT call onSuccess — avoids remounting the form and losing unsaved text edits.
  const autoSaveMounted = useRef(false)
  const prevAutoSaveValues = useRef({ status: watchedStatus, isEnterprise: watchedIsEnterprise, aiContributed: watchedAiContributed })
  useEffect(() => {
    if (!isEdit) return
    if (!autoSaveMounted.current) {
      autoSaveMounted.current = true
      return
    }
    const prev = prevAutoSaveValues.current
    const statusChanged = watchedStatus !== prev.status
    prevAutoSaveValues.current = { status: watchedStatus, isEnterprise: watchedIsEnterprise, aiContributed: watchedAiContributed }
    // Only what changed: the form can outlive a refetch, so its other values may
    // be older than what's saved.
    const changes: Record<string, unknown> = {}
    if (statusChanged) {
      setStatusHeld(holdStatus)
      if (!holdStatus) changes.status = watchedStatus
      else if (getValues("onlinePubDate") && !onlinePubDateTBD) toast.info("Save your changes to update the status.")
      else toast.info("Set a publish time, then save your changes to update the status.")
    }
    if (watchedIsEnterprise !== prev.isEnterprise) changes.isEnterprise = watchedIsEnterprise
    if (watchedAiContributed !== prev.aiContributed) changes.aiContributed = watchedAiContributed
    if (Object.keys(changes).length === 0) return
    autoSave(changes, changes.status ? `Status → ${STORY_STATUS_LABELS[watchedStatus] ?? watchedStatus}` : "Saved")
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedStatus, watchedIsEnterprise, watchedAiContributed])

  useImperativeHandle(ref, () => ({
    submitNormal: () => { notifyRef.current = false; draftRef.current = false; handleSubmit(onSubmit, onInvalid)() },
    submitNotify: () => { notifyRef.current = true; draftRef.current = false; handleSubmit(onSubmit, onInvalid)() },
    currentVersion,
    adoptVersion,
    copyValues: () => {
      const { slug, budgetLine, wordCount } = getValues()
      return { slug: slug ?? "", budgetLine: budgetLine ?? "", wordCount: wordCount || null }
    },
  }))

  // Toggle any indicator chip (Enterprise, AI Contributed, or an editorial tag).
  // Enterprise/AI are real form fields (picked up by the auto-save effect above).
  // Tags live outside the form — edit mode auto-saves the diff immediately.
  function toggleIndicator(value: string) {
    if (value === "ENTERPRISE") {
      handleEnterpriseChange(!watchedIsEnterprise)
      return
    }
    if (value === "AI_CONTRIBUTED") {
      setValue("aiContributed", !watchedAiContributed, { shouldDirty: true })
      return
    }
    const removing = selectedTags.includes(value)
    setSelectedTags((prev) => (removing ? prev.filter((t) => t !== value) : [...prev, value]))
    if (isEdit && story) {
      const label = tagByKey.get(value)?.label ?? value
      if (removing) {
        fetch(apiPath(`/api/stories/${story.id}/tags?tag=${value}`), { method: "DELETE" })
          .then((res) => { if (!res.ok) throw new Error() })
          .then(() => toast.success(`Removed ${label}`, { duration: 2000 }))
          .catch(() => toast.error(`Failed to remove ${label}`))
      } else {
        fetch(apiPath(`/api/stories/${story.id}/tags`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tag: value }),
        })
          .then((res) => { if (!res.ok) throw new Error() })
          .then(() => toast.success(`Added ${label}`, { duration: 2000 }))
          .catch(() => toast.error(`Failed to add ${label}`))
      }
    }
  }

  // A blocked save must not leave its "notify"/"draft" choice behind for the
  // next one. The date error gets a toast too: it can be off screen from the
  // save buttons, and there's no input to focus while TBD is checked.
  function onInvalid(errs: FieldErrors) {
    notifyRef.current = false
    draftRef.current = false
    if (errs.onlinePubDate) toast.error(String(errs.onlinePubDate.message))
  }

  // Unchecking TBD usually means "now or soon", so start from the next round
  // hour. Enterprise items are often days out, so those still need a deliberate
  // pick. A date that's already there is never replaced.
  function handleOnlineTBDChange(tbd: boolean) {
    if (!tbd && !getValues("onlinePubDate") && !getValues("isEnterprise")) {
      suggestedPubDate.current = nextRoundHourStamp()
      setValue("onlinePubDate", suggestedPubDate.current, { shouldDirty: true })
    }
    setValue("onlinePubDateTBD", tbd, { shouldDirty: true })
    clearErrors("onlinePubDate")
  }

  // Marked Enterprise after the guess was filled in: take the guess back, but
  // never a date the user picked, or a guess they've opened the picker on.
  function handleEnterpriseChange(isEnterprise: boolean) {
    setValue("isEnterprise", isEnterprise, { shouldDirty: true })
    if (!isEnterprise || !suggestedPubDate.current) return
    if (getValues("onlinePubDate") === suggestedPubDate.current) {
      setValue("onlinePubDate", null, { shouldDirty: true })
      if (!getValues("onlinePubDateTBD")) toast.info("Removed the suggested publish time. Choose one for this Enterprise story.")
    }
    suggestedPubDate.current = null
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function onSubmit(data: any) {
    const notify = notifyRef.current
    const isDraft = draftRef.current
    notifyRef.current = false
    draftRef.current = false
    try {
      const payload: Record<string, unknown> = {
        ...data,
        notifyTeam: notify,
        ...(isDraft && !isEdit ? { onBudget: false } : {}),
        onlinePubDate: data.onlinePubDateTBD
          ? null
          : data.onlinePubDate
            ? new Date(data.onlinePubDate).toISOString()
            : null,
        printPubDate: data.printPubDateTBD
          ? null
          : data.printPubDate
            ? new Date(data.printPubDate).toISOString()
            : null,
      }

      // Include version for optimistic locking on edits. Not story.version: the
      // auto-save moves the server's version without refreshing the prop.
      if (isEdit) payload.version = await currentVersion()

      const url = apiPath(isEdit ? `/api/stories/${story!.id}` : "/api/stories")
      const method = isEdit ? "PATCH" : "POST"

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        if (res.status === 409 && json?.version !== undefined) {
          toast.error("This story was modified by another user. Reloading…")
          onSuccess?.(story!.id)
          return
        }
        throw new Error(json?.error ?? `Request failed (${res.status})`)
      }

      const saved = await res.json()
      if (isEdit) adoptVersion(saved.version)

      // Post pending assignments, tags, and visuals after story creation. The
      // story itself already exists at this point, so a failure here doesn't
      // roll it back — just warn so the missing pieces can be re-added on the
      // detail page instead of silently vanishing.
      if (!isEdit) {
        const postJSON = (path: string, body: unknown) =>
          fetch(apiPath(path), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }).then((res) => { if (!res.ok) throw new Error(`${res.status}`) })

        const results = await Promise.allSettled([
          ...pendingAssignments.map((a) =>
            postJSON(`/api/stories/${saved.id}/assignments`, pendingAssignmentBody(a))
          ),
          ...selectedTags.map((tag) =>
            postJSON(`/api/stories/${saved.id}/tags`, { tag })
          ),
          ...pendingVisuals.map((v) =>
            postJSON(`/api/stories/${saved.id}/visuals`, visualRequestBody(v))
          ),
        ])
        const failed = results.filter((r) => r.status === "rejected").length
        if (failed > 0) {
          toast.warning(
            `Story saved, but ${failed} ${failed === 1 ? "person, tag, or visual" : "people, tags, or visuals"} didn't save — check the story page and re-add.`,
            { duration: 8000 }
          )
        }
      }

      if (isDraft && !isEdit) {
        toast.success("Saved as draft")
        router.push("/me")
        return
      }

      const budgetDate = saved.onlinePubDateTBD || !saved.onlinePubDate
        ? todayString()
        : new Date(saved.onlinePubDate).toISOString().slice(0, 10)
      toast.success(
        isEdit ? (notify ? "Story updated — team notified" : "Story updated") : "Story created",
        { action: { label: "See on budget", onClick: () => router.push(`/budget/daily/${budgetDate}`) } }
      )
      onSuccess?.(saved.id)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Something went wrong")
    }
  }

  const assignedIds = pendingAssignments.flatMap((a) => a.person?.id ?? [])

  const addMe = usePendingAddMe(pendingAssignments, setPendingAssignments)

  const submitButton = (
    <Button type="submit" disabled={isSubmitting}>
      {isSubmitting ? "Saving..." : isEdit ? "Save Changes" : "Create Story"}
    </Button>
  )

  const draftButton = !isEdit ? (
    <Button
      type="button"
      variant="outline"
      disabled={isSubmitting}
      onClick={() => { draftRef.current = true; handleSubmit(onSubmit, onInvalid)() }}
    >
      Save as Draft
    </Button>
  ) : null

  return (
    <form id="story-form" onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-5">

      {/* Top action row — create mode only */}
      {!isEdit && (
        <div className="flex justify-end gap-2">
          {draftButton}
          {submitButton}
        </div>
      )}

      {/* Slug */}
      <div className="space-y-1.5">
        <Label htmlFor="sf-slug">Slug</Label>
        <Input
          id="sf-slug"
          {...slugRegister}
          placeholder="SLUG"
          aria-invalid={!!errors.slug}
          onBlur={(e) => {
            setValue("slug", e.target.value.toUpperCase(), { shouldValidate: true })
            slugOnBlur(e)
          }}
        />
        <p className="text-xs text-muted-foreground">
          All caps with spaces (e.g. CITY COUNCIL VOTE)
        </p>
        {errors.slug && (
          <p className="text-xs text-destructive">{errors.slug.message}</p>
        )}
      </div>

      {/* Budget Line */}
      <div className="space-y-1.5">
        <Label htmlFor="sf-budget">Budget Line</Label>
        <textarea
          id="sf-budget"
          {...register("budgetLine")}
          rows={3}
          placeholder="One- to three-sentence summary of the story"
          className="w-full rounded-md border bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-destructive/20"
          aria-invalid={!!errors.budgetLine}
        />
        {errors.budgetLine && (
          <p className="text-xs text-destructive">{errors.budgetLine.message}</p>
        )}
      </div>

      {/* Assignments — create mode inline */}
      {!isEdit && (
        <div className="space-y-2">
          <Label>People</Label>
          {(pendingAssignments.length > 0 || addMe.showAddMe) && (
            <div className="flex flex-wrap gap-2">
              {pendingAssignments.map((a, i) => (
                <PersonBadge
                  key={`${a.person?.id ?? a.guestName}-${a.role}`}
                  person={{ name: a.person?.name ?? a.guestName ?? "" }}
                  role={assigneeRoleLabel(a)}
                  onRemove={() => setPendingAssignments((prev) => prev.filter((_, j) => j !== i))}
                />
              ))}
              {addMe.showAddMe && (
                <AddMeChip
                  onClick={addMe.addMe}
                  disabled={addMe.adding}
                  role={addMe.roleLabel}
                />
              )}
            </div>
          )}
          <div className="flex items-center gap-2">
            <PersonPicker
              onSelect={(person, role) =>
                setPendingAssignments((prev) => [...prev, { person, role }])
              }
              onAddGuest={(name, role) =>
                setPendingAssignments((prev) => withPendingGuest(prev, name, role))
              }
              excludeIds={assignedIds}
              label="Add person"
            />
          </div>
        </div>
      )}

      {/* Visuals — create mode, collapsed until needed or populated */}
      {!isEdit && (showVisuals || pendingVisuals.length > 0 ? (
        <div className="space-y-2">
          <Label>Visuals</Label>
          {pendingVisuals.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingVisuals.map((v, i) => (
                <span
                  key={i}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-secondary px-2.5 py-1 text-sm font-medium"
                >
                  {VISUAL_TYPE_LABELS[v.type]}
                  {v.description.trim() && (
                    <span className="truncate font-normal text-muted-foreground">
                      {v.description.trim()}
                    </span>
                  )}
                  <span className="shrink-0 text-muted-foreground/70">
                    · {v.person ? displayName(v.person.name) : "Unassigned"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingVisuals((prev) => prev.filter((_, j) => j !== i))}
                    className="ml-0.5 shrink-0 rounded text-muted-foreground/60 hover:text-foreground"
                    aria-label="Remove visual"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <VisualAddRow
            onAdd={(visual) => {
              setPendingVisuals((prev) => [...prev, visual])
              return true
            }}
          />
          {/* Add Visual records a visual that's already arranged; it doesn't ask the
              desk for anything. Requests need a saved story, so point there. */}
          {VISUAL_REQUESTS_ENABLED && (
            <p className="text-xs text-muted-foreground">
              Need the desk to produce a visual? Save the story, then use Request a visual.
            </p>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowVisuals(true)}
          className="-mt-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3.5" />
          Add visuals
        </button>
      ))}

      {/* Status + Word Count + Enterprise */}
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex-1 min-w-[160px] space-y-1.5">
          <Label htmlFor="sf-status">Status</Label>
          <Controller
            name="status"
            control={control}
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="sf-status">
                  <SelectValue placeholder="Select status" />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {STORY_STATUS_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          {statusHeld && (
            <p className="text-xs text-muted-foreground">Not saved yet. Goes out with Save Changes.</p>
          )}
          {errors.status && (
            <p className="text-xs text-destructive">{errors.status.message}</p>
          )}
        </div>

        <div className="w-28 space-y-1.5">
          <Label htmlFor="sf-word-count">Word Count</Label>
          <Input
            id="sf-word-count"
            type="number"
            min={0}
            {...register("wordCount", { setValueAs: (v) => (v === "" || v === null ? null : Number(v)) })}
            placeholder="e.g. 800"
          />
          {errors.wordCount && (
            <p className="text-xs text-destructive">{errors.wordCount.message}</p>
          )}
        </div>
      </div>

      {/* Online Pub Date */}
      <div className="space-y-1.5">
        <Label>Online Pub Date</Label>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Controller
              name="onlinePubDateTBD"
              control={control}
              render={({ field }) => (
                <Checkbox
                  id="sf-online-tbd"
                  checked={field.value}
                  onCheckedChange={(checked) => handleOnlineTBDChange(checked === true)}
                />
              )}
            />
            <Label htmlFor="sf-online-tbd" className="cursor-pointer font-normal text-sm">
              TBD
            </Label>
          </div>

          {!onlinePubDateTBD && (
            <Controller
              name="onlinePubDate"
              control={control}
              render={({ field }) => (
                <DateTimePicker
                  value={field.value ?? null}
                  onChange={field.onChange}
                  onOpened={() => { suggestedPubDate.current = null }}
                />
              )}
            />
          )}
        </div>
        {missingPubTime ? (
          <p className="text-xs text-destructive">{PUB_TIME_REQUIRED_MESSAGE}</p>
        ) : errors.onlinePubDate && errors.onlinePubDate.message !== PUB_TIME_REQUIRED_MESSAGE ? (
          <p className="text-xs text-destructive">{String(errors.onlinePubDate.message)}</p>
        ) : null}
      </div>

      {/* Print/Online Newspaper Date — editable for admin/leadership only */}
      {canEditPrintDate ? (
        <div className="space-y-1.5">
          <Label>Print/Online Newspaper Date</Label>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Controller
                name="printPubDateTBD"
                control={control}
                render={({ field }) => (
                  <Checkbox
                    id="sf-print-tbd"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
              <Label htmlFor="sf-print-tbd" className="cursor-pointer font-normal text-sm">
                TBD
              </Label>
            </div>

            {!printPubDateTBD && (
              <Controller
                name="printPubDate"
                control={control}
                render={({ field }) => (
                  <Input
                    type="date"
                    className="w-auto"
                    value={field.value ? toLocalDateValue(field.value) : ""}
                    onChange={(e) => {
                      if (!e.target.value) {
                        field.onChange(null)
                      } else {
                        field.onChange(new Date(e.target.value + "T00:00:00").toISOString())
                      }
                    }}
                    aria-invalid={!!errors.printPubDate}
                  />
                )}
              />
            )}
          </div>
          {errors.printPubDate && (
            <p className="text-xs text-destructive">{String(errors.printPubDate.message)}</p>
          )}
        </div>
      ) : !printPubDateTBD && printPubDate ? (
        <div className="space-y-1.5">
          <Label className="text-muted-foreground">Print/Online Newspaper Date</Label>
          <p className="text-sm text-muted-foreground">
            {format(new Date(toLocalDateValue(printPubDate) + "T00:00:00"), "EEEE, MMM d, yyyy")}
          </p>
        </div>
      ) : null}

      {/* Working Draft URL */}
      <div className="space-y-1.5">
        <Label htmlFor="sf-working-draft-url">Working Draft URL</Label>
        <Input
          id="sf-working-draft-url"
          {...register("workingDraftUrl")}
          placeholder="https://"
        />
        {errors.workingDraftUrl && (
          <p className="text-xs text-destructive">{errors.workingDraftUrl.message as string}</p>
        )}
      </div>

      {/* Notes */}
      <div className="space-y-1.5">
        <Label htmlFor="sf-notes">Notes</Label>
        <textarea
          id="sf-notes"
          {...register("notes")}
          rows={isEdit ? 4 : 2}
          placeholder="Additional notes..."
          className="w-full rounded-md border bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        />
        {errors.notes && (
          <p className="text-xs text-destructive">{errors.notes.message}</p>
        )}
      </div>

      {/* Tags — Enterprise/AI are real fields (auto-save above); the rest are tags */}
      <div className="space-y-1.5">
        <Label>Tags</Label>
        <div className="flex flex-wrap gap-1.5">
          {BUILTIN_INDICATORS.map((opt) => {
            const active = opt.value === "ENTERPRISE" ? watchedIsEnterprise : watchedAiContributed
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => toggleIndicator(opt.value)}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  active ? cn(opt.color, "border-transparent") : "border-input text-muted-foreground hover:bg-accent"
                )}
              >
                {opt.label}
              </button>
            )
          })}
          {pickerTags.map((tag) => {
            const active = selectedTags.includes(tag.key)
            return (
              <button
                key={tag.key}
                type="button"
                onClick={() => toggleIndicator(tag.key)}
                title={tag.archivedAt ? "Archived — can be removed but not re-added" : undefined}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  active ? cn(tagChipClass(tag.color), "border-transparent") : "border-input text-muted-foreground hover:bg-accent",
                  tag.archivedAt && "opacity-60"
                )}
              >
                {tag.label}
              </button>
            )
          })}
          {orphanTagKeys.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => toggleIndicator(key)}
              title="This tag no longer exists — click to remove it"
              className="rounded-md border border-dashed px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent"
            >
              {humanizeTagKey(key)}
            </button>
          ))}
        </div>
      </div>

      {/* Post URL — edit mode only, last field (post-publication) */}
      {isEdit && (
        <div className="space-y-1.5">
          <Label htmlFor="sf-post-url">Post URL</Label>
          <Input
            id="sf-post-url"
            {...register("postUrl")}
            placeholder="https://"
          />
          {errors.postUrl && (
            <p className="text-xs text-destructive">{errors.postUrl.message as string}</p>
          )}
        </div>
      )}

      {/* Bottom actions — create mode only; edit mode buttons live in StoryDetail */}
      {!isEdit && (
        <div className="flex justify-end gap-2 pt-2">
          {draftButton}
          {submitButton}
        </div>
      )}
    </form>
  )
})
StoryForm.displayName = "StoryForm"
