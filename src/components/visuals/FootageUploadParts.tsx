"use client"

import { useRef, useState } from "react"
import { CheckCircle2, RotateCcw, Upload as UploadIcon, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { formatBytes, formatSpeed, formatTimeLeft, type PublicUploadConfig } from "@/lib/visual-uploads"
import type { UploadItem } from "@/lib/hooks/useFootageUploads"

/** "Up to 5 GB a file, and 20 GB and 50 files a request." */
export function uploadLimitsText(config: PublicUploadConfig): string {
  return `Up to ${formatBytes(config.maxFileBytes)} a file, and ${formatBytes(config.maxRequestBytes)} and ${config.maxFiles} files a request.`
}

/** A thin progress bar. */
export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
    </div>
  )
}

/**
 * Pick footage: a "Choose files" button, plus dropping files anywhere on the
 * box. Any file type: footage arrives as .mov, .mp4, .MTS, .insv, .braw and
 * more, and it's only ever downloaded, never shown (§7).
 */
export function FootageDropZone({
  onFiles,
  disabled,
  children,
}: {
  onFiles: (files: File[]) => void
  disabled?: boolean
  /** Hint text under the button. */
  children?: React.ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  return (
    <div
      onDragOver={(e) => {
        if (disabled || !e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        e.dataTransfer.dropEffect = "copy"
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (disabled) return
        e.preventDefault()
        setOver(false)
        const files = Array.from(e.dataTransfer.files)
        if (files.length > 0) onFiles(files)
      }}
      className={cn(
        "flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-5 text-center transition-colors",
        over ? "border-primary bg-primary/5" : "bg-muted/20",
        disabled && "opacity-60",
      )}
    >
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => input.current?.click()}>
        <UploadIcon className="size-4" /> Choose files
      </Button>
      <p className="text-xs text-muted-foreground">or drop them here</p>
      {children}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = "" // so picking the same file again (to resume) fires a change
          if (files.length > 0) onFiles(files)
        }}
      />
    </div>
  )
}

/** One file uploading from this tab: name, bar, speed and time left, and Cancel (or Dismiss once it's over). */
export function UploadProgressRow({
  item,
  onCancel,
  onDismiss,
}: {
  item: UploadItem
  onCancel: () => void
  onDismiss?: () => void
}) {
  const running = item.status === "uploading" || item.status === "queued"
  const speed = item.status === "uploading" ? formatSpeed(item.speed) : null
  const left = item.status === "uploading" ? formatTimeLeft(item.total - item.sent, item.speed) : null
  const detail =
    item.status === "queued"
      ? "Waiting to start"
      : item.status === "uploading"
        ? [
            `${formatBytes(item.sent)} of ${formatBytes(item.total)}`,
            item.resumed ? "resumed" : null,
            speed,
            left,
          ]
            .filter(Boolean)
            .join(" · ")
        : item.status === "done"
          ? `Uploaded, ${formatBytes(item.total)}`
          : item.status === "canceled"
            ? "Canceled"
            : null

  return (
    <li className="space-y-1.5 py-2">
      <div className="flex items-center gap-2">
        {item.status === "done" && <CheckCircle2 className="size-4 shrink-0 text-green-600" aria-hidden />}
        {item.resumed && item.status === "uploading" && <RotateCcw className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1 truncate text-sm" title={item.file.name}>
          {item.file.name}
        </span>
        {running ? (
          <Button type="button" size="xs" variant="ghost" onClick={onCancel} aria-label={`Cancel ${item.file.name}`}>
            Cancel
          </Button>
        ) : (
          onDismiss && (
            <Button type="button" size="icon-xs" variant="ghost" onClick={onDismiss} aria-label={`Dismiss ${item.file.name}`}>
              <X className="size-3" />
            </Button>
          )
        )}
      </div>
      {running && <ProgressBar value={item.sent} max={item.total} label={`Uploading ${item.file.name}`} />}
      {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      {item.status === "failed" && item.error && (
        <p role="alert" className="text-xs text-destructive">
          {item.error}
        </p>
      )}
    </li>
  )
}
