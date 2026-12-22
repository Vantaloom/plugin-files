// 代码视图（文件标签页里没有别的预览器认领的文本文件，以及「显示原文」）。
// 由独立插件 `builtin.syntax-highlight` 提供 95+ 语言全文件语法着色（插件停用时自动回退为无色纯文本）；
// 超过 600 行的长文件自动按块虚拟化渲染（ChunkedRows），万行大文件滚动依然丝滑 60fps。

import * as React from "react"

import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { useSyntaxHighlightService, useSyntaxHighlightState } from "@vantaloom/plugin-sdk/plugins/syntax-highlight/api"

/** 着色结果（一串文字与 <span class="hl-…">）按换行切成一行一组。 */
function splitIntoLines(highlighted: React.ReactNode, text: string): React.ReactNode[][] {
  const lines: React.ReactNode[][] = [[]]
  let key = 0
  const push = (piece: string, className?: string) => {
    piece.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([])
      if (!part) return
      lines[lines.length - 1]!.push(
        className ? (
          <span key={key++} className={className}>
            {part}
          </span>
        ) : (
          part
        )
      )
    })
  }
  if (Array.isArray(highlighted)) {
    for (const node of highlighted) {
      if (typeof node === "string") push(node)
      else if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(node)) {
        push(String(node.props.children ?? ""), node.props.className)
      }
    }
  } else if (React.isValidElement(highlighted)) {
    // 单节点（例如 ShellCommandText）也按行切或直接放入首行
    const rawLines = text.split("\n")
    if (rawLines.length <= 1) {
      lines[0]!.push(highlighted)
    } else {
      push(text)
    }
  } else {
    push(text)
  }
  if (lines.length > 1 && lines[lines.length - 1]!.length === 0 && text.endsWith("\n")) lines.pop()
  return lines
}

const VIRTUALIZE_ABOVE_LINES = 600

/** 一行代码的高（leading-5）与上下内边距（py-2）：跳到第几行按它算（长文件按块渲染，那一行可能还没挂上）。 */
const LINE_HEIGHT = 20
const PAD_TOP = 8

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === "auto" || overflow === "scroll") return node
  }
  return null
}

/**
 * focusLine：跳到这一行（滚到视口中间、标出来）；focusKey 变了再跳一次（同一个文件再点一次带行号的引用）。
 */
export function CodeView({
  text,
  path,
  focusLine,
  focusKey,
}: {
  text: string
  path: string
  focusLine?: number
  focusKey?: unknown
}) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const syntaxSvc = useSyntaxHighlightService()
  // Subscribe to theme/parser updates so enabling/disabling or parser load re-renders lines
  const syntaxState = useSyntaxHighlightState()

  const highlighted = React.useMemo(() => {
    if (!syntaxSvc || !syntaxState?.enabled) return text
    return syntaxSvc.highlightCode(text, path)
  }, [path, syntaxState, syntaxSvc, text])

  const lines = React.useMemo(() => splitIntoLines(highlighted, text), [highlighted, text])
  const gutterChars = String(lines.length).length

  const indexedLines = React.useMemo(
    () => (lines.length > VIRTUALIZE_ABOVE_LINES ? lines.map((nodes, index) => ({ nodes, index })) : null),
    [lines]
  )
  const focused = focusLine && focusLine >= 1 && focusLine <= lines.length ? focusLine : undefined

  React.useLayoutEffect(() => {
    const element = rootRef.current
    if (!focused || !element) return
    const scroller = scrollParent(element)
    if (!scroller) return
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    scroller.scrollTop = Math.max(0, top + PAD_TOP + (focused - 1) * LINE_HEIGHT - scroller.clientHeight / 2 + LINE_HEIGHT / 2)
    // focusKey：同一行再点一次也要再滚过去。
  }, [focused, focusKey])

  return (
    <div
      ref={rootRef}
      className="vtl-file-code w-max min-w-full py-2 font-mono leading-5 text-foreground select-text"
      style={
        {
          fontSize: "var(--font-size-code, 0.75rem)",
          "--vtl-file-gutter": `${Math.max(3, gutterChars) + 3}ch`,
        } as React.CSSProperties
      }
    >
      {indexedLines ? (
        <ChunkedRows
          items={indexedLines}
          rowEstimate={20}
          render={({ nodes, index }) => (
            <div key={index} data-line={index + 1} data-focused={index + 1 === focused ? "" : undefined} className="vtl-file-code-line flex">
              <span
                data-search-skip
                aria-hidden
                className="vtl-file-code-gutter sticky left-0 shrink-0 bg-background pr-4 text-right text-muted-foreground tabular-nums select-none"
              >
                {index + 1}
              </span>
              <span className="pr-6 whitespace-pre">{nodes.length > 0 ? nodes : "​"}</span>
            </div>
          )}
        />
      ) : (
        lines.map((nodes, index) => (
          <div key={index} data-line={index + 1} data-focused={index + 1 === focused ? "" : undefined} className="vtl-file-code-line flex">
            <span
              data-search-skip
              aria-hidden
              className="vtl-file-code-gutter sticky left-0 shrink-0 bg-background pr-4 text-right text-muted-foreground tabular-nums select-none"
            >
              {index + 1}
            </span>
            <span className="pr-6 whitespace-pre">{nodes.length > 0 ? nodes : "​"}</span>
          </div>
        ))
      )}
    </div>
  )
}
