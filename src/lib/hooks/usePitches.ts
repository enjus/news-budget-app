import useSWR from "swr"
import type { PitchListItem } from "@/types/index"

/** The shared Pitches pool. Polled — this is a multi-user surface. The
 *  homepage rail passes a slower `refreshInterval`; the cache is shared either
 *  way, so a pitch filed or claimed anywhere shows up everywhere. */
export function usePitches({ refreshInterval = 30_000 }: { refreshInterval?: number } = {}) {
  const { data, isLoading, error, mutate } = useSWR<PitchListItem[]>(
    "/api/budget/pitches",
    { refreshInterval }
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
