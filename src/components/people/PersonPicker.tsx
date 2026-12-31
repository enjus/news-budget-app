"use client"

import { useState } from "react"
import { ChevronsUpDown, Plus, UserPlus } from "lucide-react"
import { displayName } from "@/lib/utils"
import { guestNameToOffer } from "@/lib/guests"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { usePeople } from "@/lib/hooks/usePeople"
import type { Person } from "@/types/index"

export type AssignmentRoleValue = "REPORTER" | "EDITOR" | "VIDEOGRAPHER" | "OTHER"

const ALL_ROLES: AssignmentRoleValue[] = ["REPORTER", "EDITOR", "VIDEOGRAPHER", "OTHER"]

/** Role order/default for video assignment pickers — video assignments lead with
 *  Videographer instead of Reporter. Shared by AssignmentSection (edit-mode,
 *  parentType="video") and VideoForm (create-mode's pending-assignments picker)
 *  so the two can't drift apart. */
export const VIDEO_ROLE_PRIORITY: AssignmentRoleValue[] = ["VIDEOGRAPHER", "REPORTER", "EDITOR", "OTHER"]
export const VIDEO_DEFAULT_ROLE: AssignmentRoleValue = "VIDEOGRAPHER"

const ROLE_LABELS: Record<AssignmentRoleValue, string> = {
  REPORTER: "Reporter",
  EDITOR: "Editor",
  VIDEOGRAPHER: "Videographer",
  OTHER: "Other",
}

interface PersonPickerProps {
  onSelect: (person: Person, role: AssignmentRoleValue) => void
  /** Offers "Add … as guest" when the typed name isn't anyone's (one-time
   *  guests, src/lib/guests.ts). Omit it where only a real Person makes sense:
   *  claiming a pitch, teams. */
  onAddGuest?: (name: string, role: AssignmentRoleValue) => void
  excludeIds?: string[]
  roles?: AssignmentRoleValue[]
  defaultRole?: AssignmentRoleValue
  label?: string
}

/**
 * Role first, then name: picking a name adds that person immediately with the
 * role showing. There's deliberately no separate "Add" step — people kept
 * choosing a name and moving on (or hitting Create/Save), assuming it was
 * added. A mis-pick is undone with the resulting chip's remove button.
 */
export function PersonPicker({
  onSelect,
  onAddGuest,
  excludeIds = [],
  roles = ALL_ROLES,
  defaultRole = "REPORTER",
  label = "Add person",
}: PersonPickerProps) {
  const [open, setOpen] = useState(false)
  const [selectedRole, setSelectedRole] = useState<AssignmentRoleValue>(defaultRole)
  const [search, setSearch] = useState("")
  const { people, isLoading, error } = usePeople()

  const filteredPeople = people.filter((p) => !excludeIds.includes(p.id))

  // Not until the list has loaded: before that, everyone looks like a stranger.
  // Checked against all people, so someone already added isn't offered as a guest.
  const guestName = onAddGuest && !isLoading && !error ? guestNameToOffer(search, people) : null

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) setSearch("")
  }

  function handlePick(person: Person) {
    onSelect(person, selectedRole)
    setSelectedRole(defaultRole)
    handleOpenChange(false)
  }

  function handleAddGuest(name: string) {
    onAddGuest?.(name, selectedRole)
    setSelectedRole(defaultRole)
    handleOpenChange(false)
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Role selector — chosen before the name, since picking the name adds */}
      <Select
        value={selectedRole}
        onValueChange={(v) => setSelectedRole(v as AssignmentRoleValue)}
      >
        <SelectTrigger className="h-8 w-[130px]" aria-label="Role">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {roles.map((role) => (
            <SelectItem key={role} value={role}>
              {ROLE_LABELS[role]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Person combobox — selecting a name adds them */}
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            role="combobox"
            aria-expanded={open}
            className="min-w-[200px] justify-between font-normal"
          >
            <span className="inline-flex items-center gap-1.5">
              <Plus className="size-3.5" />
              {label}
            </span>
            <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(280px,calc(100vw-2rem))] p-0" align="start">
          <Command>
            <CommandInput
              placeholder={onAddGuest ? "Search, or type a guest's name..." : "Search people..."}
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              {isLoading ? (
                <CommandEmpty>Loading...</CommandEmpty>
              ) : filteredPeople.length === 0 ? (
                <CommandEmpty>No people found.</CommandEmpty>
              ) : (
                <CommandGroup>
                  {filteredPeople.map((person) => (
                    <CommandItem
                      key={person.id}
                      value={`${displayName(person.name)}${person.email ? ` ${person.email}` : ""}`}
                      onSelect={() => handlePick(person)}
                    >
                      <div className="flex flex-col">
                        <span className="text-sm font-medium">{displayName(person.name)}</span>
                        {person.email && (
                          <span className="text-xs text-muted-foreground">{person.email}</span>
                        )}
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {/* forceMount: keep it listed whatever the search matches. */}
              {guestName && (
                <CommandGroup forceMount className="[[cmdk-group]:not([hidden])+&]:border-t">
                  <CommandItem forceMount value={`guest:${guestName}`} onSelect={() => handleAddGuest(guestName)}>
                    <UserPlus className="size-4" />
                    <span className="min-w-0 break-words">Add “{guestName}” as guest</span>
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
