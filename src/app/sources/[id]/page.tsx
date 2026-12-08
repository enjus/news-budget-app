import { SourceDetailView } from "./SourceDetailView"

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
      <SourceDetailView id={id} />
    </div>
  )
}
