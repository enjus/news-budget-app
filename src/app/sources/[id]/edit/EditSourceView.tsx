"use client"

import Link from "next/link"
import { ChevronLeft } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { SourceForm } from "@/components/sources/SourceForm"
import { useSource } from "@/lib/hooks/useSources"

export function EditSourceView({ id }: { id: string }) {
  const { source, isLoading, error } = useSource(id)
  return (
    <div className="space-y-4">
      <Link href={`/sources/${id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="size-4" /> {source?.name ?? "Source"}
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">Edit source</h1>
      {error ? (
        <p className="text-sm text-muted-foreground">Couldn&apos;t load this source.</p>
      ) : isLoading || !source ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        // Keyed by id, not version: a background refetch after someone else's
        // save mustn't remount the form and drop what's being typed. A save
        // then hits the version check and says to reload.
        <SourceForm key={source.id} source={source} />
      )}
    </div>
  )
}
