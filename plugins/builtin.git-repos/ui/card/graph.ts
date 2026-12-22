// ─────────────────────────────────────────────────────────────────────────────
// 提交图谱 lane 布局（gitk / IDEA 风格）。
//
// 输入必须是拓扑序（子在前、父在后）——引擎的 log() 保证。
//
// 策略：「活动 lane 表 + 复用最小空闲下标、不做整体压缩」。
// 每个活动 lane 记录它在等待哪个提交出现（expectedHash）。lane 一旦分配就
// 钉死在自己的列上，直到被消费或释放；因此 through 线恒为竖直直线，只有
// 汇入点（to-dot）与流出点（from-dot）是斜线。相比每行重排的紧凑布局，
// 视觉上滚动时不会整片抖动，实现也不易出错。
//
// 逐行处理提交 C：
//   1. 等待 C 的 lane 里最左的那条成为 C 的 lane（继承颜色），其余释放；
//      每条汇入线都画一段 to-dot（最左那条是竖直延续，其余是斜线并入）。
//   2. 没有 lane 等待 C（分支顶端）→ 取最小空闲下标开新 lane、分配新颜色。
//   3. 第一父：恒由 C 的 lane 同色继续等待（主线颜色因此稳定在同一列），
//      即便别的 lane 也在等同一个父——两条支线各自保留颜色平行下行，到
//      共同祖先那一行才收拢（gitk 的菱形观感）。
//      其余父：已有 lane 等它就画 from-dot 过去，否则开新 lane（新色）。
//   4. root（无父）→ 释放 C 的 lane，不画 from-dot。
//   5. 其余活动 lane 一律画 through。
// ─────────────────────────────────────────────────────────────────────────────

import type { GitCommit } from "../modules/git-repos/api"

// ── 照抄 release 版 apps/vantaloom/features/git/core/graph-layout.ts（算法一字未改），类型换成 v3 的 GitCommit ──

export type GraphSegment =
  /** 直接穿过本行（不接触本行提交点）的线 */
  | { type: "through"; topLane: number; bottomLane: number; colorIndex: number }
  /** 从顶边界汇入本行提交点的线（来自某个子提交） */
  | { type: "to-dot"; topLane: number; colorIndex: number }
  /** 从本行提交点流出到底边界的线（去往某个父提交） */
  | { type: "from-dot"; bottomLane: number; colorIndex: number }

export interface GraphRow {
  hash: string
  /** 行号（与传入 commits 数组下标一致） */
  row: number
  /** 提交点所在 lane（0-based） */
  lane: number
  /** 提交点颜色（取模映射到调色板） */
  colorIndex: number
  segments: GraphSegment[]
  /** 是否合并提交（parents.length > 1） */
  isMerge: boolean
}

export interface GraphLayoutResult {
  rows: GraphRow[]
  /** hash → 行号 */
  rowByHash: Map<string, number>
  /** 全图最大 lane 数（决定图谱列宽） */
  maxLanes: number
}

/** 图谱线的调色板（照抄 release 版 core/types.ts 的 GRAPH_COLORS）。 */
export const GRAPH_COLORS: readonly string[] = [
  "oklch(0.72 0.16 250)", // 蓝
  "oklch(0.72 0.17 145)", // 绿
  "oklch(0.75 0.16 60)", // 橙
  "oklch(0.7 0.19 320)", // 紫红
  "oklch(0.75 0.14 190)", // 青
  "oklch(0.72 0.18 20)", // 红
  "oklch(0.72 0.15 290)", // 紫
  "oklch(0.78 0.15 100)", // 黄绿
]

export function graphColor(colorIndex: number): string {
  const n = GRAPH_COLORS.length
  return GRAPH_COLORS[((colorIndex % n) + n) % n]!
}

interface Lane {
  /** 该 lane 正在等待出现的提交；null = 本行刚占用、去向未定（占位） */
  expectedHash: string | null
  colorIndex: number
}

/** 最小空闲下标；没有空位则返回数组末尾（调用方紧接着赋值即追加一列） */
function firstFreeLane(lanes: (Lane | null)[]): number {
  for (let j = 0; j < lanes.length; j++) {
    if (lanes[j] === null) return j
  }
  return lanes.length
}

function findWaiting(lanes: (Lane | null)[], hash: string): number {
  for (let j = 0; j < lanes.length; j++) {
    if (lanes[j]?.expectedHash === hash) return j
  }
  return -1
}

/** 段落涉及的最右 lane 下标（用于统计 maxLanes） */
function rightmostLaneOf(segment: GraphSegment): number {
  if (segment.type === "through") return Math.max(segment.topLane, segment.bottomLane)
  return segment.type === "to-dot" ? segment.topLane : segment.bottomLane
}

