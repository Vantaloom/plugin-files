// 按行比两段文字（Myers 差分），文件「比较版本」和「改动」标签用它。
// 出来的是整份文件逐行的结果（不变的行也在），显示的地方自己折叠长段不变的内容。

export type LineDiffType = "context" | "insert" | "delete"

export interface LineDiffLine {
  type: LineDiffType
  content: string
  /** 改动前的行号（insert 没有）。 */
  oldLineNumber?: number
  /** 改动后的行号（delete 没有）。 */
  newLineNumber?: number
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  // 结尾的换行不算多出一行空行。
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

export interface LineDiffOptions {
  /** 比较时不看空白（和 git diff -w 一样：只差在空格 / 缩进的两行算同一行）。 */
  ignoreWhitespace?: boolean
}

/** 两段文字逐行比较。 */
export function diffLines(before: string, after: string, options: LineDiffOptions = {}): LineDiffLine[] {
  const oldLines = splitLines(before)
  const newLines = splitLines(after)
  const key = options.ignoreWhitespace ? (line: string) => line.replace(/\s+/g, "") : (line: string) => line
  const a = oldLines.map(key)
  const b = newLines.map(key)
  const n = a.length
  const m = b.length
  const max = n + m
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []

  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) break outer
    }
  }

  // 从终点倒着走回起点，拼出每一步。
  const steps: LineDiffLine[] = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d]!
    const k = x - y
    const prevK =
      k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1
    const prevX = d === 0 ? 0 : vd[offset + prevK]!
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
      steps.push({ type: "context", content: newLines[y]!, oldLineNumber: x + 1, newLineNumber: y + 1 })
    }
    if (d === 0) break
    if (x === prevX) {
      y--
      steps.push({ type: "insert", content: newLines[y]!, newLineNumber: y + 1 })
    } else {
      x--
      steps.push({ type: "delete", content: oldLines[x]!, oldLineNumber: x + 1 })
    }
  }
  while (x > 0 && y > 0) {
    x--
    y--
    steps.push({ type: "context", content: newLines[y]!, oldLineNumber: x + 1, newLineNumber: y + 1 })
  }
  while (y > 0) {
    y--
    steps.push({ type: "insert", content: newLines[y]!, newLineNumber: y + 1 })
  }
  while (x > 0) {
    x--
    steps.push({ type: "delete", content: oldLines[x]!, oldLineNumber: x + 1 })
  }
  steps.reverse()

  // 同一处的改动先列删掉的、再列加上的（读起来是「这几行换成了那几行」）。
  const out: LineDiffLine[] = []
  for (let i = 0; i < steps.length; ) {
    if (steps[i]!.type === "context") {
      out.push(steps[i]!)
      i++
      continue
    }
    const run: LineDiffLine[] = []
    while (i < steps.length && steps[i]!.type !== "context") run.push(steps[i++]!)
    out.push(...run.filter((line) => line.type === "delete"), ...run.filter((line) => line.type === "insert"))
  }
  return out
}

export function lineDiffStats(lines: readonly LineDiffLine[]): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of lines) {
    if (line.type === "insert") additions++
    else if (line.type === "delete") deletions++
  }
  return { additions, deletions }
}

/**
 * 逐行结果 → 统一 diff 文本（和 git diff 一样的形状）。默认整份文件放进一个块（不变的行也在），
 * 查看器自己把长段不变的折起来、还能一段段展开；没有改动给 ""。
 */
export function toUnifiedDiff(lines: readonly LineDiffLine[]): string {
  if (!lines.some((line) => line.type !== "context")) return ""
  const oldCount = lines.filter((line) => line.type !== "insert").length
  const newCount = lines.filter((line) => line.type !== "delete").length
  const body = lines.map((line) => (line.type === "insert" ? "+" : line.type === "delete" ? "-" : " ") + line.content)
  return [`@@ -${oldCount ? 1 : 0},${oldCount} +${newCount ? 1 : 0},${newCount} @@`, ...body].join("\n")
}
