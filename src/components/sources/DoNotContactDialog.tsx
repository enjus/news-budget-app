"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { apiPath } from "@/lib/api-path"
import type { SourceDetail } from "@/types/index"

interface DoNotContactDialogProps {
  source: SourceDetail
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (source: SourceDetail) => void
}

/** Set or clear do-not-contact (Admin and Leadership). Either way needs a reason. */
export function DoNotContactDialog({ source, open, onOpenChange, onSaved }: DoNotContactDialogProps) {
  const setting = !source.doNotContact
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setReason("")
  }, [open])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!reason.trim()) return
    setSaving(true)
    try {
      const res = await fetch(apiPath(`/api/sources/${source.id}/do-not-contact`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doNotContact: setting, reason }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Couldn't save")
        return
      }
      toast.success(setting ? "Marked do not contact" : "Do not contact cleared")
      onSaved(json as SourceDetail)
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
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{setting ? "Mark do not contact" : "Clear do not contact"}</DialogTitle>
            <DialogDescription>
              {setting
                ? "Everyone will see a banner on this source with your reason, so say who to go through instead if there's someone."
                : "The reason is kept in the source's history."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="dnc-reason">Reason</Label>
            <textarea
              id="dnc-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
              autoFocus
              placeholder={setting ? "Family asked through Maria Delgado. Go through her." : "Spoke with family; OK to call again."}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant={setting ? "destructive" : "default"} disabled={saving || !reason.trim()}>
              {saving ? "Saving…" : setting ? "Mark do not contact" : "Clear"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
