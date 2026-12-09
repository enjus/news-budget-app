import { useMemo } from "react"
import useSWR from "swr"
import useSWRInfinite from "swr/infinite"
import type {
  SourceDetail, SourceGroupItem, SourceListPage, SourceRevisionView,
} from "@/types/index"
import { SOURCE_PAGE_SIZE, groupPath, hiddenGroupIds } from "@/lib/sources"

export const SOURCE_GROUPS_KEY = "/api/source-groups"

export interface SourceListParams {
  q: string
  group: string | null
  archived: boolean
  sort: string
}

function listQuery(params: SourceListParams, skip: number): string {
  const sp = new URLSearchParams()
  if (params.q.trim()) sp.set("q", params.q.trim())
  if (params.group) sp.set("group", params.group)
  if (params.archived) sp.set("archived", "1")
  if (params.sort !== "name") sp.set("sort", params.sort)
  if (skip) sp.set("skip", String(skip))
  const qs = sp.toString()
  return `/api/sources${qs ? `?${qs}` : ""}`
}

/** The /sources list, a page of SOURCE_PAGE_SIZE at a time ("Show more"). */
export function useSources(params: SourceListParams) {
  const { data, size, setSize, isLoading, isValidating, error, mutate } = useSWRInfinite<SourceListPage>(
    (index, previous: SourceListPage | null) => {
      if (previous && !previous.hasMore) return null
      return listQuery(params, index * SOURCE_PAGE_SIZE)
    },
    // The list is how people see an add, archive or delete they just made on
    // another page, so a remount must refetch the first page: keep SWR's
    // default revalidateFirstPage (false would serve the cached page), and
    // no deduping (a remount inside the app-wide 10 s window would reuse it).
    // A filter-function mutate() can't reach these keys: SWR skips $inf$ keys.
    { dedupingInterval: 0 }
  )
  const sources = useMemo(() => (data ?? []).flatMap((p) => p.sources), [data])
  const hasMore = !!data?.[data.length - 1]?.hasMore
  const loadingMore = isValidating && size > (data?.length ?? 0)
  return { sources, hasMore, loadMore: () => setSize(size + 1), loadingMore, isLoading, error, mutate }
}

/** One source with its contact log (GET /api/sources/[id]). */
export function useSource(id: string | null | undefined) {
  const { data, isLoading, error, mutate } = useSWR<SourceDetail>(id ? `/api/sources/${id}` : null)
  return { source: data, isLoading, error, mutate }
}

/** Revisions, fetched only once History is opened. */
export function useSourceHistory(id: string, enabled: boolean) {
  const { data, isLoading, error } = useSWR<SourceRevisionView[]>(enabled ? `/api/sources/${id}/history` : null)
  return { revisions: data ?? [], isLoading, error }
}

const NO_GROUPS: SourceGroupItem[] = []

/**
 * Every group, plus derived lookups: `paths` (id → "A › B"), and `pickable`
 * (not archived, not under an archived group), sorted by path.
 */
export function useSourceGroups() {
  const { data, isLoading, error, mutate } = useSWR<SourceGroupItem[]>(SOURCE_GROUPS_KEY)
  const groups = data ?? NO_GROUPS
  const derived = useMemo(() => {
    const byId = new Map(groups.map((g) => [g.id, g]))
    const paths = new Map(groups.map((g) => [g.id, groupPath(byId, g.id)]))
    const hidden = hiddenGroupIds(groups)
    const pickable = groups
      .filter((g) => !hidden.has(g.id))
      .sort((a, b) => paths.get(a.id)!.localeCompare(paths.get(b.id)!))
    return { byId, paths, hidden, pickable }
  }, [groups])
  return { groups, ...derived, isLoading, error, mutate }
}
