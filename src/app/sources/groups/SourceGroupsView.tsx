"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { Archive, ArchiveRestore, ChevronLeft, Pencil, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { CreateGroupDialog } from "@/components/sources/CreateGroupDialog"
import { ParentGroupSelect } from "@/components/sources/ParentGroupSelect"
import { sendJSON } from "@/lib/send-json"
import { useSourceGroups } from "@/lib/hooks/useSources"
import {
  canArchiveSourceGroup, canDeleteSourceGroup, canWriteSources, groupDescendantIds,
} from "@/lib/sources"
import type { SourceGroupItem } from "@/types/index"

interface TreeNode {
  group: SourceGroupItem
  children: TreeNode[]
}

function buildTree(groups: SourceGroupItem[]): TreeNode[] {
  const nodes = new Map(groups.map((g) => [g.id, { group: g, children: [] as TreeNode[] }]))
  const roots: TreeNode[] = []
  for (const node of nodes.values()) {
    const parent = node.group.parentId ? nodes.get(node.group.parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const sort = (list: TreeNode[]) => {
    list.sort((a, b) => a.group.name.localeCompare(b.group.name))
    list.forEach((n) => sort(n.children))
  }
  sort(roots)
  return roots
}

/**
 * Browse and manage the group tree. Writers create, rename and move groups;
 * elevated roles archive them; Admin and Leadership delete empty-of-subgroups
 * ones. Sources are added to groups from the source form, never here, so
 * every membership change is in the source's history.
 */
export function SourceGroupsView() {
  const { data: session } = useSession()
  const role = session?.user?.appRole ?? ""
  const { groups, isLoading, error, mutate } = useSourceGroups()
  const [showArchived, setShowArchived] = useState(false)
  const [createParent, setCreateParent] = useState<string | null | undefined>(undefined)
  const [editing, setEditing] = useState<SourceGroupItem | null>(null)

  const tree = useMemo(
    () => buildTree(showArchived ? groups : groups.filter((g) => !g.archivedAt)),
    [groups, showArchived]
  )
  const archivedCount = groups.filter((g) => g.archivedAt).length

  async function setArchived(g: SourceGroupItem, archived: boolean) {
    try {
      await sendJSON(`/api/source-groups/${g.id}`, "PATCH", { archived }, "Couldn't save the group")
      toast.success(archived ? `Archived ${g.name}` : `Restored ${g.name}`)
      mutate()
    } catch {
      // sendJSON toasted
    }
  }

  async function remove(g: SourceGroupItem) {
    const members = g.memberCount
    const msg = `Delete ${g.name}?${members ? ` ${members} source${members === 1 ? "" : "s"} will be taken out of it.` : ""} This can't be undone.`
    if (!window.confirm(msg)) return
    try {
      await sendJSON(`/api/source-groups/${g.id}`, "DELETE", null, "Couldn't delete the group")
      toast.success(`Deleted ${g.name}`)
      mutate()
    } catch {
      // sendJSON toasted
    }
  }

  function renderNode(node: TreeNode, depth: number) {
    const g = node.group
    return (
      <li key={g.id}>
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 last:border-b-0"
          style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}
        >
          <Link href={`/sources?group=${g.id}`} className="min-w-0 flex-1 basis-40 hover:underline">
            <span className={g.archivedAt ? "text-muted-foreground line-through" : "font-medium"}>{g.name}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              {g.totalCount} source{g.totalCount === 1 ? "" : "s"}
            </span>
            {g.description && <span className="block text-xs text-muted-foreground">{g.description}</span>}
          </Link>
          <div className="flex gap-1">
            {canWriteSources(role) && !g.archivedAt && (
              <>
                <Button size="icon-sm" variant="ghost" aria-label={`Add a group inside ${g.name}`} onClick={() => setCreateParent(g.id)}>
                  <Plus className="size-4" />
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Rename or move ${g.name}`} onClick={() => setEditing(g)}>
                  <Pencil className="size-4" />
                </Button>
              </>
            )}
            {canArchiveSourceGroup(role) && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={g.archivedAt ? `Restore ${g.name}` : `Archive ${g.name}`}
                onClick={() => setArchived(g, !g.archivedAt)}
              >
                {g.archivedAt ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              </Button>
            )}
            {canDeleteSourceGroup(role) && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${g.name}`}
                title={node.children.length ? "Move or delete the groups inside it first" : undefined}
                disabled={node.children.length > 0 || groups.some((x) => x.parentId === g.id)}
                onClick={() => remove(g)}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        </div>
        {node.children.length > 0 && <ul>{node.children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    )
  }

  return (
    <div className="space-y-5">
      <Link href="/sources" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" /> Sources
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Groups</h1>
        {canWriteSources(role) && (
          <Button size="sm" onClick={() => setCreateParent(null)}>
            <Plus className="size-4" /> New group
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        A group includes everything inside it: browsing Politics lists everyone in its subgroups too. Counts are
        sources that aren&apos;t archived.
      </p>
      {archivedCount > 0 && (
        <label className="inline-flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-4" />
          Show {archivedCount} archived
        </label>
      )}

      {error ? (
        <p className="text-sm text-muted-foreground">Failed to load groups.</p>
      ) : isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : tree.length === 0 ? (
        <div className="rounded-lg border border-dashed p-12 text-center text-sm text-muted-foreground">No groups yet.</div>
      ) : (
        <ul className="rounded-lg border">{tree.map((n) => renderNode(n, 0))}</ul>
      )}

      <CreateGroupDialog
        open={createParent !== undefined}
        onOpenChange={(o) => !o && setCreateParent(undefined)}
        initialParentId={createParent ?? null}
      />
      <EditGroupDialog group={editing} groups={groups} onClose={() => setEditing(null)} onSaved={() => mutate()} />
    </div>
  )
}

function EditGroupDialog({
  group, groups, onClose, onSaved,
}: {
  group: SourceGroupItem | null
  groups: SourceGroupItem[]
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState("")
  const [parentId, setParentId] = useState<string | null>(null)
  const [description, setDescription] = useState("")
  const [saving, setSaving] = useState(false)
  const [loadedFor, setLoadedFor] = useState<string | null>(null)

  if (group && loadedFor !== group.id) {
    setLoadedFor(group.id)
    setName(group.name)
    setParentId(group.parentId)
    setDescription(group.description ?? "")
  }

  // A group can't move inside itself or anything below it.
  const exclude = useMemo(() => new Set(group ? groupDescendantIds(groups, group.id) : []), [group, groups])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!group) return
    setSaving(true)
    try {
      await sendJSON(`/api/source-groups/${group.id}`, "PATCH", { name, parentId, description }, "Couldn't save the group")
      toast.success("Saved")
      onSaved()
      onClose()
    } catch {
      // sendJSON toasted
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={!!group}
      onOpenChange={(o) => {
        if (!o) {
          setLoadedFor(null)
          onClose()
        }
      }}
    >
      <DialogContent>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Edit group</DialogTitle>
            <DialogDescription>Renaming or moving a group keeps everyone in it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="edit-group-name">Name</Label>
            <Input id="edit-group-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-group-parent">Inside</Label>
            <ParentGroupSelect id="edit-group-parent" value={parentId} onChange={setParentId} exclude={exclude} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-group-description">Description</Label>
            <Input
              id="edit-group-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
