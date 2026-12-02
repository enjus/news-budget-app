"use client"

import { UserPlus } from "lucide-react"
import { cn } from "@/lib/utils"

interface AddMeChipProps {
  onClick: () => void
  /** Role the viewer will be added as, shown under "Add me" (matches PersonBadge's two-line layout). */
  role?: string
  disabled?: boolean
  className?: string
}

// A dashed "ghost" chip that sits at the end of an assignment row, so adding
// yourself reads as one more slot in the list rather than a submit button for
// the role/person pickers below it.
export function AddMeChip({ onClick, role, disabled, className }: AddMeChipProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={role ? `Add me as ${role}` : "Add me"}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-dashed border-muted-foreground/40 px-2.5 py-1 text-muted-foreground transition-colors",
        "hover:border-muted-foreground/70 hover:bg-secondary/50 hover:text-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "disabled:pointer-events-none disabled:opacity-50",
        className
      )}
    >
      <span className="flex size-5 flex-shrink-0 items-center justify-center">
        <UserPlus className="size-3.5" />
      </span>
      <span className="flex flex-col items-start leading-none">
        <span className="text-xs font-medium">Add me</span>
        {role && <span className="text-[10px] opacity-80">{role}</span>}
      </span>
    </button>
  )
}
