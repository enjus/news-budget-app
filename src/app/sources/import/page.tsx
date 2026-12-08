import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { canAdministerSources } from "@/lib/sources"
import { SourceImportView } from "./SourceImportView"

// vCard import: Admin and Leadership only (the API enforces it too).
export default async function SourceImportPage() {
  const session = await getServerSession(authOptions)
  if (!session || !canAdministerSources(session.user.appRole)) redirect("/sources")
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:py-8">
      <SourceImportView />
    </div>
  )
}
