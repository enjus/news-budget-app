"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Upload, type DetailedError } from "tus-js-client"
import { apiPath } from "@/lib/api-path"
import { useUnsavedChangesWarning } from "@/lib/hooks/useUnsavedChangesWarning"
import {
  UPLOAD_RETRY_DELAYS,
  decodeUploadUrlId,
  nextSpeed,
  shouldRetryUpload,
  uploadErrorMessage,
  uploadFingerprint,
} from "@/lib/visual-uploads"

/** Three files at a time (docs/video-edit-requests.md §6): enough to fill a fast line, few enough that each moves. */
export const PARALLEL_UPLOADS = 3

/** How often a running upload's progress is put on screen. */
const PROGRESS_EVERY_MS = 250

export type UploadItemStatus = "queued" | "uploading" | "done" | "failed" | "canceled"

/** One file in this tab's upload list. */
export interface UploadItem {
  key: string
  file: File
  visualId: string
  status: UploadItemStatus
  /** Bytes the server has (or, mid-chunk, the browser has sent). */
  sent: number
  total: number
  /** Bytes per second, smoothed; null until there's a sample. */
  speed: number | null
  error: string | null
  /** The VisualFile id, once the server has created (or found) the upload. */
  fileId: string | null
  /** Picked up from an earlier, unfinished upload of the same file. */
  resumed: boolean
}

interface Options {
  /** VISUAL_UPLOAD_CHUNK_MB, from the upload config. */
  chunkBytes: number
  /** Called when the server's list changes: an upload created, finished or canceled. */
  onServerChange?: () => void
}

let nextKey = 0

/**
 * Footage uploads from this tab, with tus (docs/video-edit-requests.md §6).
 * Each file is created on the server, then sent in `chunkBytes` chunks; a cut
 * chunk is retried from the server's offset. tus-js-client keeps each
 * upload's URL in localStorage under uploadFingerprint(), so adding the same
 * file to the same request again (after a reload, or on another day) resumes
 * it instead of starting over. While anything is uploading, leaving the page
 * asks first.
 */
