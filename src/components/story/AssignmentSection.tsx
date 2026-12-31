"use client"

import { useState } from "react"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { PersonBadge } from "@/components/people/PersonBadge"
import { AddMeChip } from "@/components/people/AddMeChip"
import { PersonPicker, VIDEO_ROLE_PRIORITY, VIDEO_DEFAULT_ROLE, type AssignmentRoleValue } from "@/components/people/PersonPicker"
import { PERSON_ROLE_LABELS, toAssignmentRole, displayName } from "@/lib/utils"
import { assigneeRoleLabel } from "@/lib/guests"
import type { AssignmentWithPerson, VideoAssignmentWithPerson, Person } from "@/types/index"
import { apiPath } from "@/lib/api-path"

// Explicit map, not `${parentType}s` string concatenation — "story" pluralizes
// irregularly ("stories", not "storys") and the real route folder is
// src/app/api/stories/[id]/assignments.
const ASSIGNMENTS_BASE_PATH = {
  story: "/api/stories",
  video: "/api/videos",
} as const

// Video assignments lead with Videographer instead of Reporter; story
// assignments use PersonPicker's own defaults (Reporter first). Keyed by
// parentType here so every call site — read-only or editable — gets it for
// free, rather than each caller repeating the same role list.
const ROLE_CONFIG: Record<
  keyof typeof ASSIGNMENTS_BASE_PATH,
  { roles?: AssignmentRoleValue[]; defaultRole?: AssignmentRoleValue }
> = {
  story: {},
  video: { roles: VIDEO_ROLE_PRIORITY, defaultRole: VIDEO_DEFAULT_ROLE },
}

type AssignmentSectionProps =
  | {
      parentType: "story"
      parentId: string
      assignments: AssignmentWithPerson[]
      onUpdate: () => void
      readOnly?: boolean
    }
  | {
      parentType: "video"
      parentId: string
      assignments: VideoAssignmentWithPerson[]
      onUpdate: () => void
      readOnly?: boolean
    }

export function AssignmentSection({
  parentType,
  parentId,
  assignments,
  onUpdate,
  readOnly,
}: AssignmentSectionProps) {
  const { data: session, status: sessionStatus } = useSession()
  const [isAdding, setIsAdding] = useState(false)
  const { roles, defaultRole } = ROLE_CONFIG[parentType]

  const assignmentsPath = apiPath(`${ASSIGNMENTS_BASE_PATH[parentType]}/${parentId}/assignments`)

  async function add(body: { personId?: string; guestName?: string; role: string }, message: string) {
    setIsAdding(true)
    try {
      const res = await fetch(assignmentsPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json?.error ?? `Failed to add assignment (${res.status})`)
      }
      toast.success(message)
      onUpdate()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to add assignment")
    } finally {
      setIsAdding(false)
    }
  }

  function handleAdd(person: Person, role: AssignmentRoleValue) {
    return add({ personId: person.id, role }, `${displayName(person.name)} added as ${PERSON_ROLE_LABELS[role] ?? role}`)
  }

  function handleAddGuest(guestName: string, role: AssignmentRoleValue) {
    return add({ guestName, role }, `${guestName} added as guest ${(PERSON_ROLE_LABELS[role] ?? role).toLowerCase()}`)
  }

  async function handleRemove(assignment: AssignmentSectionProps["assignments"][number]) {
    try {
      // A guest has no personId, so it goes by its assignment id.
      const params = new URLSearchParams(
        assignment.personId
          ? { personId: assignment.personId, role: assignment.role }
          : { assignmentId: assignment.id }
      )
      const res = await fetch(`${assignmentsPath}?${params}`, {
        method: "DELETE",
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json?.error ?? `Failed to remove assignment (${res.status})`)
      }
      toast.success("Assignment removed")
      onUpdate()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to remove assignment")
    }
  }

  const assignedIds = assignments.flatMap((a) => a.personId ?? [])

  const myPersonId = session?.user?.personId
  const myDefaultRole = session?.user?.personDefaultRole
  const alreadyAssignedMe = myPersonId ? assignedIds.includes(myPersonId) : true

  const myRole = myDefaultRole ? (toAssignmentRole(myDefaultRole) as AssignmentRoleValue) : null
  const showAddMe = !readOnly && !!myPersonId && !!myRole && !alreadyAssignedMe

  async function handleAddMe() {
    if (!myPersonId || !myRole) return
    await add({ personId: myPersonId, role: myRole }, `Added you as ${PERSON_ROLE_LABELS[myRole] ?? myRole}`)
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
        Assignments
      </h3>

      {assignments.length > 0 || showAddMe ? (
        <div className="flex flex-wrap gap-2">
          {assignments.map((assignment) => (
            <PersonBadge
              key={assignment.id}
              person={{ name: assignment.person?.name ?? assignment.guestName ?? "" }}
              role={assigneeRoleLabel(assignment)}
              onRemove={readOnly ? undefined : () => handleRemove(assignment)}
            />
          ))}
          {showAddMe && myRole && (
            <AddMeChip
              onClick={handleAddMe}
              disabled={isAdding}
              role={PERSON_ROLE_LABELS[myRole] ?? myRole}
            />
          )}
        </div>
      ) : sessionStatus === "loading" && !readOnly ? null : (
        // Held back while the session loads, so it doesn't flash before the
        // Add me chip takes its place.
        <p className="text-sm text-muted-foreground">No assignments yet.</p>
      )}

      {!readOnly && (
        <PersonPicker
          onSelect={handleAdd}
          onAddGuest={handleAddGuest}
          excludeIds={assignedIds}
          roles={roles}
          defaultRole={defaultRole}
          label={isAdding ? "Adding..." : "Add person"}
        />
      )}
    </div>
  )
}
