"use client"

import { useState } from "react"
import { ChevronsUpDown, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useSourceGroups } from "@/lib/hooks/useSources"
import { groupNameKey } from "@/lib/sources"
import { CreateGroupDialog } from "./CreateGroupDialog"

interface SourceGroupPickerProps {
  onPick: (groupId: string) => void
  excludeIds?: string[]
  label?: string
  /** Offer "Create …" when nothing matches what's typed (the source form). */
  allowCreate?: boolean
}

/**
 * Search groups by path; archived groups (and anything under them) aren't
 * offered. With allowCreate, the typed text can become a new group, created
 * at the top level or inside another (picked in the dialog).
 */
export function SourceGroupPicker({ onPick, excludeIds = [], label = "Add to group", allowCreate = false }: SourceGroupPickerProps) {
  const { pickable, paths, isLoading } = useSourceGroups()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [createOpen, setCreateOpen] = useState(false)

  const options = pickable.filter((g) => !excludeIds.includes(g.id))
  const typed = query.trim()
  // Hide Create only when the text is an existing group's whole path (a
  // top-level name, or "Politics › Oregon Legislature"). The same name under
  // another parent is a different group, so creating it stays on offer; the
  // dialog picks the parent and the server answers a clash with a 409.
  const exactMatch = pickable.some((g) => groupNameKey(paths.get(g.id) ?? g.name) === groupNameKey(typed))

  function pick(id: string) {
    onPick(id)
    setOpen(false)
    setQuery("")
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" role="combobox" aria-expanded={open} className="justify-between font-normal">
            <span className="inline-flex items-center gap-1.5">
              <Plus className="size-3.5" />
              {label}
            </span>
            <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(340px,calc(100vw-2rem))] p-0" align="start">
          <Command>
            <CommandInput
              placeholder="Search groups…"
              value={query}
              onValueChange={setQuery}
              className="text-base md:text-sm"
            />
            <CommandList>
              {isLoading ? (
                <CommandEmpty>Loading…</CommandEmpty>
              ) : (
                <>
                  {!allowCreate && <CommandEmpty>No groups found.</CommandEmpty>}
                  <CommandGroup>
                    {options.map((g) => (
                      <CommandItem key={g.id} value={`${paths.get(g.id)} ${g.id}`} onSelect={() => pick(g.id)}>
                        {paths.get(g.id)}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                  {allowCreate && typed && !exactMatch && (
                    <CommandGroup forceMount>
                      <CommandItem
                        forceMount
                        value={`__create__ ${typed}`}
                        onSelect={() => {
                          setOpen(false)
                          setCreateOpen(true)
                        }}
                      >
                        <Plus className="size-3.5" />
                        Create “{typed}”…
                      </CommandItem>
                    </CommandGroup>
                  )}
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {allowCreate && (
        <CreateGroupDialog
          open={createOpen}
          onOpenChange={(o) => {
            setCreateOpen(o)
            if (!o) setQuery("")
          }}
          initialName={typed}
          onCreated={(g) => onPick(g.id)}
        />
      )}
    </>
  )
}