export function useFootageUploads({ chunkBytes, onServerChange }: Options) {
  const [items, setItems] = useState<UploadItem[]>([])
  // The latest list, for add()'s duplicate check between renders.
  const itemsRef = useRef<UploadItem[]>([])
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const uploads = useRef(new Map<string, Upload>())
  // Items being started right now: the start is async (it looks for an earlier upload first).
  const starting = useRef(new Set<string>())
  const onServerChangeRef = useRef(onServerChange)
  useEffect(() => {
    onServerChangeRef.current = onServerChange
  })

  const update = useCallback((key: string, patch: Partial<UploadItem>) => {
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }, [])

  const start = useCallback(
    async (item: UploadItem) => {
      const endpoint = new URL(apiPath("/api/visuals/uploads"), window.location.origin).toString()
      let last = { bytes: 0, at: Date.now(), shownAt: 0 }
      let speed: number | null = null
      const upload = new Upload(item.file, {
        endpoint,
        chunkSize: chunkBytes,
        retryDelays: UPLOAD_RETRY_DELAYS,
        metadata: { visualId: item.visualId, filename: item.file.name, filetype: item.file.type },
        fingerprint: async (file) => uploadFingerprint(item.visualId, file as File),
        removeFingerprintOnSuccess: true,
        onShouldRetry: (err) =>
          shouldRetryUpload({
            status: err.originalResponse?.getStatus() ?? 0,
            method: err.originalRequest?.getMethod() ?? "",
            body: err.originalResponse?.getBody() ?? "",
          }),
        onUploadUrlAvailable: () => {
          const ids = upload.url ? decodeUploadUrlId(upload.url.split("/").pop() ?? "") : null
          update(item.key, { fileId: ids?.fileId ?? null })
          onServerChangeRef.current?.()
        },
        onProgress: (bytesSent, bytesTotal) => {
          const now = Date.now()
          // A resume or a retried chunk can move the count back: restart the sample there.
          if (bytesSent >= last.bytes) speed = nextSpeed(speed, bytesSent - last.bytes, now - last.at)
          const shownAt = last.shownAt
          last = { bytes: bytesSent, at: now, shownAt }
          if (now - shownAt < PROGRESS_EVERY_MS && bytesSent < bytesTotal) return
          last.shownAt = now
          update(item.key, { sent: bytesSent, total: bytesTotal, speed })
        },
        onSuccess: () => {
          uploads.current.delete(item.key)
          update(item.key, { status: "done", sent: item.file.size, speed: null })
          onServerChangeRef.current?.()
        },
        onError: (err) => {
          uploads.current.delete(item.key)
          const res = (err as DetailedError).originalResponse
          update(item.key, {
            status: "failed",
            speed: null,
            error: uploadErrorMessage(res ? { status: res.getStatus(), body: res.getBody() } : null),
          })
          onServerChangeRef.current?.()
        },
      })
      uploads.current.set(item.key, upload)
      try {
        const previous = await upload.findPreviousUploads()
        if (previous.length > 0) {
          upload.resumeFromPreviousUpload(previous[0])
          update(item.key, { resumed: true })
        }
      } catch {
        // No stored uploads (private browsing, storage blocked): start fresh.
      }
      if (!uploads.current.has(item.key)) return // canceled while looking
      starting.current.delete(item.key)
      upload.start()
    },
    [chunkBytes, update],
  )

  // Start queued files while fewer than PARALLEL_UPLOADS are running.
  useEffect(() => {
    let running = items.filter((i) => i.status === "uploading").length
    for (const item of items) {
      if (running >= PARALLEL_UPLOADS) break
      if (item.status !== "queued" || starting.current.has(item.key)) continue
      starting.current.add(item.key)
      running++
      update(item.key, { status: "uploading" })
      void start(item)
    }
  }, [items, start, update])

  /**
   * Queue files for a request. They start as soon as there's room. A file
   * already queued or running for the same request is skipped: two uploads
   * of one file would both resume the same server upload and collide.
   * Returns how many were skipped.
   */
  const add = useCallback((visualId: string, files: readonly File[]): number => {
    const sameFile = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified
    const busy = itemsRef.current.filter(
      (i) => i.visualId === visualId && (i.status === "queued" || i.status === "uploading"),
    )
    const fresh: File[] = []
    for (const file of files) {
      if (busy.some((i) => sameFile(i.file, file)) || fresh.some((f) => sameFile(f, file))) continue
      fresh.push(file)
    }
    const added = fresh.map<UploadItem>((file) => ({
      key: `u${nextKey++}`,
      file,
      visualId,
      status: "queued",
      sent: 0,
      total: file.size,
      speed: null,
      error: null,
      fileId: null,
      resumed: false,
    }))
    itemsRef.current = [...itemsRef.current, ...added]
    setItems((list) => [...list, ...added])
    return files.length - fresh.length
  }, [])

  /**
   * Stop a file. A started upload is also removed from the server (tus
   * termination), so it doesn't sit there half done; a queued one just
   * leaves the list.
   */
  const cancel = useCallback(
    (key: string) => {
      const upload = uploads.current.get(key)
      uploads.current.delete(key)
      starting.current.delete(key)
      update(key, { status: "canceled", speed: null })
      if (!upload) return
      upload
        .abort(Boolean(upload.url))
        .catch(() => {
          // Couldn't remove it from the server: the nightly cleanup will.
        })
        .finally(() => onServerChangeRef.current?.())
    },
    [update],
  )

  /** Take a finished, failed or canceled file off the list. */
  const dismiss = useCallback((key: string) => {
    setItems((list) => list.filter((i) => i.key !== key || i.status === "uploading" || i.status === "queued"))
  }, [])

  // Leaving the page stops every upload: stop them quietly (no termination), so they can be resumed.
  useEffect(() => {
    const map = uploads.current
    return () => {
      for (const upload of map.values()) void upload.abort(false)
      map.clear()
    }
  }, [])

  const active = items.some((i) => i.status === "uploading" || i.status === "queued")
  useUnsavedChangesWarning(
    active,
    "Footage is still uploading. If you leave, the upload stops; add the same files on the request page to resume.",
  )

  return { items, add, cancel, dismiss, active }
}
