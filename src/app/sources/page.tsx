import { Suspense } from "react"
import { SourcesView } from "./SourcesView"

// The shared newsroom contact book (issue #134). Open to every signed-in user;
// dark-launched behind SOURCES_ENABLED, which hides only the nav item.
export default function SourcesPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:py-8">
      <Suspense>
        <SourcesView />
      </Suspense>
    </div>
  )
}
