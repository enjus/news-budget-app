"use client"

import { useState, useRef, useEffect, forwardRef, useImperativeHandle } from "react"
import { useRouter } from "next/navigation"
import { useForm, Controller, type FieldErrors } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { toast } from "sonner"
import { useUnsavedChangesWarning } from "@/lib/hooks/useUnsavedChangesWarning"
import { useVersionedAutoSave } from "@/lib/hooks/useVersionedAutoSave"
import { Check, ChevronsUpDown } from "lucide-react"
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  createVideoSchema,
  updateVideoSchema,
  type CreateVideoInput,
} from "@/lib/validations"
import { STORY_STATUS_LABELS, cn, todayString, nextRoundHourStamp, statusNeedsPubTime, PUB_TIME_REQUIRED_MESSAGE } from "@/lib/utils"
import { DateTimePicker } from "@/components/ui/date-time-picker"
import { AddMeChip } from "@/components/people/AddMeChip"
import { usePendingAddMe, pendingAssignmentBody, withPendingGuest, type PendingAssignment } from "@/lib/hooks/usePendingAddMe"
import { assigneeRoleLabel } from "@/lib/guests"
import { PersonBadge } from "@/components/people/PersonBadge"
import { PersonPicker, VIDEO_ROLE_PRIORITY, VIDEO_DEFAULT_ROLE } from "@/components/people/PersonPicker"
import { apiPath } from "@/lib/api-path"
interface StoryPickerItem { id: string; slug: string; budgetLine: string }
import type { VideoWithRelations } from "@/types/index"

const STATUS_OPTIONS = [
  "DRAFT",
  "SCHEDULED",
  "PUBLISHED_FINAL",
] as const


interface VideoFormInitialValues {
  onlinePubDate?: string | null
  onlinePubDateTBD?: boolean
  storyId?: string | null
  slug?: string | null
  budgetLine?: string | null
  storySlug?: string | null
}

export interface VideoFormHandle {
  submitNormal: () => void
  submitNotify: () => void
  /** The version to send with a request made outside the form; waits for auto-saves. */
  currentVersion: () => Promise<number | undefined>
  /** Take the version from such a request once it's accepted. */
  adoptVersion: (version: unknown) => void
}

/** Edit mode saves these on their own (a held status aside). */
const AUTO_SAVED_FIELDS = ["status", "isEnterprise"]

interface VideoFormProps {
  video?: VideoWithRelations
  initialValues?: VideoFormInitialValues
  onSuccess?: (id: string) => void
  /** Edit mode: whether the form holds changes that haven't been saved. */
  onUnsavedChange?: (unsaved: boolean) => void
}

