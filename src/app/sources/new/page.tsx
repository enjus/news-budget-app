import Link from "next/link"
import { ChevronLeft } from "lucide-react"
import { SourceForm } from "@/components/sources/SourceForm"

export default function NewSourcePage() {
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-6 sm:py-8">
      <Link href="/sources" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" /> Sources
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">New source</h1>
      <SourceForm />
    </div>
  )
}
