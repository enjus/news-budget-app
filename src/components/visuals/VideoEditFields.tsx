"use client"

import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  VIDEO_CREDIT_MAX,
  VIDEO_DESCRIPTION_MAX,
  VIDEO_HEADLINE_MAX,
  linkHref,
  type VideoEditField,
  type VideoEditFields as VideoEditColumnsInput,
} from "@/lib/visual-requests"

const TEXTAREA_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:text-sm"

/** The video team's FOOTAGE TO EDIT folder on SharePoint, named in the footage-link hint. */
export const FOOTAGE_TO_EDIT_URL =
  "https://advancelocal.sharepoint.com/sites/Oregon/ORcontenthub/ordigops/Shared%20Documents/Video%20Clips%20for%20Social%20!!!!!!!!!!!!!!/FOOTAGE%20TO%20EDIT"

/** The form's working copy of the Video edit fields: strings for text, null for an unanswered yes/no. */
export interface VideoEditFormState {
  videoHeadline: string
  videoDescription: string
  videoShotByRequester: boolean | null
  videoCredit: string
  videoSourceUrl: string
  videoPermission: boolean
  videoWithStory: boolean | null
  videoEvergreen: boolean | null
  footageUrl: string
}

/** The starting state: blank, or a saved request's values for "Edit details". */
export function videoEditFormState(initial?: VideoEditColumnsInput | null): VideoEditFormState {
  return {
    videoHeadline: initial?.videoHeadline ?? "",
    videoDescription: initial?.videoDescription ?? "",
    videoShotByRequester: initial?.videoShotByRequester ?? null,
    videoCredit: initial?.videoCredit ?? "",
    videoSourceUrl: initial?.videoSourceUrl ?? "",
    videoPermission: initial?.videoPermission === true,
    videoWithStory: initial?.videoWithStory ?? null,
    videoEvergreen: initial?.videoEvergreen ?? null,
    footageUrl: initial?.footageUrl ?? "",
  }
}

/**
 * The fields to send: every column, trimmed, blanks as null. The "not shot by
 * me" answers are sent only for a No (null otherwise); the server clears them
 * on a Yes anyway (videoEditColumns()).
 */
export function videoEditBody(s: VideoEditFormState): Required<{ [K in keyof VideoEditColumnsInput]: VideoEditColumnsInput[K] }> {
  const text = (v: string) => v.trim() || null
  const notShot = s.videoShotByRequester === false
  return {
    videoHeadline: text(s.videoHeadline),
    videoDescription: text(s.videoDescription),
    videoShotByRequester: s.videoShotByRequester,
    videoCredit: notShot ? text(s.videoCredit) : null,
    videoSourceUrl: notShot ? text(s.videoSourceUrl) : null,
    videoPermission: notShot ? s.videoPermission : null,
    videoWithStory: s.videoWithStory,
    videoEvergreen: s.videoEvergreen,
    footageUrl: text(s.footageUrl),
  }
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  )
}

/** A required yes/no question as two radio buttons; unanswered until one is picked. */
function YesNo({
  name,
  legend,
  value,
  onChange,
  error,
}: {
  name: string
  legend: string
  value: boolean | null
  onChange: (value: boolean) => void
  error?: string
}) {
  const errorId = `${name}-error`
  return (
    <fieldset className="space-y-1.5" aria-describedby={error ? errorId : undefined}>
      <legend className="text-sm font-medium leading-none">{legend}</legend>
      <div className="flex items-center gap-4 pt-1">
        {([true, false] as const).map((option) => (
          <label key={String(option)} className="flex cursor-pointer items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={name}
              className="size-4 accent-primary"
              checked={value === option}
              onChange={() => onChange(option)}
            />
            {option ? "Yes" : "No"}
          </label>
        ))}
      </div>
      <FieldError id={errorId} message={error} />
    </fieldset>
  )
}

interface VideoEditFieldsProps {
  value: VideoEditFormState
  onChange: (patch: Partial<VideoEditFormState>) => void
  /** Problems to show inline, by field (from videoEditProblems), once the person has tried to submit. */
  errors: Map<VideoEditField, string>
  /** "Upload footage", on the filing form while uploads are on: shown after the folder link. */
  footageUpload?: React.ReactNode
}

/**
 * The Video edit fields in the request form (docs/video-edit-requests.md §2),
 * shown only when Type is Video edit. "Did you shoot the video?" No reveals
 * the credit, the online link and the written-permission checkbox.
 */
