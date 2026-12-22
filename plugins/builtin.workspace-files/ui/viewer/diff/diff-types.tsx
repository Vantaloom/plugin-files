import * as React from "react"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { MESSAGES, NS } from "../i18n"

export type DiffLineType = "context" | "insert" | "delete"

export type DiffTabViewerView = "unified" | "split"

/** 一行落在哪一侧：删掉的行只有改动前的行号，其余按改动后的行号。 */
export type DiffLineSide = "old" | "new"

export function diffLineKey(side: DiffLineSide, lineNumber: number) {
  return `${side}:${lineNumber}`
}

export type DiffTabViewerFile = {
  name: string
  path?: string
  language?: string
  size?: number
}

export type DiffTabViewerLine = {
  type: DiffLineType
  content: string
  oldLineNumber?: number
  newLineNumber?: number
}

export type DiffTabViewerLabels = {
  pathSeparator: string
  additions: string
  deletions: string
  actions: string
  unified: string
  split: string
  foldedLines: (count: number) => string
  expandDown: string
  expandUp: string
  expandAll: string
  empty: string
  commentLine: string
}

export type DiffTabViewerProps = React.HTMLAttributes<HTMLDivElement> & {
  file: DiffTabViewerFile
  lines?: DiffTabViewerLine[]
  diff?: string
  contextBefore?: number
  contextAfter?: number
  minFoldLines?: number
  expandStep?: number
  rowHeight?: number
  /** 长行按可见宽度换行（照 Orca 的 Wrap On）；默认不换行，横向滚动。 */
  wrap?: boolean
  /** 内容总高度（换行后各行高度相加）变化时回报，宿主据此让框高跟着内容走。 */
  onContentHeight?: (height: number) => void
  view?: DiffTabViewerView
  defaultView?: DiffTabViewerView
  /** 宿主拿来在改动块之间跳（照 Orca diff 标签页的上一处 / 下一处改动）。 */
  navRef?: React.Ref<DiffTabViewerNav>
  /** 宿主当前跳到的是不是这个文件；不是就不画「当前改动块」的框。默认是。 */
  navActive?: boolean
  /** 给了就能点行号批注这一行（照 Orca diff 上的行批注）。 */
  onLineComment?: (line: DiffTabViewerLine, side: DiffLineSide) => void
  /** 已经批注过的行（diffLineKey），行号旁画个标记。 */
  commentedLines?: ReadonlySet<string>
  labels?: Partial<DiffTabViewerLabels>
  viewerClassName?: string
}

export type DiffTabViewerNav = {
  /**
   * 滚到上 / 下一个改动块，返回它的顶边离 diff 框顶边多少像素；这个方向没有了返回 null。
   * `from` 给 "start" / "end" 时从头 / 从尾找第一块，不看当前位置。
   */
  step: (direction: 1 | -1, from?: "start" | "end") => number | null
}

export type FoldState = {
  revealTop: number
  revealBottom: number
}

export type DiffDisplayRow =
  | {
      kind: "line"
      id: string
      line: DiffTabViewerLine
    }
  | {
      kind: "fold-action"
      id: string
      foldId: string
      direction: "down" | "up"
      hiddenCount: number
    }
  | {
      kind: "fold-count"
      id: string
      foldId: string
      hiddenCount: number
    }

export type DiffSplitDisplayRow =
  | {
      kind: "split-line"
      id: string
      oldLine?: DiffTabViewerLine
      newLine?: DiffTabViewerLine
      oldBlankType?: DiffLineType
      newBlankType?: DiffLineType
    }
  | Extract<DiffDisplayRow, { kind: "fold-action" | "fold-count" }>

export const defaultLabels: DiffTabViewerLabels = {
  pathSeparator: "/",
  additions: MESSAGES.zh["changes.added"],
  deletions: MESSAGES.zh["changes.removed"],
  actions: MESSAGES.zh["changes.diffOptions"],
  unified: MESSAGES.zh["changes.unified"],
  split: MESSAGES.zh["changes.split"],
  foldedLines: (count) => t(NS, "diff.unchangedLines", { count }),
  expandDown: MESSAGES.zh["diff.expandBelow"],
  expandUp: MESSAGES.zh["diff.expandAbove"],
  expandAll: MESSAGES.zh["diff.expandAll"],
  empty: MESSAGES.zh["diff.noChanges"],
  commentLine: MESSAGES.zh["diff.annotateLine"],
}
