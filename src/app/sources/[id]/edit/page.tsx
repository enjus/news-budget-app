import { EditSourceView } from "./EditSourceView"

export default async function EditSourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
      <EditSourceView id={id} />
    </div>
  )
}
