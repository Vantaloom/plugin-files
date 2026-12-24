import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
// 拉取请求的「文档」：标签页里的「拉取请求」标签和左轨「审查」的信息页共用这一份（照 Devin 的 PR 页）——
//   标题块（大标题 → 状态 · 作者 · 时间 · 文件数 · 增删 → 分支）→（标签里：合并状态卡）→ 子页条（吸顶）→ 子页：
//     说明：agent 的分析 → 说明（长的折起来，「展开全部」）→ 分部分的改动（文件卡里是逐行差异）→ 改动到此为止（→ 就这个 PR 聊聊）
//     讨论：评论时间线 + 写评论（评论 / 批准 / 请求修改）
//     问题：审查找到的（只在标签里；审查页把它放在右边那一栏）
//     提交
// variant="tab" 铺满标签宽；variant="page" 居中一栏、正文大一号（审查页）。

import * as React from "react"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleCheckIcon,
  CircleXIcon,
  Columns2Icon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
  WrapTextIcon,
} from "lucide-react"

import { Button } from "@vantaloom/ui/components/button"
import { DiffStat } from "@vantaloom/ui/components/diff-stat"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import type { DiffView } from "../../../builtin.workspace-files/ui/modules/file-viewer/api"
import {
  MERGE_METHOD_LABEL,
  type PrBug,
  type PrMergeMethod,
  type PullRequest,
  PR_STATUS_LABEL,
  usePullRequests,
} from "../modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { useWorkspaceFiles, useWorkspaceFilesValue } from "../../../builtin.workspace-files/ui/modules/workspace-files/api"
import { Menu, MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeaderButton, TabHeaderSpacer } from "@vantaloom/plugin-sdk/shared/tab-header"

