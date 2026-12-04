import useSWR from "swr"
import type { PitchListItem } from "@/types/index"

/** The shared Pitches pool. Polled — this is a multi-user surface. */
export function usePitches() {
  const { data, isLoading, error, mutate } = useSWR<PitchListItem[]>(
    "/api/budget/pitches",
    { refreshInterval: 30_000 }
  )

  return {
    pitches: data ?? [],
    /** false until the first response arrives — `pitches` is [] while loading too. */
    hasData: data !== undefined,
    isLoading,
    error,
    mutate,
  }
}
