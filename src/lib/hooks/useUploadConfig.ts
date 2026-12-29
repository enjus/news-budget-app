import useSWR from "swr"
import type { PublicUploadConfig } from "@/lib/visual-uploads"

/**
 * Whether footage uploads are on, and their limits (GET
 * /api/visuals/uploads/config). A server setting, so it can change with a
 * restart: read fresh per page, not baked into the bundle. `config` is
 * undefined while loading and on error, so callers treat that as "off".
 */
export function useUploadConfig(enabled = true) {
  const { data, isLoading, error } = useSWR<PublicUploadConfig>(enabled ? "/api/visuals/uploads/config" : null, {
    revalidateOnFocus: false,
  })
  return { config: data, uploadsEnabled: data?.enabled === true, isLoading, error }
}
