"use client"

import { useSession } from "next-auth/react"
import { useLinks } from "@/lib/hooks/useLinks"
import { useAnnouncements } from "@/lib/hooks/useAnnouncements"
import { hasAdminAccess } from "@/lib/utils"
import { LinksView } from "./LinksView"
import { HomepageRail } from "./HomepageRail"

export function LinksWrapper() {
  const { data: session } = useSession()
  const { categories, hasData, isLoading, error, mutate } = useLinks()
  const ann = useAnnouncements()

  // A wrapping row: side by side above ~870px of content width, the rail
  // below the link cards under that (issue #92). The rail comes after the
  // links in the DOM, so tab and screen-reader order match what's on screen.
  return (
    <div className="mx-auto flex max-w-7xl flex-wrap items-start gap-x-6 gap-y-8 px-4 py-8">
      <LinksView
        categories={categories}
        isLoading={isLoading}
        // SWR keeps the last error alongside cached data; only treat it as a
        // failure when there's nothing loaded to show.
        loadFailed={!!error && !hasData}
        isAdmin={!!session && hasAdminAccess(session.user.appRole)}
        mutate={mutate}
        announcements={ann.announcements}
        recentlyEnded={ann.recentlyEnded}
        announcementsState={ann.hasData ? "ready" : ann.error ? "failed" : "loading"}
        mutateAnnouncements={ann.mutate}
      />
      <HomepageRail />
    </div>
  )
}
