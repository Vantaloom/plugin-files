// 逐行差异的查看器：从旧版 packages/ui/src/components/diff-tab-viewer.tsx 原样搬来（2026-12-01 用户：「diff 就把之前
// vantaloom 的那个抄过来」）。只改了三处：去掉自带的表头（「改动」标签与文件标签的比较模式各有自己的表头）、
// 滚动条跟全局的细滚动条走、字号换成工作台的档位。虚拟滚动、折叠展开、并排、换行、改动块导航都是原样。

import * as React from "react"

import { cn } from "@vantaloom/ui/lib/utils"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "../i18n"

import {
  DiffLineRow,
  DiffSplitLineRow,
  FoldGuide,
} from "./diff-rows"
import {
  buildDisplayRows,
  buildSplitDisplayRows,
  getLanguageName,
  parseUnifiedDiff,
  useElementSize,
} from "./diff-model"
import {
  defaultLabels,
  diffLineKey,
  type DiffLineSide,
  type DiffLineType,
  type DiffTabViewerFile,
  type DiffTabViewerLabels,
  type DiffTabViewerLine,
  type DiffTabViewerNav,
  type DiffTabViewerProps,
  type DiffTabViewerView,
  type FoldState,
} from "./diff-types"

type ClippedSides = { old: boolean; new: boolean; maxCodeWidth: number }

// 行号栏 2.5rem + 代码左右内边距 px-3。
const CODE_GUTTER_PX = 64

function estimatedWrapLines(
  row: ReturnType<typeof buildDisplayRows>[number] | ReturnType<typeof buildSplitDisplayRows>[number],
  cols: number
) {
  const linesOf = (content?: string) =>
    content ? Math.max(1, Math.ceil(displayColumns(content) / cols)) : 1
  if (row.kind === "line") return linesOf(row.line.content)
  if (row.kind === "split-line") {
    return Math.max(linesOf(row.oldLine?.content), linesOf(row.newLine?.content))
  }
  return 1
}

// offsets[i] 是第 i 行顶边；找最后一个顶边不超过 y 的行。
function rowAt(offsets: number[], y: number) {
  let low = 0
  let high = offsets.length - 2
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid]! <= y) low = mid
    else high = mid - 1
  }
  return Math.max(0, low)
}

// 等宽字体里中日韩等宽字符占两格、制表符按 8 格算，用来估最长一行有多宽。
function displayColumns(text: string) {
  let columns = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    columns += char === "\t" ? 8 : code >= 0x2e80 ? 2 : 1
  }
  return columns
}

// 不换行时长行靠横向滚动看全；量出眼下可见的行里哪一侧还有被截在右边的，好在那一侧边缘画渐隐。
function measureClippedSides(body: HTMLElement): ClippedSides {
  const scrollLeft = body.scrollLeft
  const clipped = { old: false, new: false, maxCodeWidth: 0 }
  body
    .querySelectorAll<HTMLElement>('[data-slot="diff-tab-viewer-code"]')
    .forEach((cell) => {
      const code = cell.firstElementChild as HTMLElement | null
      if (!code) return
      const padding = parseFloat(getComputedStyle(cell).paddingLeft) * 2
      clipped.maxCodeWidth = Math.max(clipped.maxCodeWidth, code.offsetWidth)
      if (code.offsetWidth - scrollLeft > cell.clientWidth - padding + 0.5) {
        clipped[cell.dataset.side === "old" ? "old" : "new"] = true
      }
    })
  return clipped
}

function resetKeyOf(
  file: DiffTabViewerFile,
  diff: string | undefined,
  lines: DiffTabViewerLine[] | undefined
) {
  return `${file.path ?? file.name}-${diff ?? ""}-${lines?.length ?? 0}`
}

