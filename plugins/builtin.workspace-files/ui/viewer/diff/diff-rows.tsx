import { ChevronDownIcon, ChevronUpIcon, PlusIcon } from "lucide-react"
import * as React from "react"

import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"

import { formatLineNumber, tokenizeCodeLine } from "./diff-model"
import { diffLineKey } from "./diff-types"
import type {
  DiffDisplayRow,
  DiffLineSide,
  DiffLineType,
  DiffSplitDisplayRow,
  DiffTabViewerLabels,
  DiffTabViewerLine,
} from "./diff-types"

function HighlightedLine({
  line,
  language,
}: {
  line: string
  language: string
}) {
  const tokens = React.useMemo(
    () => tokenizeCodeLine(line, language),
    [language, line]
  )

  return (
    <>
      {tokens.map((token, index) => (
        <span
          key={`${token.text}-${index}`}
          className={cn(
            token.type === "comment" && "text-[var(--vtl-diff-comment)] italic",
            token.type === "keyword" && "text-[var(--vtl-diff-keyword)]",
            token.type === "string" && "text-[var(--vtl-diff-string)]",
            token.type === "number" && "text-[var(--vtl-diff-number)]",
            token.type === "punctuation" && "text-[var(--vtl-diff-punctuation)]"
          )}
        >
          {token.text}
        </span>
      ))}
    </>
  )
}

export type DiffLineCommentProps = {
  onLineComment?: (line: DiffTabViewerLine, side: DiffLineSide) => void
  commentedLines?: ReadonlySet<string>
  commentLabel?: string
}

// 行号一栏：给了 onLineComment 就是个按钮，悬停时左边出个加号，批注过的行常亮一个点。
function Gutter({
  row,
  side,
  lineNumber,
  onLineComment,
  commentedLines,
  commentLabel,
}: DiffLineCommentProps & {
  row: DiffTabViewerLine
  side: DiffLineSide
  lineNumber?: number
}) {
  const className = cn(
    "select-none bg-inherit px-2 text-right text-[var(--vtl-diff-gutter-fg)]",
    row.type === "insert" && "text-[var(--vtl-diff-insert-fg)]",
    row.type === "delete" && "text-[var(--vtl-diff-delete-fg)]"
  )
  if (!onLineComment || lineNumber === undefined) {
    return <span className={className}>{formatLineNumber(lineNumber)}</span>
  }
  const commented = commentedLines?.has(diffLineKey(side, lineNumber)) ?? false
  return (
    <Hint label={commentLabel} side="left">
      <button
        type="button"
        data-slot="diff-tab-viewer-comment"
        aria-label={`${commentLabel ?? ""} ${lineNumber}`.trim()}
        onClick={() => onLineComment(row, side)}
        className={cn(className, "group/gutter relative cursor-pointer outline-none hover:text-foreground focus-visible:text-foreground")}
      >
        <span
          aria-hidden
          className={cn(
            "absolute top-1/2 left-1 flex size-3.5 -translate-y-1/2 items-center justify-center rounded-sm bg-primary text-primary-foreground opacity-0 transition-opacity group-hover/line:opacity-100 group-focus-visible/gutter:opacity-100",
            commented && "size-1.5 rounded-full opacity-100 group-hover/line:size-3.5 group-hover/line:rounded-sm"
          )}
        >
          <PlusIcon className={cn("size-3", commented && "hidden group-hover/line:block")} />
        </span>
        {formatLineNumber(lineNumber)}
      </button>
    </Hint>
  )
}

// 换行时按字符断开（与宿主按字宽估行数的算法一致），不换行时整行一条、跟着横向滚动平移。
function CodeText({
  line,
  language,
  wrap,
}: {
  line: string
  language: string
  wrap?: boolean
}) {
  if (wrap) {
    return (
      <span
        data-slot="diff-tab-viewer-code-text"
        className="block whitespace-pre-wrap break-all"
      >
        <HighlightedLine line={line} language={language} />
      </span>
    )
  }
  return (
    <span
      data-slot="diff-tab-viewer-code-text"
      className="inline-block whitespace-pre will-change-transform"
      style={{
        transform: "translateX(calc(var(--vtl-diff-scroll-left,0px) * -1))",
      }}
    >
      <HighlightedLine line={line} language={language} />
    </span>
  )
}

function DiffLineCell({
  row,
  language,
  side,
  blankType,
  wrap,
  ...comment
}: DiffLineCommentProps & {
  row?: DiffTabViewerLine
  language: string
  side: "old" | "new"
  blankType?: DiffLineType
  wrap?: boolean
}) {
  if (!row) {
    return (
      <div
        className={cn(
          "relative grid grid-cols-[2.5rem_minmax(0,1fr)] items-stretch overflow-hidden bg-[var(--vtl-diff-empty-bg)]",
          side === "old" && "border-r",
          blankType && "bg-[image:var(--vtl-diff-empty-hatch)]"
        )}
      >
        {blankType && (
          <span
            className={cn(
              "absolute inset-y-0 left-0 w-1",
              blankType === "insert" && "bg-[var(--vtl-diff-insert-fg)]",
              blankType === "delete" && "bg-[var(--vtl-diff-delete-fg)]"
            )}
          />
        )}
        <span />
        <span />
      </div>
    )
  }

  const lineNumber =
    side === "old"
      ? row.type === "insert"
        ? undefined
        : row.oldLineNumber
      : row.type === "delete"
        ? undefined
        : row.newLineNumber

  return (
    <div
      className={cn(
        "group/line relative grid grid-cols-[2.5rem_minmax(0,1fr)] items-stretch overflow-hidden",
        side === "old" && "border-r",
        row.type === "insert" && "bg-[var(--vtl-diff-insert-bg)]",
        row.type === "delete" && "bg-[var(--vtl-diff-delete-bg)]"
      )}
    >
      {row.type !== "context" && (
        <span
          className={cn(
            "absolute inset-y-0 left-0 w-1",
            row.type === "insert" && "bg-[var(--vtl-diff-insert-fg)]",
            row.type === "delete" && "bg-[var(--vtl-diff-delete-fg)]"
          )}
        />
      )}
      <Gutter row={row} side={side} lineNumber={lineNumber} {...comment} />
      <span
        data-slot="diff-tab-viewer-code"
        data-side={side}
        className="overflow-hidden px-3 text-[var(--vtl-diff-code-fg)]"
      >
        <CodeText line={row.content} language={language} wrap={wrap} />
      </span>
    </div>
  )
}