export const VideoForm = forwardRef<VideoFormHandle, VideoFormProps>(
function VideoForm({ video, initialValues, onSuccess, onUnsavedChange }, ref) {
  const isEdit = !!video
  const router = useRouter()
  const [pendingAssignments, setPendingAssignments] = useState<PendingAssignment[]>([])
  const [storyPickerOpen, setStoryPickerOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [storyResults, setStoryResults] = useState<StoryPickerItem[]>([])
  const [searching, setSearching] = useState(false)

  async function fetchStories(q: string) {
    setSearching(true)
    try {
      const res = await fetch(apiPath(`/api/search?q=${encodeURIComponent(q)}`))
      const data = await res.json()
      setStoryResults(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (data.results as any[]).filter((r) => r.type === "story")
      )
    } catch { /* fail silently */ } finally {
      setSearching(false)
    }
  }

  // Fetch recent stories when picker opens; reset query
  useEffect(() => {
    if (!storyPickerOpen) return
    setQuery("")
    fetchStories("")
   
  }, [storyPickerOpen])

  // Debounced search while picker is open and query is non-empty
  useEffect(() => {
    if (!storyPickerOpen || query === "") return
    const timer = setTimeout(() => fetchStories(query), 300)
    return () => clearTimeout(timer)
   
  }, [query, storyPickerOpen])

  const {
    register,
    handleSubmit,
    control,
    watch,
    clearErrors,
    getValues,
    setValue,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<CreateVideoInput>({
    // Edit mode must validate against updateVideoSchema, not createVideoSchema —
    // onBudget isn't a real form field, and createVideoSchema's .default(true)
    // for it would otherwise get silently injected into every edit submission,
    // pushing an off-budget video draft onto the budget on every save. See the
    // matching StoryForm fix for the full story-side version of this bug.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(isEdit ? updateVideoSchema : createVideoSchema) as any,
    defaultValues: video
      ? {
          slug: video.slug,
          budgetLine: video.budgetLine,
          isEnterprise: video.isEnterprise,
          status: video.status as CreateVideoInput["status"],
          storyId: video.storyId ?? null,
          onlinePubDate: video.onlinePubDate
            ? new Date(video.onlinePubDate).toISOString()
            : null,
          onlinePubDateTBD: video.onlinePubDateTBD,
          notes: video.notes ?? "",
          notifyTeam: video.notifyTeam,
          youtubeUrl: video.youtubeUrl ?? "",
          reelsUrl: video.reelsUrl ?? "",
          tiktokUrl: video.tiktokUrl ?? "",
          otherUrl: video.otherUrl ?? "",
        }
      : {
          slug: initialValues?.slug ?? "",
          budgetLine: initialValues?.budgetLine ?? "",
          isEnterprise: false,
          status: "DRAFT",
          storyId: initialValues?.storyId ?? null,
          onlinePubDate: initialValues?.onlinePubDate ?? null,
          onlinePubDateTBD: initialValues?.onlinePubDateTBD ?? true,
          notes: "",
          notifyTeam: false,
          youtubeUrl: "",
          reelsUrl: "",
          tiktokUrl: "",
          otherUrl: "",
        },
  })

  // Create mode only — see the matching note in StoryForm.
  useUnsavedChangesWarning(
    !isEdit && !isSubmitting && (isDirty || pendingAssignments.length > 0),
    "This video hasn't been created yet. Leave the page and lose what you've entered?"
  )

  const { onBlur: slugOnBlur, ...slugRegister } = register("slug")

  const onlinePubDateTBD = watch("onlinePubDateTBD")
  const storyId = watch("storyId")
  const watchedStatus = watch("status")
  const watchedIsEnterprise = watch("isEnterprise")

  // Scheduled/published with a TBD date: can't be saved (see requirePubTimeForStatus).
  const missingPubTime = onlinePubDateTBD && statusNeedsPubTime(watchedStatus)
  // Status auto-saves on its own in edit mode, so it's held back while the
  // *saved* video has no pub time, and goes out with the date on Save Changes.
  const holdStatus =
    statusNeedsPubTime(watchedStatus) && (!video?.onlinePubDate || video.onlinePubDateTBD)

  // For the trigger label: check live results first, then fall back to
  // video.story (edit mode) in case the linked story is outside the search window
  const selectedInResults = storyResults.find((r) => r.id === storyId)
  const selectedStoryLabel = selectedInResults
    ? `${selectedInResults.slug} — ${selectedInResults.budgetLine.slice(0, 50)}`
    : storyId && video?.story
      ? `${video.story.slug} — ${video.story.budgetLine.slice(0, 50)}`
      : storyId && initialValues?.storySlug
        ? initialValues.storySlug
        : null

  const notifyRef = useRef(false)
  const draftRef = useRef(false)

  const { autoSave, currentVersion, adoptVersion } = useVersionedAutoSave(
    video ? `/api/videos/${video.id}` : null,
    video?.version
  )
  // A timed status picked while the saved video has no pub time: not saved yet.
  const [statusHeld, setStatusHeld] = useState(false)
  // The publish time the form guessed, until the user opens the picker.
  const suggestedPubDate = useRef<string | null>(null)

  const hasUnsavedChanges =
    isEdit && (statusHeld || Object.keys(dirtyFields).some((f) => !AUTO_SAVED_FIELDS.includes(f)))
  useEffect(() => {
    onUnsavedChange?.(hasUnsavedChanges)
  }, [hasUnsavedChanges, onUnsavedChange])

  useImperativeHandle(ref, () => ({
    submitNormal: () => { notifyRef.current = false; draftRef.current = false; handleSubmit(onSubmit, onInvalid)() },
    submitNotify: () => { notifyRef.current = true; draftRef.current = false; handleSubmit(onSubmit, onInvalid)() },
    currentVersion,
    adoptVersion,
  }))

  // Auto-save status, isEnterprise on change (edit mode only).
  // Does NOT call onSuccess — avoids remounting the form and losing unsaved text edits.
  const autoSaveMounted = useRef(false)
  const prevAutoSaveValues = useRef({ status: watchedStatus, isEnterprise: watchedIsEnterprise })
  useEffect(() => {
    if (!isEdit) return
    if (!autoSaveMounted.current) {
      autoSaveMounted.current = true
      return
    }
    const prev = prevAutoSaveValues.current
    const statusChanged = watchedStatus !== prev.status
    prevAutoSaveValues.current = { status: watchedStatus, isEnterprise: watchedIsEnterprise }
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
    if (Object.keys(changes).length === 0) return
    autoSave(changes, changes.status ? `Status → ${STORY_STATUS_LABELS[watchedStatus] ?? watchedStatus}` : "Saved")
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedStatus, watchedIsEnterprise])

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
      if (!getValues("onlinePubDateTBD")) toast.info("Removed the suggested publish time. Choose one for this Enterprise video.")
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
        youtubeUrl: data.youtubeUrl?.trim() || null,
        reelsUrl: data.reelsUrl?.trim() || null,
        tiktokUrl: data.tiktokUrl?.trim() || null,
        otherUrl: data.otherUrl?.trim() || null,
      }

      // Include version for optimistic locking on edits. Not video.version: the
      // auto-save moves the server's version without refreshing the prop.
      if (isEdit) payload.version = await currentVersion()

      const url = apiPath(isEdit ? `/api/videos/${video!.id}` : "/api/videos")
      const method = isEdit ? "PATCH" : "POST"

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        if (res.status === 409 && json?.version !== undefined) {
          toast.error("This video was modified by another user. Reloading…")
          onSuccess?.(video!.id)
          return
        }
        throw new Error(json?.error ?? `Request failed (${res.status})`)
      }

      const saved = await res.json()
      if (isEdit) adoptVersion(saved.version)

      // Post pending assignments after video creation
      if (!isEdit && pendingAssignments.length > 0) {
        await Promise.all(
          pendingAssignments.map((a) =>
            fetch(apiPath(`/api/videos/${saved.id}/assignments`), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(pendingAssignmentBody(a)),
            })
          )
        )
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
        isEdit ? (notify ? "Video updated — team notified" : "Video updated") : "Video created",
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
      {isSubmitting ? "Saving..." : isEdit ? "Save Changes" : "Create Video"}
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
    <form id="video-form" onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-5">

      {/* Top action row — create mode only */}
      {!isEdit && (
        <div className="flex justify-end gap-2">
          {draftButton}
          {submitButton}
        </div>
      )}

      {/* Slug */}
      <div className="space-y-1.5">
        <Label htmlFor="vf-slug">Slug</Label>
        <Input
          id="vf-slug"
          {...slugRegister}
          placeholder="SLUG"
          aria-invalid={!!errors.slug}
          onBlur={(e) => {
            setValue("slug", e.target.value.toUpperCase(), { shouldValidate: true })
            slugOnBlur(e)
          }}
        />
        <p className="text-xs text-muted-foreground">
          All caps with spaces (e.g. FIRE STATION TOUR)
        </p>
        {errors.slug && (
          <p className="text-xs text-destructive">{errors.slug.message}</p>
        )}
      </div>

      {/* Budget Line */}
      <div className="space-y-1.5">
        <Label htmlFor="vf-budget">Budget Line</Label>
        <textarea
          id="vf-budget"
          {...register("budgetLine")}
          rows={3}
          placeholder="One- to three-sentence summary of the video"
          className="w-full rounded-md border bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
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
              roles={VIDEO_ROLE_PRIORITY}
              defaultRole={VIDEO_DEFAULT_ROLE}
              label="Add person"
            />
          </div>
        </div>
      )}

      {/* Status + Enterprise */}
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex-1 min-w-[180px] space-y-1.5">
          <Label htmlFor="vf-status">Status</Label>
          <Controller
            name="status"
            control={control}
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="vf-status">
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

        <div className="flex items-center gap-2 pt-7">
          <Controller
            name="isEnterprise"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="vf-enterprise"
                checked={field.value}
                onCheckedChange={(checked) => handleEnterpriseChange(checked === true)}
              />
            )}
          />
          <Label htmlFor="vf-enterprise" className="cursor-pointer font-normal">
            Add to Enterprise Budget
          </Label>
        </div>
      </div>

      {/* Associated Story */}
      <div className="space-y-1.5">
        <Label>Associated Story</Label>
        <Popover open={storyPickerOpen} onOpenChange={setStoryPickerOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={storyPickerOpen}
              className="w-full justify-between font-normal"
            >
              <span className="truncate">{selectedStoryLabel ?? "None (standalone)"}</span>
              <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[min(400px,calc(100vw-2rem))] p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput
                placeholder="Search stories..."
                value={query}
                onValueChange={setQuery}
              />
              <CommandList>
                {searching ? (
                  <CommandEmpty>Loading…</CommandEmpty>
                ) : storyResults.length === 0 && query ? (
                  <CommandEmpty>No stories found.</CommandEmpty>
                ) : (
                  <>
                    <CommandGroup>
                      <CommandItem
                        value="none-standalone"
                        onSelect={() => {
                          setValue("storyId", null, { shouldDirty: true })
                          setStoryPickerOpen(false)
                        }}
                      >
                        <Check className={cn("mr-2 size-4", !storyId ? "opacity-100" : "opacity-0")} />
                        None (standalone)
                      </CommandItem>
                    </CommandGroup>
                    <CommandGroup heading={query ? "Search Results" : "Recent Stories"}>
                      {storyResults.map((story) => (
                        <CommandItem
                          key={story.id}
                          value={story.id}
                          onSelect={() => {
                            setValue("storyId", story.id, { shouldDirty: true })
                            setStoryPickerOpen(false)
                          }}
                        >
                          <Check
                            className={cn(
                              "mr-2 size-4",
                              storyId === story.id ? "opacity-100" : "opacity-0"
                            )}
                          />
                          <div className="flex flex-col">
                            <span className="text-sm font-medium">{story.slug}</span>
                            <span className="text-xs text-muted-foreground">
                              {story.budgetLine.slice(0, 60)}
                            </span>
                          </div>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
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
                  id="vf-online-tbd"
                  checked={field.value}
                  onCheckedChange={(checked) => handleOnlineTBDChange(checked === true)}
                />
              )}
            />
            <Label htmlFor="vf-online-tbd" className="cursor-pointer font-normal text-sm">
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

      {/* Notes */}
      <div className="space-y-1.5">
        <Label htmlFor="vf-notes">Notes</Label>
        <textarea
          id="vf-notes"
          {...register("notes")}
          rows={4}
          placeholder="Additional notes..."
          className="w-full rounded-md border bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        />
        {errors.notes && (
          <p className="text-xs text-destructive">{errors.notes.message}</p>
        )}
      </div>

      {/* Platform Links — edit mode only */}
      {isEdit && (
        <div className="space-y-3">
          <p className="text-sm font-medium">Platform Links</p>
          {(["youtubeUrl", "reelsUrl", "tiktokUrl", "otherUrl"] as const).map((field) => {
            const labels: Record<typeof field, string> = {
              youtubeUrl: "YouTube",
              reelsUrl: "Reels",
              tiktokUrl: "TikTok",
              otherUrl: "Other",
            }
            return (
              <div key={field} className="flex items-center gap-3">
                <Label htmlFor={`vf-${field}`} className="w-16 shrink-0 text-sm">
                  {labels[field]}
                </Label>
                <Input
                  id={`vf-${field}`}
                  {...register(field)}
                  placeholder="https://"
                  className="flex-1"
                />
                {errors[field] && (
                  <p className="text-xs text-destructive">{errors[field]?.message}</p>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Bottom actions — create mode only; edit mode buttons live in VideoDetail */}
      {!isEdit && (
        <div className="flex justify-end gap-2 pt-2">
          {draftButton}
          {submitButton}
        </div>
      )}
    </form>
  )
})
VideoForm.displayName = "VideoForm"
