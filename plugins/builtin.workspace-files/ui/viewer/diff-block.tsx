// 逐行差异块与增删数（经 api.ts 给别的插件用）：
//   · DiffBlock——逐行差异块，就是「改动」标签、文件「比较版本」用的那个（旧版差异查看器：长段没变的折叠、
//     向上 / 向下展开、行内 / 并排、换行、语法着色）。高度跟着内容走：拉取请求页里一张张文件卡往下排，不在卡里再滚；

import * as React from "react"

import { cn } from "@vantaloom/ui/lib/utils"

import { DiffTabViewer, parseUnifiedDiff } from "./diff/diff-viewer"
import type { DiffTabViewerView } from "./diff/diff-types"

export type DiffView = DiffTabViewerView

const ROW_HEIGHT = 22
/** 查看器上下留白 + 边框（同「改动」标签的算法）。 */
const FRAME = 14

export function DiffBlock({
  path,
  diff,
  view = "unified",
  wrap = false,
  className,
}: {
  path: string
  /** 统一 diff（一个整份文件的大块也行，没改的长段会折叠）。 */
  diff: string
  view?: DiffView
  wrap?: boolean
  className?: string
}) {
  // 第一帧按行数估一个高（折叠后只会更矮，所以封顶），查看器量出真实内容高之后换成它。
  const estimate = React.useMemo(() => Math.min(parseUnifiedDiff(diff).length, 24) * ROW_HEIGHT, [diff])
  const [content, setContent] = React.useState<number | null>(null)
  return (
    <DiffTabViewer
      file={{ name: path.slice(path.lastIndexOf("/") + 1), path }}
      diff={diff}
      view={view}
      wrap={wrap}
      navActive={false}
      onContentHeight={setContent}
      className={cn("w-full", className)}
      style={{ height: (content ?? estimate) + FRAME }}
    />
  )
}
