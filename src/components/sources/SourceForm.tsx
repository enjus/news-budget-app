"use client"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { toast } from "sonner"
import { mutate as mutateGlobal } from "swr"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiPath } from "@/lib/api-path"
import { useUnsavedChangesWarning } from "@/lib/hooks/useUnsavedChangesWarning"
import { useSourceGroups } from "@/lib/hooks/useSources"
import { formatPhone } from "@/lib/roster"
import {
  EMAIL_LABELS, EMAIL_LABEL_NAMES, PHONE_LABELS, PHONE_LABEL_NAMES, SOURCE_EMAILS_MAX, SOURCE_PHONES_MAX,
  type DuplicateMatch,
} from "@/lib/sources"
import type { SourceDetail } from "@/types/index"
import { DuplicateWarning } from "./DuplicateWarning"
import { SourceGroupPicker } from "./SourceGroupPicker"

interface PhoneRow { key: number; label: string; number: string; extension: string }
interface EmailRow { key: number; label: string; email: string }
interface GroupRow { groupId: string; role: string }

interface FormState {
  name: string
  title: string
  pronouns: string
  notes: string
  xHandle: string
  blueskyHandle: string
  linkedinSlug: string
  instagramHandle: string
  phones: PhoneRow[]
  emails: EmailRow[]
  groups: GroupRow[]
}

let nextKey = 1

function initialState(source?: SourceDetail): FormState {
  return {
    name: source?.name ?? "",
    title: source?.title ?? "",
    pronouns: source?.pronouns ?? "",
    notes: source?.notes ?? "",
    xHandle: source?.xHandle ?? "",
    blueskyHandle: source?.blueskyHandle ?? "",
    linkedinSlug: source?.linkedinSlug ?? "",
    instagramHandle: source?.instagramHandle ?? "",
    phones: source?.phones.length
      ? source.phones.map((p) => ({ key: nextKey++, label: p.label, number: formatPhone(p.number), extension: p.extension ?? "" }))
      : [{ key: nextKey++, label: "CELL", number: "", extension: "" }],
    emails: source?.emails.length
      ? source.emails.map((e) => ({ key: nextKey++, label: e.label, email: e.email }))
      : [{ key: nextKey++, label: "WORK", email: "" }],
    groups: source?.groups.map((g) => ({ groupId: g.groupId, role: g.role ?? "" })) ?? [],
  }
}

/** What the server sees: blank rows dropped, keys stripped. */
function toBody(state: FormState) {
  return {
    name: state.name,
    title: state.title,
    pronouns: state.pronouns,
    notes: state.notes,
    xHandle: state.xHandle,
    blueskyHandle: state.blueskyHandle,
    linkedinSlug: state.linkedinSlug,
    instagramHandle: state.instagramHandle,
    phones: state.phones
      .filter((p) => p.number.trim())
      .map((p) => ({ label: p.label, number: p.number, extension: p.extension.trim() || null })),
    emails: state.emails.filter((e) => e.email.trim()).map((e) => ({ label: e.label, email: e.email })),
    groups: state.groups.map((g) => ({ groupId: g.groupId, role: g.role })),
  }
}

const selectClass =
  "h-9 shrink-0 rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30"

/**
 * Add or edit a source. The whole record is sent on save (lists replace the
 * stored ones); the server checks `version` so two editors can't silently
 * overwrite each other. A possible duplicate (same name, phone or email) is
 * a warning: on create, the first Save shows it and the second saves anyway.
 */
