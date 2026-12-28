import { useState } from "react"

/**
 * Key for an edit form that remounts to pick up a newer copy of its item, but
 * not while it holds unsaved changes: a refetch (after adding an assignee, say)
 * would otherwise drop them. The form reports its state to `setUnsaved`; clear
 * it once the item has been refetched after a save or a conflict.
 */
export function useFormRemountKey(updatedAt: Date | string) {
  const latest = new Date(updatedAt).toISOString()
  const [unsaved, setUnsaved] = useState(false)
  const [formKey, setFormKey] = useState(latest)
  // Set during render, React's pattern for state that follows a prop.
  if (!unsaved && formKey !== latest) setFormKey(latest)
  return { formKey, setUnsaved }
}
