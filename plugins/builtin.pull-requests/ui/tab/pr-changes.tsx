// 「说明」子页里分部分的改动：**一次只显示一部分**，「‹ 第 1 部分，共 2 部分 ›」的箭头直接换成上一 / 下一部分（不是几部分叠在一起往下滚）；
// 每部分：第几部分 / 已看几个、编号标题、说明、文件卡；这部分看完底下是「下一部分」，最后一部分底下是「改动到此为止」。
// 没分部分的拉取请求直接列文件卡。文件卡里的逐行差异是「改动」标签同一个查看器（file-viewer 的 DiffBlock）。
// 审查找到的问题挂在它所在的那张文件卡下面（按行号落在这部分改动的附近来认）。

import * as React from "react"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  MessagesSquareIcon,
  CopyIcon,
  FileTextIcon,
  MessageSquareQuoteIcon,
  MoreHorizontalIcon,
  TriangleAlertIcon,
} from "lucide-react"

import { DiffStat } from "@vantaloom/ui/components/diff-stat"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"

import { DiffBlock, type DiffView } from "../../../builtin.workspace-files/ui/modules/file-viewer/api"
import type { PrBug, PrFile, PullRequest } from "../modules/pull-requests/api"
import { FileTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeaderButton } from "@vantaloom/plugin-sdk/shared/tab-header"

import { CopyButton, InlineCode, PrMarkdown } from "./parts"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

/** 这张卡改到的新行号（统一 diff 里 + 开头的行）。 */
function changedLines(diff: string | undefined): number[] {
  if (!diff) return []
  const out: number[] = []
  let next = 0
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      next = Number(hunk[1])
      continue
    }
    if (line.startsWith("+")) {
      out.push(next)
      next += 1
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      next += 1
    }
  }
  return out
}

export interface CardEntry {
  /** 已看 / 折叠用的键：`部分 id/路径`，没分部分的就是路径。 */
  key: string
  file: PrFile
  bugs: PrBug[]
}

export interface ChangesLayout {
  sections: Array<{ id: string; title?: string; body?: string; cards: CardEntry[] }>
  /** 每个问题落在哪张卡。 */
  bugCard: Map<string, string>
}

/** 把文件排成「部分 → 文件卡」，问题挂到改动离它最近的那张卡上。 */
export function layoutChanges(pr: PullRequest): ChangesLayout {
  const sections: ChangesLayout["sections"] = pr.parts.length
    ? pr.parts.map((part) => ({
        id: part.id,
        title: part.title,
        body: part.body,
        cards: part.files.map((file) => ({ key: `${part.id}/${file.path}`, file, bugs: [] as PrBug[] })),
      }))
    : [{ id: "all", cards: pr.files.map((file) => ({ key: file.path, file, bugs: [] as PrBug[] })) }]
  const cards = sections.flatMap((section) => section.cards)
  const bugCard = new Map<string, string>()
  for (const bug of pr.bugs) {
    const same = cards.filter((card) => card.file.path === bug.path)
    if (same.length === 0) continue
    const distance = (card: CardEntry) => {
      const lines = changedLines(card.file.diff)
      return lines.length ? Math.min(...lines.map((line) => Math.abs(line - bug.line))) : Number.POSITIVE_INFINITY
    }
    const best = same.reduce((a, b) => (distance(b) < distance(a) ? b : a))
    best.bugs.push(bug)
    bugCard.set(bug.id, best.key)
  }
  return { sections, bugCard }
}

const BUG_STATE_LABEL: Record<PrBug["state"], string> = {
  attention: MESSAGES.zh["bug.pending"],
  fixed: MESSAGES.zh["bug.fixed"],
  invalid: MESSAGES.zh["bug.dismissed"],
}

function ViewedBox({ viewed, onChange }: { viewed: boolean; onChange: (viewed: boolean) => void }) {
  const _t = useT(NS)
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={viewed}
      onClick={() => onChange(!viewed)}
      className="vtl-press flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-label text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <span
        aria-hidden
        className={cn(
          "grid size-3.5 place-items-center rounded-xs border transition-colors duration-150",
          viewed ? "border-info bg-info text-background" : "border-muted-foreground/50"
        )}
      >
        {viewed ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
      </span>
      {_t("file.viewed")}</button>
  )
}