export function SourceForm({ source }: { source?: SourceDetail }) {
  const router = useRouter()
  const isEdit = !!source
  const { paths, byId } = useSourceGroups()
  // The copy the form opened with, and its version, stay fixed while it's
  // open: a background refetch after someone else's save must neither reset
  // what's typed here nor quietly move the version past their edit (the save
  // then gets the 409 "Reload" message instead).
  const [opened] = useState(() => ({ state: initialState(source), version: source?.version }))
  const [initialJson] = useState(() => JSON.stringify(toBody(opened.state)))
  const [state, setState] = useState<FormState>(opened.state)
  const [saving, setSaving] = useState(false)
  const [matches, setMatches] = useState<DuplicateMatch[]>([])
  const lastCheck = useRef("")

  const dirty = JSON.stringify(toBody(state)) !== initialJson
  useUnsavedChangesWarning(dirty && !saving, isEdit ? "Discard your changes to this source?" : "Discard this new source?")

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setState((s) => ({ ...s, [key]: value }))
  }

  async function checkDuplicates(): Promise<DuplicateMatch[]> {
    const body = toBody(state)
    const sp = new URLSearchParams()
    sp.set("name", body.name)
    body.phones.forEach((p) => sp.append("phone", p.number))
    body.emails.forEach((e) => sp.append("email", e.email))
    if (source) sp.set("exclude", source.id)
    const qs = sp.toString()
    if (qs === lastCheck.current) return matches
    lastCheck.current = qs
    try {
      const res = await fetch(apiPath(`/api/sources/duplicates?${qs}`))
      if (!res.ok) return matches
      const found = (await res.json()) as DuplicateMatch[]
      setMatches(found)
      return found
    } catch {
      return matches
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!state.name.trim()) {
      toast.error("Name is required")
      return
    }
    setSaving(true)
    try {
      if (!isEdit) {
        // Save only once the person has seen every possible duplicate: if the
        // check turns up any not already on screen, show them and stop.
        const shown = new Set(matches.map((m) => m.id))
        const found = await checkDuplicates()
        if (found.some((m) => !shown.has(m.id))) {
          toast.warning("This might already be in Sources. Check the list, then add it anyway if it's someone new.")
          return
        }
      }
      const res = await fetch(apiPath(isEdit ? `/api/sources/${source.id}` : "/api/sources"), {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isEdit ? { ...toBody(state), version: opened.version } : toBody(state)),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Couldn't save the source")
        return
      }
      const id = isEdit ? source.id : json.id
      if (isEdit) {
        await mutateGlobal(`/api/sources/${id}`, json, { revalidate: false })
        mutateGlobal(`/api/sources/${id}/history`)
      }
      toast.success(isEdit ? "Saved" : "Source added")
      router.push(`/sources/${id}`)
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.")
    } finally {
      setSaving(false)
    }
  }

  const onBlurCheck = () => void checkDuplicates()

  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="source-name">Name</Label>
          <Input
            id="source-name"
            value={state.name}
            onChange={(e) => set("name", e.target.value)}
            onBlur={onBlurCheck}
            maxLength={150}
            autoComplete="off"
            required
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
          <div className="space-y-1.5">
            <Label htmlFor="source-title">Title</Label>
            <Input
              id="source-title"
              value={state.title}
              onChange={(e) => set("title", e.target.value)}
              maxLength={200}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="source-pronouns">Pronouns</Label>
            <Input id="source-pronouns" value={state.pronouns} onChange={(e) => set("pronouns", e.target.value)} maxLength={40} />
          </div>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Phones</h2>
        {state.phones.map((p, i) => (
          <div key={p.key} className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Phone label"
              value={p.label}
              onChange={(e) => set("phones", state.phones.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              className={selectClass}
            >
              {PHONE_LABELS.map((l) => (
                <option key={l} value={l}>
                  {PHONE_LABEL_NAMES[l]}
                </option>
              ))}
            </select>
            <Input
              aria-label="Phone number"
              type="tel"
              inputMode="tel"
              value={p.number}
              onChange={(e) => set("phones", state.phones.map((x, j) => (j === i ? { ...x, number: e.target.value } : x)))}
              onBlur={onBlurCheck}
              placeholder="503-555-0100"
              className="min-w-0 flex-1 basis-40"
            />
            <Input
              aria-label="Extension"
              inputMode="numeric"
              value={p.extension}
              onChange={(e) => set("phones", state.phones.map((x, j) => (j === i ? { ...x, extension: e.target.value } : x)))}
              placeholder="Ext."
              className="w-20"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove phone"
              onClick={() => set("phones", state.phones.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
        {state.phones.length < SOURCE_PHONES_MAX && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set("phones", [...state.phones, { key: nextKey++, label: "OFFICE", number: "", extension: "" }])}
          >
            <Plus className="size-3.5" /> Add phone
          </Button>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Emails</h2>
        {state.emails.map((em, i) => (
          <div key={em.key} className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Email label"
              value={em.label}
              onChange={(e) => set("emails", state.emails.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              className={selectClass}
            >
              {EMAIL_LABELS.map((l) => (
                <option key={l} value={l}>
                  {EMAIL_LABEL_NAMES[l]}
                </option>
              ))}
            </select>
            <Input
              aria-label="Email address"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              value={em.email}
              onChange={(e) => set("emails", state.emails.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))}
              onBlur={onBlurCheck}
              className="min-w-0 flex-1 basis-48"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove email"
              onClick={() => set("emails", state.emails.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
        {state.emails.length < SOURCE_EMAILS_MAX && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set("emails", [...state.emails, { key: nextKey++, label: "WORK", email: "" }])}
          >
            <Plus className="size-3.5" /> Add email
          </Button>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Groups</h2>
        <p className="text-xs text-muted-foreground">
          Add the most specific group: a source in Politics › City Council shows up when browsing Politics, too.
          The role is optional (&ldquo;District 3&rdquo;, &ldquo;Chair&rdquo;).
        </p>
        {state.groups.map((g, i) => (
          <div key={g.groupId} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 basis-48 text-sm">
              {paths.get(g.groupId) ?? "…"}
              {byId.get(g.groupId)?.archivedAt ? <span className="text-muted-foreground"> (archived)</span> : null}
            </span>
            <Input
              aria-label="Role in group"
              value={g.role}
              onChange={(e) => set("groups", state.groups.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}
              placeholder="Role"
              maxLength={100}
              className="w-40"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove from group"
              onClick={() => set("groups", state.groups.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
        <SourceGroupPicker
          allowCreate
          excludeIds={state.groups.map((g) => g.groupId)}
          onPick={(groupId) =>
            setState((s) => (s.groups.some((g) => g.groupId === groupId) ? s : { ...s, groups: [...s.groups, { groupId, role: "" }] }))
          }
        />
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Social</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ["xHandle", "X"],
              ["blueskyHandle", "Bluesky"],
              ["linkedinSlug", "LinkedIn"],
              ["instagramHandle", "Instagram"],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`source-${key}`}>{label}</Label>
              <Input
                id={`source-${key}`}
                value={state[key]}
                onChange={(e) => set(key, e.target.value)}
                placeholder="Handle or profile link"
                autoCapitalize="none"
              />
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-1.5">
        <Label htmlFor="source-notes">Notes</Label>
        <p className="text-xs text-muted-foreground">
          Standing notes about reaching this person (&ldquo;prefers text, never before 9 a.m.&rdquo;).
        </p>
        <textarea
          id="source-notes"
          value={state.notes}
          onChange={(e) => set("notes", e.target.value)}
          rows={4}
          className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
        />
      </section>

      <DuplicateWarning matches={matches} />

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : isEdit ? "Save" : matches.length > 0 ? "Add anyway" : "Add source"}
        </Button>
        <Button asChild type="button" variant="outline">
          <Link href={isEdit ? `/sources/${source.id}` : "/sources"}>Cancel</Link>
        </Button>
      </div>
    </form>
  )
}