export function DiffLineRow({
  row,
  rowId,
  language,
  style,
  viewportWidth,
  wrap,
  ...comment
}: DiffLineCommentProps & {
  row: DiffTabViewerLine
  rowId?: string
  language: string
  style: React.CSSProperties
  viewportWidth: number
  wrap?: boolean
}) {
  return (
    <div
      data-slot="diff-tab-viewer-line"
      data-row-id={rowId}
      data-type={row.type}
      className={cn(
        "group/line absolute w-full min-w-full text-label",
        row.type === "insert" && "bg-[var(--vtl-diff-insert-bg)]",
        row.type === "delete" && "bg-[var(--vtl-diff-delete-bg)]"
      )}
      style={style}
    >
      <div
        className="sticky left-0 grid h-full grid-cols-[2.5rem_minmax(0,1fr)] items-stretch"
        style={{ width: viewportWidth }}
      >
        {row.type !== "context" && (
          <span
            className={cn(
              "absolute inset-y-0 left-0 w-1",
              row.type === "insert" && "bg-[var(--vtl-diff-insert-fg)]",
              row.type === "delete" && "bg-[var(--vtl-diff-delete-fg)]"
            )}
          />
        )}
        <Gutter
          row={row}
          side={row.type === "delete" ? "old" : "new"}
          lineNumber={row.type === "delete" ? row.oldLineNumber : row.newLineNumber}
          {...comment}
        />
        <span
          data-slot="diff-tab-viewer-code"
          data-side="new"
          className="overflow-hidden px-3 text-[var(--vtl-diff-code-fg)]"
        >
          <CodeText line={row.content} language={language} wrap={wrap} />
        </span>
      </div>
    </div>
  )
}

export function DiffSplitLineRow({
  row,
  rowId,
  language,
  style,
  viewportWidth,
  wrap,
  ...comment
}: DiffLineCommentProps & {
  row: Extract<DiffSplitDisplayRow, { kind: "split-line" }>
  rowId?: string
  language: string
  style: React.CSSProperties
  viewportWidth: number
  wrap?: boolean
}) {
  return (
    <div
      data-slot="diff-tab-viewer-split-line"
      data-row-id={rowId}
      className="absolute w-full min-w-full text-label"
      style={style}
    >
      <div
        className="sticky left-0 grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-stretch"
        style={{ width: viewportWidth }}
      >
        <DiffLineCell
          row={row.oldLine}
          language={language}
          side="old"
          blankType={row.oldBlankType}
          wrap={wrap}
          {...comment}
        />
        <DiffLineCell
          row={row.newLine}
          language={language}
          side="new"
          blankType={row.newBlankType}
          wrap={wrap}
          {...comment}
        />
      </div>
    </div>
  )
}

export function FoldGuide({
  row,
  labels,
  style,
  viewportWidth,
  onExpand,
}: {
  row: Extract<DiffDisplayRow, { kind: "fold-action" | "fold-count" }>
  labels: DiffTabViewerLabels
  style: React.CSSProperties
  viewportWidth?: number
  onExpand: (direction: "down" | "up" | "all") => void
}) {
  const isCount = row.kind === "fold-count"
  const content = (
    <>
      <span />
      {isCount ? (
        <div className="flex h-full min-w-0 items-center justify-start px-3 text-muted-foreground">
          <span>{labels.foldedLines(row.hiddenCount)}</span>
        </div>
      ) : (
        <button
          type="button"
          className="group flex h-full min-w-0 items-center gap-2 px-3 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:bg-muted/70"
          aria-label={row.direction === "down" ? labels.expandDown : labels.expandUp}
          onClick={() => onExpand(row.direction)}
        >
          <>
            {row.direction === "down" ? (
              <ChevronDownIcon className="size-3.5 shrink-0" />
            ) : (
              <ChevronUpIcon className="size-3.5 shrink-0" />
            )}
            <span className="h-px min-w-8 flex-1 bg-border transition-colors group-hover:bg-foreground/35" />
          </>
        </button>
      )}
    </>
  )

  if (viewportWidth !== undefined) {
    return (
      <div
        data-slot={`diff-tab-viewer-${row.kind}`}
        className="absolute w-full min-w-full bg-muted/25 text-label"
        style={style}
      >
        <div
          className="sticky left-0 grid h-full grid-cols-[2.5rem_minmax(0,1fr)] items-stretch"
          style={{ width: viewportWidth }}
        >
          {content}
        </div>
      </div>
    )
  }

  return (
    <div
      data-slot={`diff-tab-viewer-${row.kind}`}
      className="absolute grid w-full min-w-full grid-cols-[2.5rem_minmax(0,1fr)] items-stretch bg-muted/25 text-label"
      style={style}
    >
      {content}
    </div>
  )
}
