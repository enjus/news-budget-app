"use client"

import { useSourceGroups } from "@/lib/hooks/useSources"
import { cn } from "@/lib/utils"

interface ParentGroupSelectProps {
  id?: string
  value: string | null
  onChange: (parentId: string | null) => void
  /** Groups that can't be the parent (a group being moved, and its subtree). */
  exclude?: Set<string>
  className?: string
}

/** "Top level" or any live group, by path. Native select: long lists are easier to scroll on a phone. */
export function ParentGroupSelect({ id, value, onChange, exclude, className }: ParentGroupSelectProps) {
  const { pickable, paths } = useSourceGroups()
  return (
    <select
      id={id}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={cn(
        "h-9 w-full rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30",
        className
      )}
    >
      <option value="">Top level</option>
      {pickable
        .filter((g) => !exclude?.has(g.id))
        .map((g) => (
          <option key={g.id} value={g.id}>
            {paths.get(g.id)}
          </option>
        ))}
    </select>
  )
}
