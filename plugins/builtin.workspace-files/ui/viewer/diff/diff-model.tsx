import * as React from "react"

import type {
  DiffDisplayRow,
  DiffSplitDisplayRow,
  DiffTabViewerFile,
  DiffTabViewerLine,
  FoldState,
} from "./diff-types"

export function parseUnifiedDiff(diff: string): DiffTabViewerLine[] {
  const rows: DiffTabViewerLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false

  for (const rawLine of diff.split("\n")) {
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine)

    if (hunkMatch) {
      oldLine = Number(hunkMatch[1])
      newLine = Number(hunkMatch[2])
      inHunk = true
      continue
    }

    if (!inHunk) {
      continue
    }

    if (rawLine.startsWith("\\ No newline")) {
      continue
    }

    const marker = rawLine[0]
    const content = rawLine.slice(1)

    if (marker === "+") {
      rows.push({
        type: "insert",
        content,
        newLineNumber: newLine,
      })
      newLine += 1
      continue
    }

    if (marker === "-") {
      rows.push({
        type: "delete",
        content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      })
      oldLine += 1
      continue
    }

    rows.push({
      type: "context",
      content: marker === " " ? content : rawLine,
      oldLineNumber: oldLine,
      newLineNumber: newLine,
    })
    oldLine += 1
    newLine += 1
  }

  return rows
}

export function getLanguageName(file: DiffTabViewerFile) {
  const extension = /\.([^.\\/]+)$/.exec(file.name || file.path || "")

  return (file.language ?? extension?.[1] ?? "text").toLowerCase()
}

function createFoldId(startIndex: number, endIndex: number) {
  return `${startIndex}-${endIndex}`
}

export function buildDisplayRows({
  rows,
  folds,
  contextBefore,
  contextAfter,
  minFoldLines,
}: {
  rows: DiffTabViewerLine[]
  folds: Record<string, FoldState>
  contextBefore: number
  contextAfter: number
  minFoldLines: number
}): DiffDisplayRow[] {
  const displayRows: DiffDisplayRow[] = []
  let index = 0
  let previousLine: DiffTabViewerLine | undefined

  // 后端对大文件的 diff 是切成多个 hunk 下发的：hunk 之间跳过的行在 rows 里根本
  // 不存在，光看数组下标是连续的。不显式补一条「已折叠 N 行」，两段相隔几百行的
  // 改动会被画成紧挨着的。行号是现成的，跳变即 hunk 边界。
  function skippedBefore(next: DiffTabViewerLine): number {
    if (!previousLine) {
      return 0
    }
    const previousOld = previousLine.oldLineNumber
    if (previousOld !== undefined && next.oldLineNumber !== undefined) {
      const advance = previousLine.type === "insert" ? 0 : 1
      return Math.max(0, next.oldLineNumber - previousOld - advance)
    }
    const previousNew = previousLine.newLineNumber
    if (previousNew !== undefined && next.newLineNumber !== undefined) {
      const advance = previousLine.type === "delete" ? 0 : 1
      return Math.max(0, next.newLineNumber - previousNew - advance)
    }
    return 0
  }

  function pushLine(line: DiffTabViewerLine, rowIndex: number) {
    const skipped = skippedBefore(line)
    if (skipped > 0) {
      displayRows.push({
        kind: "fold-count",
        id: `hunk-gap-${rowIndex}-${skipped}`,
        foldId: `hunk-gap-${rowIndex}`,
        hiddenCount: skipped,
      })
    }
    previousLine = line
    displayRows.push({
      kind: "line",
      id: `line-${rowIndex}-${line.type}`,
      line,
    })
  }

  while (index < rows.length) {
    const row = rows[index]

    if (row?.type !== "context") {
      if (row) {
        pushLine(row, index)
      }
      index += 1
      continue
    }

    const start = index

    while (index < rows.length && rows[index]?.type === "context") {
      index += 1
    }

    const end = index
    const count = end - start

    if (count <= contextBefore + contextAfter + minFoldLines) {
      for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
        pushLine(rows[lineIndex]!, lineIndex)
      }
      continue
    }

    const foldId = createFoldId(start, end)
    const fold = folds[foldId] ?? { revealTop: 0, revealBottom: 0 }
    const topCount = Math.min(contextBefore + fold.revealTop, count)
    const bottomCount = Math.min(contextAfter + fold.revealBottom, count - topCount)
    const hiddenStart = start + topCount
    const hiddenEnd = end - bottomCount
    const hiddenCount = hiddenEnd - hiddenStart

    if (hiddenCount <= 0) {
      for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
        pushLine(rows[lineIndex]!, lineIndex)
      }
      continue
    }

    for (let lineIndex = start; lineIndex < hiddenStart; lineIndex += 1) {
      pushLine(rows[lineIndex]!, lineIndex)
    }

    displayRows.push({
      kind: "fold-action",
      id: `fold-${foldId}-down-${hiddenCount}`,
      foldId,
      direction: "down",
      hiddenCount,
    })

    displayRows.push({
      kind: "fold-count",
      id: `fold-${foldId}-count-${hiddenCount}`,
      foldId,
      hiddenCount,
    })

    displayRows.push({
      kind: "fold-action",
      id: `fold-${foldId}-up-${hiddenCount}`,
      foldId,
      direction: "up",
      hiddenCount,
    })

    // 折起来的行已经由上面三行交代过了：把「上一行」记成被折叠段的最后一行，否则下一行的行号跳变
    // 会被 skippedBefore 当成 hunk 之间的空隙，再补一条同样的「还有 N 行没变」（旧版原件也有这个毛病）。
    previousLine = rows[hiddenEnd - 1]

    for (let lineIndex = hiddenEnd; lineIndex < end; lineIndex += 1) {
      pushLine(rows[lineIndex]!, lineIndex)
    }
  }

  return displayRows
}

