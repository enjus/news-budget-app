import useSWR from "swr"
import type { PersonWithCounts } from "@/types/index"

interface UsePeopleOptions {
  role?: string
  /** Exclude inactive people. Defaults to true — pickers should only offer active staff. */
  activeOnly?: boolean
}

export function usePeople(options?: UsePeopleOptions) {
  const { role, activeOnly = true } = options ?? {}

  // The API's maximum. Its default of 200 would leave people out of the pickers
  // unnoticed, and PersonPicker would offer to add them as one-time guests.
  const params = new URLSearchParams({ take: "500" })
  if (role) params.set("role", role)
  if (activeOnly) params.set("activeOnly", "true")

  const { data, isLoading, error, mutate } = useSWR<PersonWithCounts[]>(`/api/people?${params}`)

  return {
    people: data ?? [],
    isLoading,
    error,
    mutate,
  }
}
