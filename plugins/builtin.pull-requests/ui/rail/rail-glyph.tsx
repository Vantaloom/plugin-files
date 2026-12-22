"use client"

import { cn } from "@vantaloom/ui/lib/utils"
import type { StatefulGlyphProps } from "@vantaloom/plugin-sdk/shared/sidebar-icons"

const circlePath = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`

const REVIEW_NODES = [
  [6, 5.6],
  [6, 18.4],
  [18, 18.4],
] as const
const REVIEW_LINES =
  "M6 8.1v7.8M18 15.9V8.6a2 2 0 0 0-2-2h-4.2M13.9 4.5l-2.1 2.1 2.1 2.1"

/**
 * Git 审查：两条分支 + 指回主干的箭头。选中时三个节点变实心、线加粗。
 * 未选中态是**一条路径**：侧栏图标的颜色带透明度（浅色 text-foreground/62），分开画的圆和线
 * 在相交处会叠两遍、颜色变深（用户截图）；同一条路径里的重叠只算一次。
 */
export function RailReviewGlyph({
  active = false,
  className,
}: StatefulGlyphProps) {
  if (!active) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={cn("size-[18px] shrink-0", className)}
      >
        <path
          d={
            REVIEW_NODES.map(([x, y]) => circlePath(x, y, 2.25)).join("") +
            REVIEW_LINES
          }
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-[18px] shrink-0", className)}
    >
      {REVIEW_NODES.map(([x, y]) => (
        <circle
          key={`${x}-${y}`}
          cx={x}
          cy={y}
          r={2.35}
          fill="currentColor"
          stroke="currentColor"
          strokeWidth={2}
        />
      ))}
      <path
        d={REVIEW_LINES}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