import { AnalysisBlock, ago, CopyButton, PersonAvatar } from "./parts"
import { PrBugsView, PrCommitsView } from "./pr-bugs-commits"
import { layoutChanges, PrChangesView } from "./pr-changes"
import { DescriptionSection, PrDiscussionView } from "./pr-summary"
import { t, useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

type PrPage = "changes" | "discussion" | "bugs" | "commits"

/** 窄于这个宽度不给「并排」（两栏挤不下代码）。 */
const SPLIT_MIN_WIDTH = 640

const STATUS_TEXT_CLASS: Record<PullRequest["status"], string> = {
  open: "text-success-ink",
  draft: "text-muted-foreground",
  merged: "text-vivid-violet",
  closed: "text-destructive",
}

/** 状态胶囊的底色（和字同一个颜色，淡一档）。 */
const STATUS_PILL_CLASS: Record<PullRequest["status"], string> = {
  open: "bg-success/10",
  draft: "bg-muted",
  merged: "bg-vivid-violet/10",
  closed: "bg-destructive/10",
}

function Dot() {
  return (
    <span aria-hidden className="text-muted-foreground/60">
      ·
    </span>
  )
}

export function BranchChip({ name }: { name: string }) {
  const _t = useT(NS)
  return (
    <span className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted pr-0.5 pl-2 font-mono text-label text-muted-foreground">
      <Hint label={name} side="top">
        <span className="truncate">{name}</span>
      </Hint>
      <CopyButton text={name} what={_t("field.branchName")} />
    </span>
  )
}

/** 标题块：大标题 → 状态 · 作者 · 时间 · 文件数 · 增删 → 两个分支。 */
export function PrOverview({ pr, className }: { pr: PullRequest; className?: string }) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  return (
    <div className={className}>
      <h1 className="text-xl leading-snug font-semibold text-foreground select-text">{pr.title}</h1>
      <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-label text-muted-foreground">
        <span className={cn("flex h-5 items-center gap-1 rounded-full px-1.5 font-medium", STATUS_TEXT_CLASS[pr.status], STATUS_PILL_CLASS[pr.status])}>
          <PrStatusIcon status={pr.status} className="size-3.5" />
          {tl(PR_STATUS_LABEL[pr.status])}
        </span>
        <Dot />
        <span className="flex items-center gap-1.5">
          <PersonAvatar person={pr.author} className="size-4" />
          <span className="text-foreground">{pr.author.name}</span>
        </span>
        <Dot />
        <span>
          {pr.status === "merged" && pr.mergedMinutesAgo !== undefined
            ? pr.mergedMinutesAgo < 1
              ? _t("merge.justMerged")
              : _t("merge.mergedAt", { time: ago(pr.mergedMinutesAgo) })
            : _t("merge.openedAt", { time: ago(pr.createdMinutesAgo) })}
        </span>
        <Dot />
        <span className="tabular-nums">{pr.files.length}  {_t("diff.filesUnit")}</span>
        <DiffStat additions={pr.additions} deletions={pr.deletions} className="text-label" />
      </div>
      <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-1.5">
        <BranchChip name={pr.base} />
        <ArrowLeftIcon aria-label={_t("merge.into")} className="size-3.5 shrink-0 text-muted-foreground" />
        <BranchChip name={pr.head} />
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 合并状态卡                                                                    */
/* -------------------------------------------------------------------------- */

export function CheckIcon({ state }: { state: PullRequest["checks"][number]["state"] }) {
  if (state === "pass") return <CircleCheckIcon className="size-3.5 shrink-0 text-success-ink" />
  if (state === "fail") return <CircleXIcon className="size-3.5 shrink-0 text-destructive" />
  return <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-info-ink" />
}

export function formatSeconds(seconds: number) {
  return seconds < 60
    ? t(NS, "duration.seconds", { seconds })
    : t(NS, "duration.minSec", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}

export function checksSummary(pr: PullRequest): { text: string; tone: "ok" | "fail" | "running" | "none" } {
  const failed = pr.checks.filter((check) => check.state === "fail").length
  const running = pr.checks.filter((check) => check.state === "running").length
  const passed = pr.checks.length - failed - running
  if (pr.checks.length === 0) return { text: t(NS, "checks.none"), tone: "none" }
  if (failed) return { text: t(NS, "checks.failedCount", { failed }), tone: "fail" }
  if (running) return { text: t(NS, "checks.passedRunning", { passed, running }), tone: "running" }
  return { text: t(NS, "checks.allPassed", { passed }), tone: "ok" }
}

function mergeHeadline(pr: PullRequest): { text: string; Icon: React.ComponentType<{ className?: string }>; className: string } {
  if (pr.status === "merged") return { text: t(NS, "state.merged"), Icon: GitMergeIcon, className: "text-vivid-violet" }
  if (pr.status === "closed") return { text: t(NS, "state.closedUnmerged"), Icon: GitPullRequestClosedIcon, className: "text-destructive" }
  if (pr.status === "draft") return { text: t(NS, "state.draftHint"), Icon: GitBranchIcon, className: "text-muted-foreground" }
  const summary = checksSummary(pr)
  if (summary.tone === "fail") return { text: t(NS, "state.checksFailed"), Icon: CircleXIcon, className: "text-destructive" }
  if (summary.tone === "running") return { text: t(NS, "state.checksRunning"), Icon: LoaderCircleIcon, className: "text-info-ink" }
  return { text: t(NS, "state.mergeable"), Icon: GitMergeIcon, className: "text-success-ink" }
}

function MergeBox({ pr, className }: { pr: PullRequest; className?: string }) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const service = usePullRequests()
  // 还能动的（开着 / 草稿）默认展开；合了 / 关了的收着，要看检查再点开。
  const [open, setOpen] = React.useState(pr.status === "open" || pr.status === "draft")
  const [method, setMethod] = React.useState<PrMergeMethod>("squash")
  const headline = mergeHeadline(pr)
  const summary = checksSummary(pr)
  return (
    <div className={cn("overflow-hidden rounded-lg border border-border", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex h-9 w-full items-center gap-2 px-3 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
      >
        <headline.Icon className={cn("size-4 shrink-0", headline.className, headline.Icon === LoaderCircleIcon && "animate-spin")} />
        <span className="min-w-0 truncate text-body font-medium text-foreground">{headline.text}</span>
        <ChevronDownIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-180")} />
        <span className="ml-auto shrink-0 text-label text-muted-foreground">{summary.text}</span>
      </button>
      {open ? (
        <div className="border-t border-border">
          {pr.checks.length ? (
            <div className="px-1 py-1">
              {pr.checks.map((check) => (
                <div key={check.name} className="flex h-7 items-center gap-2 px-2 text-label">
                  <CheckIcon state={check.state} />
                  <span className="min-w-0 truncate text-foreground">{check.name}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                    {check.state === "running" ? _t("status.running") : check.state === "fail" ? _t("status.failed") : ""}
                    {check.seconds !== undefined ? `${check.state === "fail" ? " · " : ""}${formatSeconds(check.seconds)}` : ""}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <div className={cn("flex min-h-10 flex-wrap items-center gap-2 px-3 py-1.5", pr.checks.length && "border-t border-border")}>
            {pr.status === "merged" ? (
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-label text-muted-foreground">
                <span className="text-foreground">{pr.mergedBy ?? _t("actor.someone")}</span>
                {_t("merge.mergedInto")}<span className="font-mono">{pr.base}</span>
                {pr.mergeSha ? (
                  <>
                    <Dot />
                    {_t("field.commits")}<span className="flex items-center gap-0.5 font-mono">
                      {pr.mergeSha}
                      <CopyButton text={pr.mergeSha} what={_t("commit.hash")} />
                    </span>
                  </>
                ) : null}
              </span>
            ) : pr.status === "closed" ? (
              <>
                <span className="text-label text-muted-foreground">{_t("merge.closedReopenHint")}</span>
                <Button size="sm" variant="outline" className="ml-auto" onClick={() => service.reopen(pr.number)}>
                  <RotateCcwIcon />
                  {_t("action.reopen")}</Button>
              </>
            ) : pr.status === "draft" ? (
              <Button size="sm" className="ml-auto" onClick={() => service.markReady(pr.number)}>
                {_t("action.readyForReview")}</Button>
            ) : (
              <>
                {summary.tone === "fail" ? (
                  <span className="text-label text-destructive">{_t("merge.failedChecksWarn")}</span>
                ) : null}
                <div className="ml-auto flex">
                  <Button size="sm" className="rounded-r-none" onClick={() => service.merge(pr.number, method)}>
                    <GitMergeIcon />
                    {tl(MERGE_METHOD_LABEL[method])}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon-sm" aria-label={_t("merge.selectMethod")} className="rounded-l-none border-l border-background/20">
                        <ChevronDownIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
                      {(Object.keys(MERGE_METHOD_LABEL) as PrMergeMethod[]).map((option) => (
                        <Menu.ChoiceItem
                          key={option}
                          label={tl(MERGE_METHOD_LABEL[option])}
                          selected={method === option}
                          closeOnSelect
                          onSelect={() => setMethod(option)}
                        />
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 标签                                                                          */
/* -------------------------------------------------------------------------- */

function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T | null>(null)
  const [width, setWidth] = React.useState(0)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

export interface PrDocumentHandle {
  /** 到「说明」里这个问题所在的文件卡（展开它、滚过去）。 */
  jumpToBug: (bug: PrBug) => void
}

export const PrDocument = React.forwardRef<
  PrDocumentHandle,
  {
    pr: PullRequest
    /** 会话（打开文件、引用都在这一组里）。 */
    groupId: string
    variant: "tab" | "page"
    /** 往这个会话的输入框里加一段（「引用文件」）。 */
    quote: (text: string) => void
    /** 改动到此为止下面的「就这个 PR 聊聊」（审查页切到对话）。 */
    onChat?: () => void
  }
>(function PrDocument({ pr, groupId, variant, quote, onChat }, ref) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const service = usePullRequests()
  const page = variant === "page"
  const [current, setCurrent] = React.useState<PrPage>("changes")
  /** 分了部分时现在看第几部分（一次只显示一部分）。 */
  const [part, setPart] = React.useState(0)
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(() => new Set(pr.viewed))
  const binding = { namespace: "builtin.pull-requests.view" }
  const [diffView, setDiffView] = useUiState(binding, "view", (v): DiffView => v === "split" ? "split" : "unified")
  const [wrap, setWrap] = useUiState(binding, "wrap", v => v !== false)
  const [scrollRef, width] = useElementWidth<HTMLDivElement>()
  const barRef = React.useRef<HTMLDivElement>(null)
  const changes = React.useMemo(() => layoutChanges(pr), [pr])

  // 「打开文件」只给工作区里真有的文件（只有当前分支那一个拉取请求的文件在工作区里）。
  const root = useWorkspaceFilesValue(React.useCallback((files) => files.roots(groupId)[0], [groupId]))
  const workspace = useWorkspaceFiles()
  const canOpenFile = React.useCallback(
    (path: string) => {
      if (!root || (pr.status !== "open" && pr.status !== "draft")) return false
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
      return Boolean(workspace.list(root.id, dir)?.some((entry) => entry.path === path && entry.kind === "file"))
    },
    [pr.status, root, workspace]
  )

  const scrollTo = React.useCallback(
    (selector: string) => {
      const container = scrollRef.current
      const target = container?.querySelector<HTMLElement>(selector)
      if (!container || !target) return
      // 只滚自己的滚动区（scrollIntoView 会连带滚外面的祖先）；吸顶的子页条不挡住目标。
      const top =
        target.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop -
        (barRef.current?.offsetHeight ?? 0) -
        8
      container.scrollTo({ top, behavior: "smooth" })
    },
    [scrollRef]
  )

  const jumpToBug = React.useCallback(
    (bug: PrBug) => {
      const key = changes.bugCard.get(bug.id)
      setCurrent("changes")
      if (!key) return
      const owner = changes.sections.findIndex((section) => section.cards.some((card) => card.key === key))
      if (owner >= 0) setPart(owner)
      setCollapsed((now) => {
        if (!now.has(key)) return now
        const next = new Set(now)
        next.delete(key)
        return next
      })
      // 等「说明」子页画出来再滚。
      window.setTimeout(() => scrollTo(`[data-pr-bug="${bug.id}"]`), 50)
    },
    [changes, scrollTo]
  )
  React.useImperativeHandle(ref, () => ({ jumpToBug }), [jumpToBug])

  const cardKeys = changes.sections.flatMap((section) => section.cards.map((card) => card.key))
  const allCollapsed = cardKeys.length > 0 && cardKeys.every((key) => collapsed.has(key))
  const attention = pr.bugs.filter((bug) => bug.state === "attention").length
  const pages: Array<{ id: PrPage; label: string; count?: number; alert?: boolean }> = [
    { id: "changes", label: _t("section.description") },
    { id: "discussion", label: _t("section.discussion"), count: pr.comments.length || undefined },
    ...(page ? [] : [{ id: "bugs" as const, label: _t("section.issues"), count: attention || pr.bugs.length || undefined, alert: attention > 0 }]),
    { id: "commits", label: _t("field.commits"), count: pr.commits.length },
  ]
  const narrow = width > 0 && width < SPLIT_MIN_WIDTH
  const column = page ? "mx-auto w-full max-w-3xl px-8" : "px-4"

  return (
    <div ref={scrollRef} className={cn("min-h-0 flex-1 overflow-y-auto", page && "vtl-pr-page")}>
      <PrOverview pr={pr} className={cn(column, page ? "pt-8" : "pt-4")} />
      {page ? null : <MergeBox key={pr.status} pr={pr} className="mx-4 mt-3" />}
      <div
        ref={barRef}
        className={cn(
          "sticky top-0 z-10 flex h-11 items-center gap-0.5 bg-background",
          page ? cn(column, "mt-4") : "mt-2 border-b border-border px-3"
        )}
      >
        {pages.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={current === item.id}
            onClick={() => setCurrent(item.id)}
            className={cn(
              "vtl-press flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              current === item.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            )}
          >
            {item.label}
            {item.count !== undefined ? (
              <span className={cn("text-label tabular-nums", item.alert ? "text-warning-ink" : "text-muted-foreground")}>
                {item.count}
              </span>
            ) : null}
          </button>
        ))}
        <TabHeaderSpacer />
        {current === "changes" ? (
          <>
            <TabHeaderButton
              label={allCollapsed ? _t("action.expandAll") : _t("action.collapseAll")}
              disabled={cardKeys.length === 0}
              onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(cardKeys))}
            >
              {allCollapsed ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
            </TabHeaderButton>
            {narrow ? null : (
              <TabHeaderButton
                label={diffView === "split" ? _t("diff.splitHint") : _t("diff.unifiedHint")}
                pressed={diffView === "split"}
                onClick={() => setDiffView(() => diffView === "split" ? "unified" : "split")}
              >
                <Columns2Icon />
              </TabHeaderButton>
            )}
            <TabHeaderButton
              label={wrap ? _t("diff.wrapOnHint") : _t("diff.wrapOffHint")}
              pressed={wrap}
              onClick={() => setWrap(value => !value)}
            >
              <WrapTextIcon />
            </TabHeaderButton>
          </>
        ) : null}
      </div>
      <div className={cn(column, "pt-3", page ? "pb-16" : "pb-6")}>
        {current === "changes" ? (
          <div className="flex flex-col gap-6">
            {pr.analysis ? <AnalysisBlock content={pr.analysis} /> : null}
            <DescriptionSection pr={pr} />
            <PrChangesView
              pr={pr}
              layout={changes}
              view={narrow ? "unified" : diffView}
              wrap={wrap}
              collapsed={collapsed}
              onToggle={(key) =>
                setCollapsed((now) => {
                  const next = new Set(now)
                  if (next.has(key)) next.delete(key)
                  else next.add(key)
                  return next
                })
              }
              onViewed={(key, viewed) => {
                service.setViewed(pr.number, key, viewed)
                // 标了已看就收起来（和 GitHub 一样），取消已看再展开。
                setCollapsed((now) => {
                  const next = new Set(now)
                  if (viewed) next.add(key)
                  else next.delete(key)
                  return next
                })
              }}
              onScrollTo={scrollTo}
              canOpenFile={canOpenFile}
              onOpenFile={(path) => ctx.emit(CONVERSATION_EVENTS.openFile, groupId, { name: path, path })}
              onQuoteFile={(path) => quote(`@"${path}" `)}
              onChat={onChat}
              part={part}
              onPart={setPart}
            />
          </div>
        ) : current === "discussion" ? (
          <PrDiscussionView pr={pr} />
        ) : current === "bugs" ? (
          <PrBugsView pr={pr} onJump={jumpToBug} />
        ) : (
          <PrCommitsView pr={pr} />
        )}
      </div>
    </div>
  )
})
