// 「搜索这个文件」：在预览画出来的文字里找（代码视图、排好版的 Markdown 一样找），用 CSS Custom Highlight API
// 标出来——不改 DOM（预览照常重渲、着色晚到也不打架），跨着色 <span> 的匹配（foo.bar、useState(）也找得到。
//
// 文字按「块」拼起来再找：代码视图一行一块（[data-line]），别的按最近的块级元素；行号这类不该被搜到的
// 标 data-search-skip。

import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export interface SearchOptions {
  caseSensitive: boolean
  regex: boolean
}

export interface SearchMatch {
  range: Range
  /** 代码视图里的行号（不是代码视图就没有）。 */
  line?: number
  /** 摘录：匹配前面一点、匹配本身、后面一点（一行）。 */
  before: string
  text: string
  after: string
}

export type SearchResult = { matches: SearchMatch[]; error?: undefined; truncated: boolean } | { matches: []; error: string; truncated: false }

const MAX_MATCHES = 1000
const BLOCK_SELECTOR = "[data-line],p,li,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,dt,dd,figcaption"

interface Piece {
  node: Text
  start: number
}

interface Block {
  text: string
  pieces: Piece[]
  line?: number
}

function collectBlocks(root: HTMLElement): Block[] {
  const blocks: Block[] = []
  const byElement = new Map<Element, Block>()
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("[data-search-skip]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.nodeValue ?? ""
    if (!value) continue
    const owner = node.parentElement?.closest(BLOCK_SELECTOR) ?? root
    let block = byElement.get(owner)
    if (!block) {
      const line = owner instanceof HTMLElement && owner.dataset.line ? Number(owner.dataset.line) : undefined
      block = { text: "", pieces: [], line }
      byElement.set(owner, block)
      blocks.push(block)
    }
    block.pieces.push({ node, start: block.text.length })
    block.text += value
  }
  return blocks
}

/** 块里的偏移 → (文字节点, 节点里的偏移)。end = true 时落在匹配末尾（取前一个节点的末尾而不是后一个的开头）。 */
function locate(block: Block, offset: number, end: boolean): { node: Text; offset: number } {
  let found = block.pieces[0]!
  for (const piece of block.pieces) {
    if (end ? piece.start < offset : piece.start <= offset) found = piece
    else break
  }
  return { node: found.node, offset: offset - found.start }
}

function excerpt(text: string, start: number, end: number) {
  const lineStart = Math.max(text.lastIndexOf("\n", start - 1) + 1, start - 40)
  const nextBreak = text.indexOf("\n", end)
  const lineEnd = Math.min(nextBreak === -1 ? text.length : nextBreak, end + 80)
  return {
    before: (lineStart > 0 && text[lineStart - 1] !== "\n" ? "…" : "") + text.slice(lineStart, start).trimStart(),
    text: text.slice(start, end),
    after: text.slice(end, lineEnd),
  }
}

export function searchIn(root: HTMLElement, query: string, options: SearchOptions): SearchResult {
  if (!query) return { matches: [], truncated: false }
  let pattern: RegExp
  try {
    const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    pattern = new RegExp(source, options.caseSensitive ? "g" : "gi")
  } catch {
    return { matches: [], error: t(NS, "sidebar.invalidRegex"), truncated: false }
  }
  const matches: SearchMatch[] = []
  const doc = root.ownerDocument
  for (const block of collectBlocks(root)) {
    pattern.lastIndex = 0
    for (let m = pattern.exec(block.text); m; m = pattern.exec(block.text)) {
      if (m[0].length === 0) {
        pattern.lastIndex += 1
        continue
      }
      const startAt = locate(block, m.index, false)
      const endAt = locate(block, m.index + m[0].length, true)
      const range = doc.createRange()
      range.setStart(startAt.node, startAt.offset)
      range.setEnd(endAt.node, endAt.offset)
      matches.push({ range, line: block.line, ...excerpt(block.text, m.index, m.index + m[0].length) })
      if (matches.length >= MAX_MATCHES) return { matches, truncated: true }
    }
  }
  return { matches, truncated: false }
}

/* -------------------------------------------------------------------------- */
/* 高亮：全局只有两个名字（CSS 里的 ::highlight() 是写死的），各个标签各自登记自己的那些范围                    */
/* -------------------------------------------------------------------------- */

const registered = new Map<string, { all: Range[]; current?: Range }>()

function supported(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
}

// 高亮的样子：全部匹配淡黄，当前那处实黄。写在这里由脚本插进 <head>——Turbopack 的 CSS 解析器（Lightning CSS）
// 还不认 ::highlight()，写进 .css 文件会让整个构建失败。
const HIGHLIGHT_CSS = `
::highlight(vtl-file-search) { background-color: color-mix(in oklab, var(--warning) 32%, transparent); }
::highlight(vtl-file-search-current) { background-color: var(--warning); color: oklch(0.2 0 0); }
`

function ensureStyle() {
  if (document.getElementById("vtl-file-search-style")) return
  const style = document.createElement("style")
  style.id = "vtl-file-search-style"
  style.textContent = HIGHLIGHT_CSS
  document.head.append(style)
}

function flush() {
  if (!supported()) return
  ensureStyle()
  const all: Range[] = []
  const current: Range[] = []
  for (const entry of registered.values()) {
    all.push(...entry.all)
    if (entry.current) current.push(entry.current)
  }
  CSS.highlights.set("vtl-file-search", new Highlight(...all))
  CSS.highlights.set("vtl-file-search-current", new Highlight(...current))
}

export function setSearchHighlights(owner: string, all: Range[], current: Range | undefined): void {
  if (all.length === 0 && !current) registered.delete(owner)
  else registered.set(owner, { all, current })
  flush()
}

export function clearSearchHighlights(owner: string): void {
  if (!registered.delete(owner)) return
  flush()
}

/** 把一个范围滚到滚动容器的可见区中间（只滚这一个容器，不像 scrollIntoView 那样连外面的一起拽）。 */
export function scrollRangeIntoView(scroller: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect()
  const box = scroller.getBoundingClientRect()
  const y = rect.top - box.top
  if (y < 24 || y > box.height - 48) scroller.scrollTop += y - box.height / 3
  const x = rect.left - box.left
  if (x < 64 || x > box.width - 48) scroller.scrollLeft += x - box.width / 3
}