export function VideoEditFields({ value, onChange, errors, footageUpload }: VideoEditFieldsProps) {
  const folderHref = linkHref(FOOTAGE_TO_EDIT_URL)
  const footageError = errors.get("footageUrl") ?? errors.get("footage")

  return (
    <fieldset className="space-y-3 rounded-md border bg-muted/20 p-3">
      <legend className="px-1 text-sm font-medium">Video edit</legend>

      <div className="space-y-1.5">
        <Label htmlFor="vr-video-headline">Suggested headline</Label>
        <Input
          id="vr-video-headline"
          className="h-8"
          maxLength={VIDEO_HEADLINE_MAX}
          autoComplete="off"
          required
          aria-required
          value={value.videoHeadline}
          onChange={(e) => onChange({ videoHeadline: e.target.value })}
          aria-invalid={errors.has("videoHeadline")}
          aria-describedby="vr-video-headline-hint"
        />
        <p id="vr-video-headline-hint" className="text-xs text-muted-foreground">
          Used as the YouTube title, or as guidance if there&apos;s no story draft. Up to {VIDEO_HEADLINE_MAX} characters.
        </p>
        <FieldError id="vr-video-headline-error" message={errors.get("videoHeadline")} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="vr-video-description">Suggested description</Label>
        <textarea
          id="vr-video-description"
          className={TEXTAREA_CLASS}
          rows={3}
          maxLength={VIDEO_DESCRIPTION_MAX}
          autoComplete="off"
          required
          aria-required
          value={value.videoDescription}
          onChange={(e) => onChange({ videoDescription: e.target.value })}
          aria-invalid={errors.has("videoDescription")}
          aria-describedby="vr-video-description-hint"
        />
        <p id="vr-video-description-hint" className="text-xs text-muted-foreground">
          Used for YouTube, or as guidance if there&apos;s no story draft.
        </p>
        <FieldError id="vr-video-description-error" message={errors.get("videoDescription")} />
      </div>

      <YesNo
        name="vr-video-shot"
        legend="Did you shoot the video?"
        value={value.videoShotByRequester}
        onChange={(v) => onChange({ videoShotByRequester: v })}
        error={errors.get("videoShotByRequester")}
      />

      {value.videoShotByRequester === false && (
        <div className="space-y-3 border-l-2 pl-3">
          <div className="space-y-1.5">
            <Label htmlFor="vr-video-credit">Who should we credit?</Label>
            <Input
              id="vr-video-credit"
              className="h-8"
              maxLength={VIDEO_CREDIT_MAX}
              autoComplete="off"
              required
              aria-required
              value={value.videoCredit}
              onChange={(e) => onChange({ videoCredit: e.target.value })}
              aria-invalid={errors.has("videoCredit")}
              aria-describedby="vr-video-credit-hint"
            />
            <p id="vr-video-credit-hint" className="text-xs text-muted-foreground">
              A person or an organization.
            </p>
            <FieldError id="vr-video-credit-error" message={errors.get("videoCredit")} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="vr-video-source">Where is the video? (optional)</Label>
            <Input
              id="vr-video-source"
              type="url"
              inputMode="url"
              className="h-8"
              autoComplete="off"
              placeholder="https://"
              value={value.videoSourceUrl}
              onChange={(e) => onChange({ videoSourceUrl: e.target.value })}
              aria-invalid={errors.has("videoSourceUrl")}
              aria-describedby="vr-video-source-hint"
            />
            <p id="vr-video-source-hint" className="text-xs text-muted-foreground">
              If it&apos;s online (YouTube or Facebook, for example), paste the link and we&apos;ll download it.
            </p>
            <FieldError id="vr-video-source-error" message={errors.get("videoSourceUrl")} />
          </div>

          <div className="space-y-1">
            <div className="flex items-start gap-2">
              <Checkbox
                id="vr-video-permission"
                className="mt-0.5"
                checked={value.videoPermission}
                onCheckedChange={(v) => onChange({ videoPermission: v === true })}
                aria-invalid={errors.has("videoPermission")}
                aria-required
              />
              <Label htmlFor="vr-video-permission" className="text-sm font-normal leading-snug">
                We have written permission to use this video.
              </Label>
            </div>
            <FieldError id="vr-video-permission-error" message={errors.get("videoPermission")} />
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-6">
        <YesNo
          name="vr-video-with-story"
          legend="Publish with the story?"
          value={value.videoWithStory}
          onChange={(v) => onChange({ videoWithStory: v })}
          error={errors.get("videoWithStory")}
        />
        <YesNo
          name="vr-video-evergreen"
          legend="Evergreen?"
          value={value.videoEvergreen}
          onChange={(v) => onChange({ videoEvergreen: v })}
          error={errors.get("videoEvergreen")}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="vr-footage-url">Footage folder link</Label>
        <Input
          id="vr-footage-url"
          type="url"
          inputMode="url"
          className="h-8"
          autoComplete="off"
          placeholder="https://"
          value={value.footageUrl}
          onChange={(e) => onChange({ footageUrl: e.target.value })}
          aria-invalid={footageError !== undefined}
          aria-describedby="vr-footage-url-hint"
        />
        <p id="vr-footage-url-hint" className="text-xs text-muted-foreground">
          A OneDrive or SharePoint folder. You can use the{" "}
          {folderHref ? (
            <a href={folderHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
              FOOTAGE TO EDIT
            </a>
          ) : (
            "FOOTAGE TO EDIT"
          )}{" "}
          folder. Make sure the video team can open it.
        </p>
        <FieldError id="vr-footage-url-error" message={footageError} />
      </div>

      {footageUpload}
    </fieldset>
  )
}
