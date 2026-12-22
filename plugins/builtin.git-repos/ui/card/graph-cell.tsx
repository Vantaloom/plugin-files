// 提交图谱列：每行一个独立 SVG。照抄 release 版 apps/vantaloom/features/git/views/log/graph-cell.tsx，
// 只把行高从 26px 改成卡片里一行的 28px（顶边界 y=0、底边界 y=28、提交点圆心 y=14），
// 当前提交（HEAD）的点外面多一圈。
// through 段按契约恒为竖直线；to-dot / from-dot 跨 lane 时用两端竖直切线的
// 三次贝塞尔（gitk 风格 S 弯），同 lane 时退化为竖直短线。

import * as React from "react"

import { graphColor, type GraphRow, type GraphSegment } from "./graph"

export const ROW_HEIGHT = 28
export const LANE_WIDTH = 12
/** 图谱列最多显示的 lane 数；更靠右的 lane 被裁剪，行内以「…」提示 */
export const MAX_VISIBLE_LANES = 8

const PADDING = 8
const DOT_Y = ROW_HEIGHT / 2
const DOT_RADIUS = 3.5
const STROKE_WIDTH = 1.5

export function graphColumnWidth(maxLanes: number): number {
  return Math.min(Math.max(maxLanes, 1), MAX_VISIBLE_LANES) * LANE_WIDTH + PADDING
}

function laneX(lane: number): number {
  return lane * LANE_WIDTH + LANE_WIDTH / 2
}

/** 同 x 直线；跨 lane 用中点对称控制点，保证两端切线竖直、与相邻行平滑衔接 */
function connect(x0: number, y0: number, x1: number, y1: number): string {
  if (x0 === x1) return `M${x0},${y0}L${x1},${y1}`
  const midY = (y0 + y1) / 2
  return `M${x0},${y0}C${x0},${midY} ${x1},${midY} ${x1},${y1}`
}

function segmentPath(segment: GraphSegment, dotLane: number): string {
  switch (segment.type) {
    case "through":
      return connect(laneX(segment.topLane), 0, laneX(segment.bottomLane), ROW_HEIGHT)
    case "to-dot":
      return connect(laneX(segment.topLane), 0, laneX(dotLane), DOT_Y)
    case "from-dot":
      return connect(laneX(dotLane), DOT_Y, laneX(segment.bottomLane), ROW_HEIGHT)
  }
}

/** 本行触达的最右 lane（判断是否被列宽裁剪） */
function rightmostLane(row: GraphRow): number {
  let max = row.lane
  for (const s of row.segments) {
    if (s.type === "through") max = Math.max(max, s.topLane, s.bottomLane)
    else if (s.type === "to-dot") max = Math.max(max, s.topLane)
    else max = Math.max(max, s.bottomLane)
  }
  return max
}

export const GraphCell = React.memo(function GraphCell({
  row,
  width,
  head,
}: {
  row: GraphRow
  width: number
  /** 这是 HEAD（你现在所在的提交）：点外面多一圈。 */
  head?: boolean
}) {
  const clipped = rightmostLane(row) >= MAX_VISIBLE_LANES
  const cx = laneX(row.lane)
  const dotColor = graphColor(row.colorIndex)

  return (
    <span
      aria-hidden
      className="relative block h-full shrink-0 self-stretch overflow-hidden"
      style={{ width }}
    >
      <svg width={width} height={ROW_HEIGHT} className="absolute inset-0">
        {row.segments.map((segment, i) => (
          <path
            key={i}
            d={segmentPath(segment, row.lane)}
            fill="none"
            stroke={graphColor(segment.colorIndex)}
            strokeWidth={STROKE_WIDTH}
          />
        ))}
        {row.lane < MAX_VISIBLE_LANES ? (
          row.isMerge ? (
            // 合并提交：空心双环
            <>
              <circle
                cx={cx}
                cy={DOT_Y}
                r={DOT_RADIUS}
                fill="var(--background)"
                stroke={dotColor}
                strokeWidth={STROKE_WIDTH}
              />
              <circle cx={cx} cy={DOT_Y} r={1.5} fill={dotColor} />
            </>
          ) : (
            <circle cx={cx} cy={DOT_Y} r={DOT_RADIUS} fill={dotColor} />
          )
        ) : null}
        {head && row.lane < MAX_VISIBLE_LANES ? (
          <circle cx={cx} cy={DOT_Y} r={DOT_RADIUS + 2.5} fill="none" stroke={dotColor} strokeWidth={1} opacity={0.7} />
        ) : null}
      </svg>
      {clipped ? (
        <span className="absolute top-1/2 right-0 -translate-y-1/2 bg-background/80 px-0.5 text-micro leading-none text-muted-foreground/80">
          …
        </span>
      ) : null}
    </span>
  )
})
