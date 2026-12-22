import * as React from "react"

import {
  clearSearchHighlights,
  scrollRangeIntoView,
  searchIn,
  type SearchOptions,
  type SearchResult,
  setSearchHighlights,
} from "./search"
import type { FileSearchState } from "./side-panel"

const NO_RESULT: SearchResult = { matches: [], truncated: false }

export function useFileInPageSearch(params: {
  tabId: string
  activeSearchPanel: boolean
  scrollerRef: React.RefObject<HTMLDivElement | null>
  contentRef: React.RefObject<HTMLDivElement | null>
  deps: readonly unknown[]
}): FileSearchState {
  const { tabId, activeSearchPanel, scrollerRef, contentRef, deps } = params
  const [query, setQueryState] = React.useState("")
  const [options, setOptions] = React.useState<SearchOptions>({ caseSensitive: false, regex: false })
  const [result, setResult] = React.useState<SearchResult>(NO_RESULT)
  const [currentMatch, setCurrentMatch] = React.useState(0)
  const searching = activeSearchPanel && query.length > 0

  const setQuery = React.useCallback((next: string) => {
    setQueryState(next)
    setCurrentMatch(0)
  }, [])

  React.useEffect(() => {
    const target = contentRef.current
    if (!searching || !target) {
      setResult(NO_RESULT)
      return
    }
    let frame = 0
    const run = () => {
      frame = 0
      const next = searchIn(target, query, options)
      setResult(next)
      setCurrentMatch((index) => Math.min(index, Math.max(0, next.matches.length - 1)))
    }
    run()
    const observer = new MutationObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(run)
    })
    observer.observe(target, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps tracks content/showRaw/showDiff transitions
  }, [searching, query, options, contentRef, ...deps])

  React.useEffect(() => {
    if (!searching) {
      clearSearchHighlights(tabId)
      return
    }
    const match = result.matches[currentMatch]
    setSearchHighlights(
      tabId,
      result.matches.map((entry) => entry.range),
      match?.range
    )
    if (match && scrollerRef.current) scrollRangeIntoView(scrollerRef.current, match.range)
  }, [searching, result, currentMatch, scrollerRef, tabId])

  React.useEffect(() => () => clearSearchHighlights(tabId), [tabId])

  return {
    query,
    setQuery,
    options,
    setOptions: (next) => {
      setOptions(next)
      setCurrentMatch(0)
    },
    result,
    current: currentMatch,
    pick: setCurrentMatch,
    step: (direction) => {
      const count = result.matches.length
      if (count > 0) setCurrentMatch((index) => (index + direction + count) % count)
    },
  }
}
