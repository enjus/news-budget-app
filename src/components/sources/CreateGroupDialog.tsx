"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiPath } from "@/lib/api-path"
import { useSourceGroups } from "@/lib/hooks/useSources"
import type { SourceGroupItem } from "@/types/index"
import { ParentGroupSelect } from "./ParentGroupSelect"

interface CreateGroupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialName?: string
  initialParentId?: string | null
  onCreated?: (group: SourceGroupItem) => void
}

/** New group, optionally inside another. Anyone who can write; names are unique among siblings. */
export function CreateGroupDialog({
  open, onOpenChange, initialName = "", initialParentId = null, onCreated,
}: CreateGroupDialogProps) {
  const { mutate } = useSourceGroups()
  const [name, setName] = useState(initialName)
  const [parentId, setParentId] = useState<string | null>(initialParentId)
  const [description, setDescription] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setName(initialName)
      setParentId(initialParentId)
      setDescription("")
    }
  }, [open, initialName, initialParentId])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setSaving(true)
    try {
      const res = await fetch(apiPath("/api/source-groups"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, parentId, description }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Couldn't create the group")
        return
      }
      await mutate()
      toast.success(`Created ${json.name}`)
      onCreated?.(json as SourceGroupItem)
      onOpenChange(false)
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={create} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New group</DialogTitle>
            <DialogDescription>
              Groups can sit inside other groups: Politics › Oregon Legislature › 2027 Session.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="group-name">Name</Label>
            <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="group-parent">Inside</Label>
            <ParentGroupSelect id="group-parent" value={parentId} onChange={setParentId} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="group-description">Description (optional)</Label>
            <Input
              id="group-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? "Creating…" : "Create group"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