/** 去重但保序：退化历史里同一个父出现两次时不重复开 lane / 画线 */
function dedupeParents(parents: string[]): string[] {
  if (parents.length < 2) return parents
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parents) {
    if (seen.has(p)) continue
    seen.add(p)
    out.push(p)
  }
  return out
}

export function layoutCommitGraph(commits: readonly GitCommit[]): GraphLayoutResult {
  const rowByHash = new Map<string, number>()
  for (let i = 0; i < commits.length; i++) {
    const c = commits[i]!
    if (!rowByHash.has(c.hash)) rowByHash.set(c.hash, i)
  }

  const lanes: (Lane | null)[] = []
  const rows: GraphRow[] = []
  let nextColor = 0
  let maxLanes = 0

  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i]!

    // ① 扫描行首的活动 lane：等待本提交的挑出来，其余直接落成 through
    const waiting: number[] = []
    const through: GraphSegment[] = []
    for (let j = 0; j < lanes.length; j++) {
      const state = lanes[j]
      if (!state) continue
      if (state.expectedHash === commit.hash) waiting.push(j)
      else {
        through.push({ type: "through", topLane: j, bottomLane: j, colorIndex: state.colorIndex })
      }
    }

    // ② 定 lane 与颜色
    const toDot: GraphSegment[] = []
    let lane: number
    let colorIndex: number
    if (waiting.length > 0) {
      lane = waiting[0]!
      colorIndex = lanes[lane]!.colorIndex
      for (const w of waiting) {
        // 每条汇入线都要接到提交点上，否则本行上半段会断线
        toDot.push({ type: "to-dot", topLane: w, colorIndex: lanes[w]!.colorIndex })
        if (w !== lane) lanes[w] = null
      }
    } else {
      lane = firstFreeLane(lanes)
      colorIndex = nextColor++
    }
    // 占位：处理父连接期间不许别的父抢占本 lane
    lanes[lane] = { expectedHash: null, colorIndex }

    // ③④ 父连接
    const fromDot: GraphSegment[] = []
    const parents = dedupeParents([...commit.parents])
    for (let k = 0; k < parents.length; k++) {
      const parentHash = parents[k]!
      const parentRow = rowByHash.get(parentHash)
      // 父被过滤掉（不在本次布局的子集里）或不在后方（非拓扑序的坏数据）时
      // 绝不建立等待：否则这条 lane 永远等不到人，会一路泄漏把 maxLanes 顶爆
      const reachable = parentRow !== undefined && parentRow > i
      if (!reachable) {
        if (k === 0) lanes[lane] = null
        continue
      }
      if (k === 0) {
        // 第一父不查「是否已有 lane 在等它」：本 lane 直接继续等待。多条支线
        // 因此可以同时等同一个父，在父那一行由步骤 ① 一并收拢。
        lanes[lane] = { expectedHash: parentHash, colorIndex }
        fromDot.push({ type: "from-dot", bottomLane: lane, colorIndex })
        continue
      }
      const existing = findWaiting(lanes, parentHash)
      if (existing >= 0) {
        fromDot.push({
          type: "from-dot",
          bottomLane: existing,
          colorIndex: lanes[existing]!.colorIndex,
        })
        continue
      }
      const fresh = firstFreeLane(lanes)
      const freshColor = nextColor++
      lanes[fresh] = { expectedHash: parentHash, colorIndex: freshColor }
      fromDot.push({ type: "from-dot", bottomLane: fresh, colorIndex: freshColor })
    }
    if (parents.length === 0) lanes[lane] = null

    // through 先于 dot 段：渲染方按顺序绘制时，穿行线在底层
    const segments: GraphSegment[] = [...through, ...toDot, ...fromDot]

    rows.push({
      hash: commit.hash,
      row: i,
      lane,
      colorIndex,
      segments,
      isMerge: commit.parents.length > 1,
    })

    // 本行占用的列宽：提交点、全部线段（含只在上半段可见、已释放的汇入 lane）、
    // 以及行末仍活动的 lane
    let rowWidth = lane + 1
    for (const s of segments) rowWidth = Math.max(rowWidth, rightmostLaneOf(s) + 1)
    for (let j = lanes.length - 1; j >= 0; j--) {
      if (lanes[j]) {
        rowWidth = Math.max(rowWidth, j + 1)
        break
      }
    }
    if (rowWidth > maxLanes) maxLanes = rowWidth

    // 回收尾部空位，让后续扫描与「结束时 lane 表应为空」的判断都干净
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()
  }

  return { rows, rowByHash, maxLanes }
}
