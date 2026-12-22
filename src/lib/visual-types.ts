export type VisualTypeValue = "PHOTO" | "GRAPHIC" | "MAP" | "VIDEO"

/**
 * Labels for PLANNED credits ("Add Visual"). VIDEO stays "Video" here: with
 * VIDEOS_ENABLED off, a VIDEO credit is how a story notes that video coverage
 * exists, which isn't an edit request.
 */
export const VISUAL_TYPE_LABELS: Record<VisualTypeValue, string> = {
  PHOTO: "Photo",
  GRAPHIC: "Graphic",
  MAP: "Map",
  VIDEO: "Video",
}

/**
 * Labels for requests (REQUESTED and later): the request form, the dashboard,
 * the request page, request rows on a story and every visual-request email.
 * A VIDEO request is a "Video edit": the footage exists and the video team
 * edits it; shooting video is a Photo request (docs/video-edit-requests.md §1).
 */
export const REQUEST_TYPE_LABELS: Record<VisualTypeValue, string> = {
  PHOTO: "Photo",
  GRAPHIC: "Graphic",
  MAP: "Map",
  VIDEO: "Video edit",
}

/**
 * The label for a visual's type: the credit label for a PLANNED row, the
 * request label otherwise. Pass no status for a request context with no row
 * yet (the request form, dashboard chips). Unknown types come back as given.
 */
export function visualTypeLabel(type: string, status?: string): string {
  const labels: Record<string, string> = status === "PLANNED" ? VISUAL_TYPE_LABELS : REQUEST_TYPE_LABELS
  return labels[type] ?? type
}