function DiffTabViewer({
  file,
  lines,
  diff,
  contextBefore = 4,
  contextAfter = 4,
  minFoldLines = 18,
  expandStep = 50,
  rowHeight = 22,
  wrap = false,
  onContentHeight,
  view,
  defaultView = "unified",
  navRef,
  navActive = true,
  onLineComment,
  commentedLines,
  labels: labelsProp,
  className,
  viewerClassName,
  style,
  ...props
}: DiffTabViewerProps) {
  const _t = useT(NS)
  const labels = React.useMemo(
    () => ({
      ...defaultLabels,
      additions: _t("changes.added"),
      deletions: _t("changes.removed"),
      actions: _t("changes.diffOptions"),
      unified: _t("changes.unified"),
      split: _t("changes.split"),
      foldedLines: (count: number) => _t("diff.unchangedLines", { count }),
      expandDown: _t("diff.expandBelow"),
      expandUp: _t("diff.expandAbove"),
      expandAll: _t("diff.expandAll"),
      empty: _t("diff.noChanges"),
      commentLine: _t("diff.annotateLine"),
      ...labelsProp,
    }),
    [_t, labelsProp]
  )
  const parsedLines = React.useMemo(
    () => lines ?? (diff ? parseUnifiedDiff(diff) : []),
    [diff, lines]
  )
  const [folds, setFolds] = React.useState<Record<string, FoldState>>({})
  const [scrollTop, setScrollTop] = React.useState(0)
  const [internalView] = React.useState<DiffTabViewerView>(defaultView)
  const [viewportRef, viewportSize] = useElementSize<HTMLDivElement>()
  // 渐隐贴着滚动条内侧：滚动条宽度按实测（叠加式或被隐藏时是 0），不写死。
  const [scrollbar, setScrollbar] = React.useState({ right: 0, bottom: 0 })
  const charProbeRef = React.useRef<HTMLSpanElement>(null)
  const [charWidth, setCharWidth] = React.useState(9.6)
  React.useLayoutEffect(() => {
    const width = charProbeRef.current?.getBoundingClientRect().width
    if (width) setCharWidth(width / 10)
  }, [parsedLines.length])
  const [clipped, setClipped] = React.useState<ClippedSides>({
    old: false,
    new: false,
    maxCodeWidth: 0,
  })
  // 字宽估算对回退字体里的宽字形会偏小；可见行实测到的最宽一行兜底，保证滚到头能看见行尾。
  const [measured, setMeasured] = React.useState({ key: "", width: 0 })
  const updateClipped = React.useCallback((body: HTMLElement | null, key: string) => {
    if (!body) return
    const next = measureClippedSides(body)
    setClipped((current) =>
      current.old === next.old && current.new === next.new ? current : next
    )
    setMeasured((current) => {
      const width =
        current.key === key
          ? Math.max(current.width, next.maxCodeWidth)
          : next.maxCodeWidth
      return current.key === key && current.width === width
        ? current
        : { key, width }
    })
  }, [])
  const language = getLanguageName(file)
  const currentView = view ?? internalView
  const diffStats = React.useMemo(
    () =>
      parsedLines.reduce(
        (stats, row) => ({
          additions: stats.additions + (row.type === "insert" ? 1 : 0),
          deletions: stats.deletions + (row.type === "delete" ? 1 : 0),
          maxLineLength: Math.max(stats.maxLineLength, displayColumns(row.content)),
        }),
        {
          additions: 0,
          deletions: 0,
          maxLineLength: 0,
        }
      ),
    [parsedLines]
  )
  const displayRows = React.useMemo(
    () =>
      buildDisplayRows({
        rows: parsedLines,
        folds,
        contextBefore,
        contextAfter,
        minFoldLines,
      }),
    [contextAfter, contextBefore, folds, minFoldLines, parsedLines]
  )
  const splitRows = React.useMemo(
    () => buildSplitDisplayRows(displayRows),
    [displayRows]
  )
  const renderRows = currentView === "split" ? splitRows : displayRows
  // 换行时每行占几行先按字宽估，渲染后用实测的行数校正（回退字体、制表符会让估算偏差）。
  const wrapCodeWidth =
    (currentView === "split" ? viewportSize.width / 2 : viewportSize.width) -
    CODE_GUTTER_PX
  const wrapCols = Math.max(8, Math.floor(wrapCodeWidth / charWidth))
  const [measuredLines, setMeasuredLines] = React.useState<{
    key: string
    lines: Record<string, number>
  }>({ key: "", lines: {} })
  const wrapKey = `${resetKeyOf(file, diff, lines)}-${currentView}-${wrapCols}`
  const wrapLines = measuredLines.key === wrapKey ? measuredLines.lines : undefined
  const rowOffsets = React.useMemo(() => {
    const offsets = [0]
    for (const row of renderRows) {
      const count = wrap
        ? (wrapLines?.[row.id] ?? estimatedWrapLines(row, wrapCols))
        : 1
      offsets.push(offsets[offsets.length - 1]! + count * rowHeight)
    }
    return offsets
  }, [renderRows, rowHeight, wrap, wrapCols, wrapLines])
  const totalHeight = rowOffsets[rowOffsets.length - 1]!
  React.useLayoutEffect(() => {
    const body = viewportRef.current
    if (!body) return
    const right = body.offsetWidth - body.clientWidth
    const bottom = body.offsetHeight - body.clientHeight
    setScrollbar((current) =>
      current.right === right && current.bottom === bottom
        ? current
        : { right, bottom }
    )
  }, [viewportRef, viewportSize.width, viewportSize.height, totalHeight, wrap])
  const overscan = 12
  const visibleStart = Math.max(0, rowAt(rowOffsets, scrollTop) - overscan)
  const visibleEnd = Math.min(
    renderRows.length,
    rowAt(rowOffsets, scrollTop + viewportSize.height) + 1 + overscan
  )
  const visibleRows = renderRows.slice(visibleStart, visibleEnd)
  const unifiedViewportWidth = Math.max(viewportSize.width, 1)
  // 行号栏 2.5rem + 代码左右内边距 + 并排中线，按实测字宽算到最长一行刚好露全为止。
  const resetKey = resetKeyOf(file, diff, lines)
  const measuredCodeWidth = measured.key === resetKey ? measured.width : 0
  const codeLineWidth =
    Math.max(diffStats.maxLineLength * charWidth, measuredCodeWidth) + 72
  const unifiedScrollWidth = codeLineWidth
  const splitViewportWidth = Math.max(viewportSize.width, 1)
  const splitSideContentWidth = codeLineWidth
  const splitScrollWidth = Math.max(
    splitViewportWidth,
    splitViewportWidth / 2 + splitSideContentWidth
  )
  React.useLayoutEffect(() => {
    updateClipped(viewportRef.current, resetKey)
  }, [
    resetKey,
    updateClipped,
    viewportRef,
    visibleStart,
    visibleEnd,
    viewportSize.width,
    currentView,
    parsedLines,
  ])


  React.useLayoutEffect(() => {
    const body = viewportRef.current
    if (!wrap || !body) return
    const found: Record<string, number> = {}
    body
      .querySelectorAll<HTMLElement>("[data-row-id]")
      .forEach((rowElement) => {
        let count = 1
        rowElement
          .querySelectorAll<HTMLElement>('[data-slot="diff-tab-viewer-code-text"]')
          .forEach((text) => {
            count = Math.max(count, Math.round(text.offsetHeight / rowHeight))
          })
        found[rowElement.dataset.rowId!] = count
      })
    setMeasuredLines((current) => {
      const base = current.key === wrapKey ? current.lines : {}
      const changed = Object.entries(found).some(([id, count]) => base[id] !== count)
      return changed ? { key: wrapKey, lines: { ...base, ...found } } : current
    })
    // 宽度微调（列数不变）或展开折叠（可见区间不变）也会改变实际折行，一并重测。
  }, [wrap, wrapKey, rowHeight, viewportRef, visibleStart, visibleEnd, viewportSize.width, renderRows])

  const onContentHeightRef = React.useRef(onContentHeight)
  React.useLayoutEffect(() => {
    onContentHeightRef.current = onContentHeight
  })
  React.useEffect(() => {
    onContentHeightRef.current?.(totalHeight)
  }, [totalHeight])

  // 改动块：连续的增删行算一块，记下每块的首尾行。
  const changeBlocks = React.useMemo(() => {
    const blocks: Array<{ start: number; end: number }> = []
    renderRows.forEach((row, index) => {
      const changed =
        row.kind === "line"
          ? row.line.type !== "context"
          : row.kind === "split-line"
            ? row.oldLine?.type !== "context"
            : false
      if (!changed) return
      const last = blocks[blocks.length - 1]
      if (last && last.end === index) last.end = index + 1
      else blocks.push({ start: index, end: index + 1 })
    })
    return blocks
  }, [renderRows])
  const [navBlock, setNavBlock] = React.useState<number | null>(null)
  // 上次跳到的块和那时滚到的位置；用户自己滚动过就按眼下位置重新找。
  const navCursor = React.useRef<{ block: number; top: number } | null>(null)
  const navState = React.useRef({ changeBlocks, rowOffsets, rowHeight })
  React.useLayoutEffect(() => {
    navState.current = { changeBlocks, rowOffsets, rowHeight }
  })
  React.useImperativeHandle(
    navRef,
    (): DiffTabViewerNav => ({
      step(direction, from) {
        const body = viewportRef.current
        const { changeBlocks: blocks, rowOffsets: offsets, rowHeight: height } =
          navState.current
        if (!body || blocks.length === 0) return null
        const cursor = navCursor.current
        const onCursor =
          cursor !== null && Math.abs(body.scrollTop - cursor.top) < 2
        let target: number
        if (from === "start") target = 0
        else if (from === "end") target = blocks.length - 1
        else if (onCursor) target = cursor.block + direction
        else if (direction === 1) {
          target = blocks.findIndex(
            (block) => offsets[block.start]! >= body.scrollTop
          )
          if (target === -1) return null
        } else {
          target = -1
          blocks.forEach((block, index) => {
            if (offsets[block.start]! < body.scrollTop) target = index
          })
        }
        const block = blocks[target]
        if (!block) return null
        // 块上面留两行上下文，看得出它接在哪里。
        const top = Math.max(
          0,
          Math.min(
            offsets[block.start]! - height * 2,
            body.scrollHeight - body.clientHeight
          )
        )
        body.scrollTop = top
        navCursor.current = { block: target, top: body.scrollTop }
        setNavBlock(target)
        return offsets[block.start]! - body.scrollTop
      },
    }),
    [viewportRef]
  )

  React.useEffect(() => {
    setFolds({})
    setScrollTop(0)
    setNavBlock(null)
    navCursor.current = null
  }, [resetKey])

  function expandFold(foldId: string, direction: "down" | "up" | "all") {
    setFolds((current) => {
      const fold = current[foldId] ?? { revealTop: 0, revealBottom: 0 }

      if (direction === "all") {
        return {
          ...current,
          [foldId]: {
            revealTop: Number.MAX_SAFE_INTEGER,
            revealBottom: 0,
          },
        }
      }

      return {
        ...current,
        [foldId]: {
          revealTop:
            direction === "down"
              ? fold.revealTop + expandStep
              : fold.revealTop,
          revealBottom:
            direction === "up"
              ? fold.revealBottom + expandStep
              : fold.revealBottom,
        },
      }
    })
  }

  return (
    <div
      data-slot="diff-tab-viewer"
      data-view={currentView}
      className={cn(
        "relative grid min-h-0 w-full min-w-0 grid-rows-[minmax(0,1fr)] overflow-hidden",
        className
      )}
      style={style}
      {...props}
    >
      {parsedLines.length === 0 ? (
        <div className="grid min-h-0 place-items-center p-6 text-body text-muted-foreground">
          {labels.empty}
        </div>
      ) : (
        <div className="relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]">
        <div
          ref={viewportRef}
          data-slot="diff-tab-viewer-body"
          className={cn(
            "min-h-0 min-w-0 overflow-auto bg-background font-mono",
            viewerClassName
          )}
          style={
            {
              "--vtl-diff-scroll-left": "0px",
            } as React.CSSProperties
          }
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop)
            event.currentTarget.style.setProperty(
              "--vtl-diff-scroll-left",
              `${event.currentTarget.scrollLeft}px`
            )
            updateClipped(event.currentTarget, resetKey)
          }}
        >
          <div
            data-slot="diff-tab-viewer-scroll-width"
            className="relative min-h-full"
            style={{
              height: totalHeight,
              width: wrap
                ? "100%"
                : currentView === "split"
                  ? splitScrollWidth
                  : unifiedScrollWidth,
              minWidth: "100%",
            }}
          >
            <span
              ref={charProbeRef}
              aria-hidden
              className="invisible absolute top-0 left-0 font-mono text-label whitespace-pre"
            >
              0000000000
            </span>
            {navActive && navBlock !== null && changeBlocks[navBlock] ? (
              <span
                aria-hidden
                data-slot="diff-tab-viewer-nav-mark"
                className="pointer-events-none absolute inset-x-0 z-10 rounded-sm ring-1 ring-primary/70 ring-inset"
                style={{
                  top: rowOffsets[changeBlocks[navBlock]!.start],
                  height:
                    rowOffsets[changeBlocks[navBlock]!.end]! -
                    rowOffsets[changeBlocks[navBlock]!.start]!,
                }}
              />
            ) : null}
            {visibleRows.map((row, index) => {
              const rowIndex = visibleStart + index
              const style = {
                height: rowOffsets[rowIndex + 1]! - rowOffsets[rowIndex]!,
                lineHeight: `${rowHeight}px`,
                transform: `translateY(${rowOffsets[rowIndex]}px)`,
              }

              if (row.kind === "line") {
                return (
                  <DiffLineRow
                    key={row.id}
                    rowId={row.id}
                    row={row.line}
                    language={language}
                    style={style}
                    viewportWidth={unifiedViewportWidth}
                    wrap={wrap}
                    onLineComment={onLineComment}
                    commentedLines={commentedLines}
                    commentLabel={labels.commentLine}
                  />
                )
              }

              if (row.kind === "split-line") {
                return (
                  <DiffSplitLineRow
                    key={row.id}
                    rowId={row.id}
                    row={row}
                    language={language}
                    style={style}
                    viewportWidth={splitViewportWidth}
                    wrap={wrap}
                    onLineComment={onLineComment}
                    commentedLines={commentedLines}
                    commentLabel={labels.commentLine}
                  />
                )
              }

              return (
                <FoldGuide
                  key={row.id}
                  row={row}
                  labels={labels}
                  style={style}
                  viewportWidth={
                    currentView === "split" ? splitViewportWidth : undefined
                  }
                  onExpand={(direction) => expandFold(row.foldId, direction)}
                />
              )
            })}
          </div>
        </div>
        {clipped.old && !wrap && currentView === "split" ? (
          <span
            aria-hidden
            data-slot="diff-tab-viewer-clip-fade"
            className="pointer-events-none absolute top-0 right-1/2 w-8 bg-gradient-to-r from-transparent to-background"
            style={{ bottom: scrollbar.bottom }}
          />
        ) : null}
        {/* 框高有上限：下面还有内容时底边渐隐，免得折到下一行的半句看着像被截断。 */}
        {scrollTop + viewportSize.height < totalHeight - 1 && viewportSize.height > 0 ? (
          <span
            aria-hidden
            data-slot="diff-tab-viewer-more-below"
            className="pointer-events-none absolute left-10 h-6 bg-gradient-to-b from-transparent to-background"
            style={{ right: scrollbar.right, bottom: scrollbar.bottom }}
          />
        ) : null}
        {clipped.new && !wrap ? (
          <span
            aria-hidden
            data-slot="diff-tab-viewer-clip-fade"
            className="pointer-events-none absolute top-0 w-8 bg-gradient-to-r from-transparent to-background"
            style={{ right: scrollbar.right, bottom: scrollbar.bottom }}
          />
        ) : null}
        </div>
      )}

    </div>
  )
}

export {
  DiffTabViewer,
  diffLineKey,
  parseUnifiedDiff,
  type DiffLineSide,
  type DiffLineType,
  type DiffTabViewerFile,
  type DiffTabViewerLabels,
  type DiffTabViewerLine,
  type DiffTabViewerNav,
  type DiffTabViewerProps,
  type DiffTabViewerView,
}