function FileCard({
  entry,
  open,
  viewed,
  view,
  wrap,
  onToggle,
  onViewed,
  onOpenFile,
  onQuote,
}: {
  entry: CardEntry
  open: boolean
  viewed: boolean
  view: DiffView
  wrap: boolean
  onToggle: () => void
  onViewed: (viewed: boolean) => void
  /** 文件在工作区里才给。 */
  onOpenFile?: () => void
  onQuote: () => void
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const { file, bugs } = entry
  const name = file.path.slice(file.path.lastIndexOf("/") + 1)
  const dir = file.path.slice(0, file.path.length - name.length - 1)
  return (
    <div data-pr-card={entry.key} className="overflow-hidden rounded-lg border border-border">
      <div className="group flex h-9 items-center gap-1 pr-1 pl-1.5">
        <Hint label={file.path} side="top">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <ChevronRightIcon className="vtl-disclosure size-3.5 shrink-0 text-muted-foreground" data-open={open} />
            <FileTypeIcon name={name} className="size-4 shrink-0" />
            <span className={cn("min-w-0 truncate text-label", file.status === "deleted" && "line-through")}>
              <span className="font-medium text-foreground">{name}</span>
              {dir ? <span className="ml-1.5 text-muted-foreground">{dir}</span> : null}
            </span>
            {file.status === "added" ? (
              <span className="shrink-0 rounded-full bg-[var(--vtl-diff-insert-fg)]/15 px-1.5 text-caption text-[var(--vtl-diff-insert-fg)]">
                {_t("file.added")}</span>
            ) : file.status === "deleted" ? (
              <span className="shrink-0 rounded-full bg-[var(--vtl-diff-delete-fg)]/15 px-1.5 text-caption text-[var(--vtl-diff-delete-fg)]">
                {_t("file.deleted")}</span>
            ) : null}
          </button>
        </Hint>
        <CopyButton text={file.path} what={_t("file.path")} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
        <DiffStat additions={file.additions} deletions={file.deletions} className="px-1" />
        <ViewedBox viewed={viewed} onChange={onViewed} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <TabHeaderButton label={_t("file.moreActions")} className="size-6">
              <MoreHorizontalIcon />
            </TabHeaderButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
            {onOpenFile ? (
              <DropdownMenuItem onSelect={onOpenFile}>
                <FileTextIcon />
                {_t("file.open")}</DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={() =>
                void copyTextToClipboard(file.path).then((ok) => (ok ? toast(_t("file.copiedPath")) : toast.error(_t("copy.failed"))))
              }
            >
              <CopyIcon />
              {_t("file.copyPath")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onQuote}>
              <MessageSquareQuoteIcon />
              {_t("file.quoteInChat")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open ? (
        file.diff ? (
          <DiffBlock path={file.path} diff={file.diff} view={view} wrap={wrap} className="border-t border-border" />
        ) : (
          <div className="border-t border-border px-3 py-2 text-label text-muted-foreground">
            {file.binary ? _t("file.binaryNoDiff") : _t("file.noTextDiff")}
          </div>
        )
      ) : null}
      {bugs.map((bug) => (
        <div
          key={bug.id}
          data-pr-bug={bug.id}
          className="flex h-8 items-center gap-1.5 border-t border-border px-3 text-label"
        >
          <TriangleAlertIcon
            className={cn("size-3.5 shrink-0", bug.state === "attention" ? "text-warning-ink" : "text-muted-foreground")}
          />
          <span className={cn("min-w-0 truncate", bug.state === "attention" ? "text-foreground" : "text-muted-foreground")}>
            {bug.title}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">{_t("diff.linePrefix")} {bug.line}  {_t("diff.lineSuffix")}</span>
          <span
            className={cn(
              "ml-auto shrink-0",
              bug.state === "fixed" ? "text-success-ink" : bug.state === "attention" ? "text-warning-ink" : "text-muted-foreground"
            )}
          >
            {tl(BUG_STATE_LABEL[bug.state])}
          </span>
        </div>
      ))}
    </div>
  )
}

/** 小圆环：这部分看了几成。 */
function ProgressRing({ value }: { value: number }) {
  const r = 5.5
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 -rotate-90" aria-hidden>
      <circle cx="7" cy="7" r={r} fill="none" strokeWidth="1.5" className="stroke-border" />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray={`${c * value} ${c}`}
        className={cn("transition-[stroke-dasharray] duration-250", value >= 1 ? "stroke-success" : "stroke-info")}
      />
    </svg>
  )
}

export function PrChangesView({
  pr,
  layout,
  view,
  wrap,
  collapsed,
  onToggle,
  onViewed,
  onScrollTo,
  canOpenFile,
  onOpenFile,
  onQuoteFile,
  onChat,
  part,
  onPart,
}: {
  pr: PullRequest
  layout: ChangesLayout
  view: DiffView
  wrap: boolean
  collapsed: ReadonlySet<string>
  onToggle: (key: string) => void
  onViewed: (key: string, viewed: boolean) => void
  /** 滚到某个元素（部分 / 文件卡）的顶上。 */
  onScrollTo: (selector: string) => void
  canOpenFile: (path: string) => boolean
  onOpenFile: (path: string) => void
  onQuoteFile: (path: string) => void
  /** 改动到此为止下面的「就这个 PR 聊聊」。 */
  onChat?: () => void
  /** 现在看第几部分（分了部分的才有意义）。 */
  part: number
  onPart: (index: number) => void
}) {
  const _t = useT(NS)
  const viewed = React.useMemo(() => new Set(pr.viewed), [pr.viewed])
  const total = layout.sections.length
  const paged = total > 1
  const current = Math.min(Math.max(part, 0), total - 1)
  const go = (index: number) => {
    onPart(index)
    // 换了部分：滚回这部分的开头（只在它已经滚出视野时）。
    window.setTimeout(() => onScrollTo(`[data-pr-part="${layout.sections[index]?.id}"]`), 0)
  }
  const shown = paged ? layout.sections.slice(current, current + 1) : layout.sections
  const last = !paged || current === total - 1
  const next = paged && !last ? layout.sections[current + 1] : undefined
  return (
    <div className="flex flex-col gap-8">
      {shown.map((section) => {
        const index = paged ? current : 0
        const seen = section.cards.filter((card) => viewed.has(card.key)).length
        return (
          <section key={section.id} data-pr-part={section.id} className="flex flex-col gap-2">
            {section.title ? (
              <>
                <div className="flex h-6 items-center gap-1 text-label text-muted-foreground">
                  {total > 1 ? (
                    <>
                      <TabHeaderButton
                        label={_t("part.prev")}
                        disabled={index === 0}
                        className="size-6"
                        onClick={() => go(index - 1)}
                      >
                        <ChevronLeftIcon />
                      </TabHeaderButton>
                      <span className="tabular-nums">
                        {_t("diff.linePrefix")} {index + 1}  {_t("part.ofPrefix")} {total}  {_t("part.ofSuffix")}</span>
                      <TabHeaderButton
                        label={_t("part.next")}
                        disabled={index === total - 1}
                        className="size-6"
                        onClick={() => go(index + 1)}
                      >
                        <ChevronRightIcon />
                      </TabHeaderButton>
                    </>
                  ) : null}
                  <Hint label={_t("part.viewedInPart")} side="top">
                    <span className="ml-auto flex items-center gap-1.5 tabular-nums">
                      {seen}/{section.cards.length}
                      <ProgressRing value={section.cards.length ? seen / section.cards.length : 0} />
                    </span>
                  </Hint>
                </div>
                <h3 className="flex items-start gap-2 text-lead leading-snug font-semibold text-foreground select-text">
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-caption font-semibold text-background tabular-nums">
                    {index + 1}
                  </span>
                  <span className="min-w-0">
                    <InlineCode text={section.title} />
                  </span>
                </h3>
                {section.body ? <PrMarkdown content={section.body} /> : null}
              </>
            ) : null}
            {section.cards.map((card) => (
              <FileCard
                key={card.key}
                entry={card}
                open={!collapsed.has(card.key)}
                viewed={viewed.has(card.key)}
                view={view}
                wrap={wrap}
                onToggle={() => onToggle(card.key)}
                onViewed={(on) => onViewed(card.key, on)}
                onOpenFile={canOpenFile(card.file.path) ? () => onOpenFile(card.file.path) : undefined}
                onQuote={() => onQuoteFile(card.file.path)}
              />
            ))}
          </section>
        )
      })}
      {next ? (
        <button
          type="button"
          onClick={() => go(current + 1)}
          className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-body text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-4"
        >
          <span className="text-muted-foreground">{_t("part.next")}</span>
          <span className="min-w-0 truncate">
            <InlineCode text={next.title ?? ""} />
          </span>
          <ChevronRightIcon className="shrink-0 text-muted-foreground" />
        </button>
      ) : null}
      {last ? <div className="flex flex-col items-center gap-3 pt-2">
        <div className="flex w-full items-center gap-3 text-label text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          <CircleCheckIcon className="size-4 text-success-ink" />
          <span className="h-px flex-1 bg-border" />
        </div>
        <span className="text-label text-muted-foreground">{_t("part.endOfChanges")}</span>
        {onChat ? (
          <button
            type="button"
            onClick={onChat}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-body text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-4"
          >
            <MessagesSquareIcon className="text-vivid-violet" />
            {_t("action.chatAboutPr")}</button>
        ) : null}
      </div> : null}
    </div>
  )
}
