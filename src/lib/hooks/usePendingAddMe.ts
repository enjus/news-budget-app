"use client"

import { useRef, useState, type Dispatch, type SetStateAction } from "react"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { apiPath } from "@/lib/api-path"
import { sameGuestName } from "@/lib/guests"
import { PERSON_ROLE_LABELS, toAssignmentRole } from "@/lib/utils"
import type { AssignmentRoleValue } from "@/components/people/PersonPicker"
import type { Person } from "@/types/index"

/** An assignee picked before the item exists: a Person or a one-time guest. */
export type PendingAssignment =
  | { person: Person; guestName?: undefined; role: AssignmentRoleValue }
  | { person: null; guestName: string; role: AssignmentRoleValue }

/** The POST body that saves it. */
export function pendingAssignmentBody(a: PendingAssignment) {
  return a.person ? { personId: a.person.id, role: a.role } : { guestName: a.guestName, role: a.role }
}

/** Add a guest, unless that name already has that role (the API's 409 rule). */
export function withPendingGuest(
  pending: PendingAssignment[],
  guestName: string,
  role: AssignmentRoleValue
): PendingAssignment[] {
  return pending.some((a) => a.role === role && sameGuestName(a.guestName, guestName))
    ? pending
    : [...pending, { person: null, guestName, role }]
}

// "Add me" for the New Story / New Video forms, where assignments are held
// locally until the item is created. Fetches the viewer's Person record (the
// session only carries its id) and appends it with their default role.
export function usePendingAddMe(
  pending: PendingAssignment[],
  setPending: Dispatch<SetStateAction<PendingAssignment[]>>
) {
  const { data: session } = useSession()
  const [adding, setAdding] = useState(false)
  // A ref, not just state: a double-click fires twice before re-render.
  const inFlight = useRef(false)

  const myPersonId = session?.user?.personId
  const myDefaultRole = session?.user?.personDefaultRole
  const role = myDefaultRole ? (toAssignmentRole(myDefaultRole) as AssignmentRoleValue) : null
  const alreadyAssigned = !!myPersonId && pending.some((a) => a.person?.id === myPersonId)

  async function addMe() {
    if (!myPersonId || !role || inFlight.current) return
    inFlight.current = true
    setAdding(true)
    try {
      const res = await fetch(apiPath(`/api/people/${myPersonId}`))
      if (!res.ok) throw new Error("Could not load your profile")
      const person: Person = await res.json()
      setPending((prev) =>
        prev.some((a) => a.person?.id === person.id) ? prev : [...prev, { person, role }]
      )
    } catch {
      toast.error("Could not add you — profile not found")
    } finally {
      inFlight.current = false
      setAdding(false)
    }
  }

  return {
    showAddMe: !!myPersonId && !!role && !alreadyAssigned,
    roleLabel: role ? (PERSON_ROLE_LABELS[role] ?? role) : undefined,
    adding,
    addMe,
  }
}