export function buildSplitDisplayRows(rows: DiffDisplayRow[]): DiffSplitDisplayRow[] {
  const displayRows: DiffSplitDisplayRow[] = []
  let index = 0

  while (index < rows.length) {
    const row = rows[index]

    if (!row) {
      break
    }

    if (row.kind !== "line") {
      displayRows.push(row)
      index += 1
      continue
    }

    if (row.line.type === "context") {
      displayRows.push({
        kind: "split-line",
        id: `split-${row.id}`,
        oldLine: row.line,
        newLine: row.line,
      })
      index += 1
      continue
    }

    const changedRows: DiffTabViewerLine[] = []

    while (rows[index]?.kind === "line") {
      const currentRow = rows[index] as Extract<DiffDisplayRow, { kind: "line" }>

      if (currentRow.line.type === "context") {
        break
      }

      changedRows.push(currentRow.line)
      index += 1
    }

    const deletedRows = changedRows.filter((line) => line.type === "delete")
    const insertedRows = changedRows.filter((line) => line.type === "insert")
    const maxLength = Math.max(deletedRows.length, insertedRows.length)

    for (let rowIndex = 0; rowIndex < maxLength; rowIndex += 1) {
      const oldLine = deletedRows[rowIndex]
      const newLine = insertedRows[rowIndex]

      displayRows.push({
        kind: "split-line",
        id: `split-change-${displayRows.length}-${oldLine?.oldLineNumber ?? "empty"}-${newLine?.newLineNumber ?? "empty"}`,
        oldLine,
        newLine,
        oldBlankType: oldLine ? undefined : "insert",
        newBlankType: newLine ? undefined : "delete",
      })
    }
  }

  return displayRows
}

export function formatLineNumber(value?: number) {
  return value === undefined ? "" : String(value)
}

export function tokenizeCodeLine(line: string, language: string) {
  if (!line) {
    return [{ text: " ", type: "plain" }]
  }

  const keywordPattern =
    language === "css"
      ? "\\b(?:align-items|background|border|className|color|display|font|gap|grid|height|justify-content|margin|padding|position|width)\\b"
      : "\\b(?:as|async|await|const|export|false|from|function|if|import|in|let|new|null|return|string|true|type|undefined)\\b"
  const tokenPattern = new RegExp(
    `("(?:(?:\\\\.)|[^"\\\\])*"|'(?:(?:\\\\.)|[^'\\\\])*'|\\\`(?:(?:\\\\.)|[^\\\`\\\\])*\\\`|//.*|${keywordPattern}|\\b\\d+(?:\\.\\d+)?\\b|[{}()[\\].,;:<>/=+\\-*])`,
    "g"
  )
  const tokens: Array<{ text: string; type: string }> = []
  let lastIndex = 0

  for (const match of line.matchAll(tokenPattern)) {
    const token = match[0]
    const index = match.index ?? 0

    if (index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, index), type: "plain" })
    }

    if (token.startsWith("//")) {
      tokens.push({ text: token, type: "comment" })
    } else if (/^["'`]/.test(token)) {
      tokens.push({ text: token, type: "string" })
    } else if (/^\d/.test(token)) {
      tokens.push({ text: token, type: "number" })
    } else if (/^[{}()[\].,;:<>/=+\-*]$/.test(token)) {
      tokens.push({ text: token, type: "punctuation" })
    } else {
      tokens.push({ text: token, type: "keyword" })
    }

    lastIndex = index + token.length
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), type: "plain" })
  }

  return tokens
}

export function useElementSize<T extends HTMLElement>() {
  const ref = React.useRef<T>(null)
  const [size, setSize] = React.useState({ height: 0, width: 0 })

  React.useEffect(() => {
    const element = ref.current

    if (!element) {
      return
    }

    const observedElement = element

    function updateSize() {
      setSize({
        height: observedElement.getBoundingClientRect().height,
        width: observedElement.clientWidth,
      })
    }

    updateSize()

    const observer = new ResizeObserver(updateSize)

    observer.observe(observedElement)

    return () => observer.disconnect()
  }, [])

  return [ref, size] as const
}
