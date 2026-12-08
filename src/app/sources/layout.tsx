import { sectionMetadata } from "@/lib/nav"

export const metadata = sectionMetadata("sources")

export default function SourcesLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
