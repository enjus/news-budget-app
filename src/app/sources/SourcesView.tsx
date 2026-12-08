"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { Download, FolderTree, Plus, Search, Upload, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { SourceCard } from "@/components/sources/SourceCard"
import { SourceGroupPicker } from "@/components/sources/SourceGroupPicker"
import { apiPath } from "@/lib/api-path"
import { useSourceGroups, useSources } from "@/lib/hooks/useSources"
import { canAdministerSources, canWriteSources } from "@/lib/sources"

const SORT_OPTIONS = [
  { value: "name", label: "Name" },
  { value: "contact", label: "Recent contact" },
  { value: "stale", label: "Oldest contact" },
  { value: "updated", label: "Recently updated" },
]

/** Search, group filter and sort live in the URL, so a filtered list can be linked and Back works. */
export function SourcesView() {
  const { data: session } = useSession()
  const role = session?.user?.appRole ?? ""
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { paths } = useSourceGroups()

  const q = searchParams.get("q") ?? ""
  const group = searchParams.get("group")
  const archived = searchParams.get("archived") === "1"
  const sort = searchParams.get("sort") ?? "name"

  const [query, setQuery] = useState(q)
  useEffect(() => setQuery(q), [q])

  function update(changes: Record<string, string | null>) {
    const sp = new URLSearchParams(searchParams.toString())
    for (const [k, v] of Object.entries(changes)) {
      if (v) sp.set(k, v)
      else sp.delete(k)
    }
    const qs = sp.toString()
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false })
  }

  // Debounced: the URL (and so the fetch) follows typing after a pause.
  useEffect(() => {
    if (query === q) return
    const t = setTimeout(() => update({ q: query.trim() || null }), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  const { sources, hasMore, loadMore, loadingMore, isLoading, error } = useSources({ q, group, archived, sort })

  function downloadCsv() {
    const a = document.createElement("a")
    a.href = apiPath("/api/admin/sources/export")
    a.download = ""
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Sources</h1>
        <div className="flex flex-wrap gap-2">
          {canWriteSources(role) && (
            <Button asChild size="sm">
              <Link href="/sources/new">
                <Plus className="size-4" /> New source
              </Link>
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <Link href="/sources/groups">
              <FolderTree className="size-4" /> Groups
            </Link>
          </Button>
          {canAdministerSources(role) && (
            <>
              <Button asChild size="sm" variant="outline">
                <Link href="/sources/import">
                  <Upload className="size-4" /> Import
                </Link>
              </Button>
              <Button size="sm" variant="outline" onClick={downloadCsv}>
                <Download className="size-4" /> Export CSV
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search names, titles, groups, notes, emails, phones"
            aria-label="Search sources"
            className="pl-8"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {group ? (
            <span className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/50 py-1 pl-2.5 pr-1 text-sm">
              <span className="truncate">{paths.get(group) ?? "Group"}</span>
              <button
                type="button"
                aria-label="Clear group filter"
                onClick={() => update({ group: null })}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </span>
          ) : (
            <SourceGroupPicker label="Filter by group" onPick={(id) => update({ group: id })} />
          )}
          <select
            aria-label="Sort"
            value={sort}
            onChange={(e) => update({ sort: e.target.value === "name" ? null : e.target.value })}
            className="h-8 rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                Sort: {o.label}
              </option>
            ))}
          </select>
          <label className="inline-flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => update({ archived: e.target.checked ? "1" : null })}
              className="size-4"
            />
            Show archived
          </label>
        </div>
        {group && <p className="text-xs text-muted-foreground">Includes everyone in the groups inside it.</p>}
      </div>

      {error ? (
        <p className="py-12 text-center text-sm text-muted-foreground">Failed to load sources.</p>
      ) : isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : sources.length === 0 ? (
        <div className="rounded-lg border border-dashed p-12 text-center">
          <p className="text-sm text-muted-foreground">
            {q || group ? "No sources match." : "No sources yet."}
          </p>
        </div>
      ) : (
        <>
          <ul className="divide-y rounded-lg border">
            {sources.map((s) => (
              <SourceCard key={s.id} source={s} />
            ))}
          </ul>
          {hasMore && (
            <div className="text-center">
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Show more"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
