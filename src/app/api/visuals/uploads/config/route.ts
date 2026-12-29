// What the client needs to know about footage uploads (docs/video-edit-requests.md
// §5): on or off, the limits and the chunk size. No paths or disk figures.
// Under the tus route's folder, so it's outside the auth proxy too and checks
// the session itself.
import { NextRequest, NextResponse } from "next/server"
import { checkReadLimit } from "@/lib/api-helpers"
import { publicUploadConfig } from "@/lib/visual-uploads"
import { uploadRouteSession, uploadSettings } from "@/lib/visual-uploads-server"

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const auth = await uploadRouteSession(req)
    if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const limited = checkReadLimit(auth.session.user.id)
    if (limited) return limited
    const settings = await uploadSettings()
    return NextResponse.json(publicUploadConfig(settings.config, settings.enabled), {
      headers: { "Cache-Control": "no-store" },
    })
  } catch (error) {
    console.error("GET /api/visuals/uploads/config error:", error)
    return NextResponse.json({ error: "Failed to read the upload settings" }, { status: 500 })
  }
}
