"use client"

import { useState } from "react"
import { toast } from "sonner"
import { formatBudgetLineCopy, type BudgetLineCopySource } from "@/lib/utils"

/** Copies a story's formatted budget line; `copied` is true for two seconds after. */
export function useCopyBudgetLine() {
  const [copied, setCopied] = useState(false)

  async function copy(story: BudgetLineCopySource) {
    try {
      // navigator.clipboard is undefined outside a secure context, hence try/catch.
      await navigator.clipboard.writeText(formatBudgetLineCopy(story))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Couldn't copy the budget line")
    }
  }

  return { copied, copy }
}
