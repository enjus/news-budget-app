import { useCallback, useRef } from "react"
import { toast } from "sonner"
import { apiPath } from "@/lib/api-path"

/**
 * Auto-save for StoryForm/VideoForm's edit mode, plus the item version a full
 * save should send. An auto-save bumps the version on the server, so the form
 * has to follow along or its own next save looks like someone else's edit. It
 * follows only its own bump, though: if the server came back more than one
 * ahead, another person saved in between, and the version stays put so that the
 * next full save gets the 409 instead of overwriting their changes.
 *
 * Saves run one at a time, and currentVersion() waits for them.
 */
export function useVersionedAutoSave(path: string | null, initialVersion: number | undefined) {
  const versionRef = useRef(initialVersion)
  const queueRef = useRef<Promise<void>>(Promise.resolve())

  /** Follow a version the server returned, if it's this form's own bump. */
  const adoptVersion = useCallback((version: unknown) => {
    if (versionRef.current !== undefined && version === versionRef.current + 1) versionRef.current = version
  }, [])

  const autoSave = useCallback((body: Record<string, unknown>, message: string) => {
    if (!path) return
    queueRef.current = queueRef.current.then(async () => {
      try {
        const res = await fetch(apiPath(path), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json?.error)
        adoptVersion(json?.version)
        toast.success(message, { duration: 2000 })
      } catch (err) {
        toast.error((err instanceof Error && err.message) || "Auto-save failed")
      }
    })
  }, [path, adoptVersion])

  const currentVersion = useCallback(async () => {
    await queueRef.current
    return versionRef.current
  }, [])

  return { autoSave, currentVersion, adoptVersion }
}
