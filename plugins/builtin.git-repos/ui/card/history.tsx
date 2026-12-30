// 「历史」：提交图谱（release 版 IDE 窗口的图谱布局与画法，照抄），一行 = 图谱 · 分支 / 标签 · 提交说明 · 没推送的标记 · 时间。
// 点一行进到这个提交的详情（卡片窄，就地展开会把图谱线截断，所以是「进去 / 返回」）：完整说明、谁什么时候、提交号、
// 对应的拉取请求、改了哪些文件（点开看逐行差异），以及几件「交给 agent」的事——都是往输入框里放一个 Git token 加一句话，
// 不在这里直接动仓库。

import * as React from "react"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  BotIcon,
  CherryIcon,
  ChevronDownIcon,
  CloudIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchPlusIcon,
  MessageCircleQuestionIcon,
  MessageSquareQuoteIcon,
  Undo2Icon,
} from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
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

import { type GitCommit, type GitFileChange, type GitRef, type GitRepo, type GitReposService, type GitStatus, useGitValue } from "../modules/git-repos/api"
import type { PullRequest } from "../../../builtin.pull-requests/ui/modules/pull-requests/api"
import { CodeDiffSkeleton, OverlayLoadingBar, PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { gitTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-token-parse"
import { layoutCommitGraph, type GraphRow as CommitGraphRow } from "./graph"

/** 历史一行的高度（ROW_CLASS 的 h-7）：按块渲染时没挂上的块按它留位。 */
const HISTORY_ROW_PX = 28
import { GraphCell, graphColumnWidth } from "./graph-cell"
import {
  FileChangeRow,
  formatFullTime,
  GIT_DRAGGING_INSET_CLASS,
  GroupLabel,
  HashChip,
  PersonAvatar,
  RefBadge,
  ROW_CLASS,
  RowAction,
  TimeLabel,
  useGitDragItem,
} from "./parts"
import { PrChip } from "./pr-chip"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

const NO_COMMITS: readonly GitCommit[] = []
const MAX_BADGES = 2

/** 行上要显示的引用：本地分支和它在远程上的同名分支指着同一个提交时并成一个（分支徽章里带一朵云）。 */
function visibleRefs(refs: readonly GitRef[]): Array<GitRef & { synced?: boolean }> {
  const locals = new Set(refs.filter((ref) => ref.kind === "branch").map((ref) => ref.name))
  const out: Array<GitRef & { synced?: boolean }> = []
  for (const ref of refs) {
    if (ref.kind === "remote") {
      const local = ref.name.replace(/^[^/]+\//, "")
      if (locals.has(local)) continue
    }
    if (ref.kind === "branch") {
      const synced = refs.some((other) => other.kind === "remote" && other.name.replace(/^[^/]+\//, "") === ref.name)
      out.push({ ...ref, synced })
    } else out.push(ref)
  }
  // 当前分支在最前，标签在最后。
  return out.sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)) || Number(a.kind === "tag") - Number(b.kind === "tag"))
}

export function HistoryView({
  repo,
  status,
  focusHash,
  onOpenCommit,
  ask,
}: {
  repo: GitRepo
  status: GitStatus
  /** 从「分支」点过来：滚到这个提交、闪一下。 */
  focusHash?: string
  onOpenCommit: (hash: string) => void
  ask: (what?: string, phrase?: string) => void
}) {
  const _t = useT(NS)
  const commits = useGitValue(React.useCallback((service: GitReposService) => service.log(repo.id), [repo.id])) ?? NO_COMMITS
  const logProgress = useGitValue(
    React.useCallback((service: GitReposService) => service.logProgress?.(repo.id), [repo.id])
  )
  const layout = React.useMemo(() => layoutCommitGraph(commits), [commits])
  const indexed = React.useMemo(() => commits.map((commit, index) => ({ commit, index })), [commits])
  const width = graphColumnWidth(layout.maxLanes)
  const unpushed = React.useMemo(() => new Set(status.unpushed), [status.unpushed])
  const incoming = React.useMemo(() => new Set(status.incoming), [status.incoming])
  const listRef = React.useRef<HTMLDivElement>(null)
  const [flash, setFlash] = React.useState<string>()

  React.useEffect(() => {
    if (!focusHash) return
    const find = () => listRef.current?.querySelector<HTMLElement>(`[data-commit="${focusHash}"]`)
    const row = find()
    let settle = 0
    if (row) row.scrollIntoView({ block: "center" })
    else {
      // 历史按块渲染，离得远的提交还不在页面上：先按它在整份里的位置滚到大致地方，那一块挂上以后再对准。
      const list = listRef.current
      const scroller = list?.closest<HTMLElement>(".overflow-y-auto")
      const index = commits.findIndex((commit) => commit.hash === focusHash)
      if (list && scroller && index >= 0) {
        scroller.scrollTop = Math.max(0, list.offsetTop + index * HISTORY_ROW_PX - scroller.clientHeight / 2)
        settle = window.setTimeout(() => find()?.scrollIntoView({ block: "center" }), 120)
      }
    }
    setFlash(focusHash)
    const timer = window.setTimeout(() => setFlash(undefined), 1400)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(settle)
    }
    // commits 变了不重滚（只在点过来的那一下滚）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusHash])

  if (!commits.length) {
    if (logProgress?.loading) {
      return (
        <PanelLoadingState
          label={_t("loading.history")}
          detail={logProgress.total > 0 ? `${logProgress.loaded} / ${logProgress.total}` : undefined}
          loaded={logProgress.loaded}
          total={logProgress.total}
          showBar
        />
      )
    }
    if (logProgress?.error) {
      return <EmptyState compact description={_t("error.historyLoadFailed", { message: logProgress.error })} />
    }
    return <EmptyState compact description={_t("empty.noCommits")} />
  }

  return (
    <div ref={listRef} role="list" aria-label={_t("section.history")}>
      {logProgress?.error ? (
        <div className="mx-2 mb-1.5 rounded-md border border-destructive/35 bg-destructive/10 px-2.5 py-1.5 text-label text-destructive">
          {_t("error.historyLoadFailed", { message: logProgress.error })}
        </div>
      ) : null}
      <div
        aria-hidden={!logProgress?.loading}
        className={cn(
          "pointer-events-none sticky top-0 z-10 h-0 overflow-visible transition-opacity ease-smooth-out",
          logProgress?.loading ? "opacity-100 duration-150" : "opacity-0 duration-150"
        )}
      >
        <OverlayLoadingBar active={Boolean(logProgress?.loading)} loaded={logProgress?.loaded} total={logProgress?.total} />
        {logProgress?.loading ? (
          <div className="absolute top-1.5 right-1 rounded-md border border-border/60 bg-background/90 px-1.5 py-0.5 font-mono text-micro text-muted-foreground tabular-nums shadow-xs backdrop-blur-xs">
            {_t("loading.historyStreaming")} · {logProgress.total > 0 ? `${logProgress.loaded} / ${logProgress.total}` : `${logProgress.loaded}`}
          </div>
        ) : null}
      </div>
      {/* 几万条提交：按块渲染，只有看得见的附近是真行。 */}
      <ChunkedRows
        items={indexed}
        rowEstimate={HISTORY_ROW_PX}
        render={({ commit, index }) => (
          <HistoryCommitRow
            key={commit.hash}
            repo={repo}
            commit={commit}
            row={layout.rows[index]!}
            width={width}
            isHead={commit.hash === status.head}
            isUnpushed={unpushed.has(commit.hash)}
            isIncoming={incoming.has(commit.hash)}
            flashed={flash === commit.hash}
            onOpenCommit={onOpenCommit}
            ask={ask}
          />
        )}
      />
    </div>
  )
}

function HistoryCommitRow({
  repo,
  commit,
  row,
  width,
  isHead,
  isUnpushed,
  isIncoming,
  flashed,
  onOpenCommit,
  ask,
}: {
  repo: GitRepo
  commit: GitCommit
  row: CommitGraphRow
  width: number
  isHead: boolean
  isUnpushed: boolean
  isIncoming: boolean
  flashed: boolean
  onOpenCommit: (hash: string) => void
  ask: (what?: string, phrase?: string) => void
}) {
  const _t = useT(NS)
  const refs = visibleRefs(commit.refs)
  const shown = refs.slice(0, MAX_BADGES)
  const hidden = refs.slice(MAX_BADGES)
  const merge = commit.parents.length > 1
  const what = _t("commit.ref", { hash: commit.shortHash })
  const dragId = `git-commit:${repo.id}:${commit.hash}`
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLDivElement>(dragId, () => ({
    id: dragId,
    title: `${commit.shortHash} · ${commit.subject}`,
    iconKind: "git",
    composerToken: gitTokenRaw(repo.name, what),
  }))

  return (
    <ContextMenu>
      <Hint
        label={`${commit.subject}\n${commit.author.name} · ${formatFullTime(commit.at)} · ${commit.shortHash}`}
        side="left"
      >
        <ContextMenuTrigger asChild>
          <div
            ref={ref}
            role="listitem"
            data-commit={commit.hash}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onClick={(event) => {
              if (shouldSuppressClick()) {
                event.preventDefault()
                return
              }
              onOpenCommit(commit.hash)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") onOpenCommit(commit.hash)
            }}
            className={cn(
              ROW_CLASS,
              "gap-1.5 pl-0",
              flashed && "bg-muted",
              isBeingDragged && GIT_DRAGGING_INSET_CLASS
            )}
          >
            <GraphCell row={row} width={width} head={isHead} />
            {shown.map((gitRef) => (
              <span key={`${gitRef.kind}:${gitRef.name}`} className="flex shrink-0 items-center">
                <RefBadge gitRef={gitRef} colorIndex={row.colorIndex} />
                {gitRef.synced ? (
                  <CloudIcon className="ml-0.5 size-3 text-muted-foreground/70" aria-label={_t("history.remoteRefHere", { name: gitRef.name })} />
                ) : null}
              </span>
            ))}
            {hidden.length ? (
              <Hint label={hidden.map((gitRef) => gitRef.name).join("、")} side="top">
                <span className="shrink-0 rounded-full border border-border/60 px-1.5 font-mono text-caption text-muted-foreground">
                  +{hidden.length}
                </span>
              </Hint>
            ) : null}
            <span className={cn("min-w-0 flex-1 truncate", merge ? "text-muted-foreground" : "text-foreground")}>{commit.subject}</span>
            {isUnpushed ? (
              <ArrowUpIcon className="size-3 shrink-0 text-warning-ink" aria-label={_t("badge.unpushed")} />
            ) : isIncoming ? (
              <ArrowDownIcon className="size-3 shrink-0 text-info-ink" aria-label={_t("badge.remoteNotPulled")} />
            ) : null}
            <TimeLabel at={commit.at} />
            <RowAction label={_t("action.addToChat")} onClick={() => ask(what)} />
          </div>
        </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent menuTarget={{ kind: "git.commit", id: commit.hash, scope: repo.id }} className="min-w-44">
        <ContextMenuItem onSelect={() => onOpenCommit(commit.hash)}>
          <ExternalLinkIcon />
          {_t("action.viewDetails")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => ask(what)}>
          <MessageSquareQuoteIcon />
          {_t("action.addToChat")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(commit.hash).then((ok) => {
              if (ok) toast(_t("copy.copiedFullHash"))
              else toast.error(_t("copy.failed"))
            })
          }}
        >
          <CopyIcon />
          {_t("copy.fullHash")}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(commit.subject).then((ok) => {
              if (ok) toast(_t("copy.copiedCommitMsg"))
              else toast.error(_t("copy.failed"))
            })
          }}
        >
          <CopyIcon />
          {_t("copy.commitMsg")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/* -------------------------------------------------------------------------- */
/* 一个提交                                                                       */
/* -------------------------------------------------------------------------- */

const AGENT_ASKS = [
  { icon: MessageCircleQuestionIcon, label: MESSAGES.zh["action.explainCommit"], phrase: MESSAGES.zh["prompt.explainCommit"] },
  { icon: Undo2Icon, label: MESSAGES.zh["action.revertCommit"], phrase: MESSAGES.zh["prompt.revertCommit"] },
  { icon: GitBranchPlusIcon, label: MESSAGES.zh["action.branchFromHere"], phrase: MESSAGES.zh["prompt.branchFromHere"] },
  { icon: CherryIcon, label: MESSAGES.zh["action.cherryPick"], phrase: MESSAGES.zh["prompt.cherryPick"] },
] as const

export function CommitDetailView({
  repo,
  hash,
  status,
  pulls,
  onBack,
  onOpenPull,
  onOpenDiffTab,
  onDropOpenDiffTab,
  ask,
}: {
  repo: GitRepo
  hash: string
  status: GitStatus
  pulls: readonly PullRequest[]
  onBack: () => void
  onOpenPull: (number: number) => void
  onOpenDiffTab?: (commitHash: string, file: GitFileChange) => void
  onDropOpenDiffTab?: (groupId: string, commitHash: string, file: GitFileChange) => void
  ask: (what?: string, phrase?: string) => void
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const detail = useGitValue(React.useCallback((service: GitReposService) => service.commit(repo.id, hash), [repo.id, hash]))
  const commitLoading = useGitValue(
    React.useCallback((service: GitReposService) => service.isCommitLoading?.(repo.id, hash) ?? false, [repo.id, hash])
  )
  if (!detail) {
    return (
      <div>
        <BackRow onBack={onBack} />
        {commitLoading ? (
          <CodeDiffSkeleton label={_t("loading.commit")} detail={hash.slice(0, 7)} lines={5} compact />
        ) : (
          <p className="px-2 py-6 text-center text-body text-muted-foreground">{_t("error.commitNotFound")}</p>
        )}
      </div>
    )
  }
  const { commit, files } = detail
  const branchRefs = commit.refs.filter((ref) => ref.kind === "branch").map((ref) => ref.name)
  const numberInSubject = /#(\d+)/.exec(commit.subject)?.[1]
  const pull =
    pulls.find((item) => branchRefs.includes(item.head)) ??
    (numberInSubject ? pulls.find((item) => item.number === Number(numberInSubject)) : undefined)
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  const what = _t("commit.ref", { hash: commit.shortHash })
  return (
    <div>
      <BackRow onBack={onBack} />
      <div className="px-2 pt-1 pb-3">
        <h3 className="text-body font-medium text-foreground">{commit.subject}</h3>
        {commit.body ? <p className="mt-1 text-xs whitespace-pre-wrap text-muted-foreground">{commit.body}</p> : null}
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <PersonAvatar person={commit.author} />
            <span className="truncate text-foreground">{commit.author.name}</span>
          </span>
          <span>{formatFullTime(commit.at)}</span>
          <HashChip hash={commit.hash} repoName={repo.name} />
          {status.unpushed.includes(commit.hash) ? (
            <Hint label={_t("status.localOnlyUnpushed")} side="top">
              <span className="flex items-center gap-0.5 text-warning-ink">
                <ArrowUpIcon className="size-3" />
                {_t("badge.unpushed")}</span>
            </Hint>
          ) : status.incoming.includes(commit.hash) ? (
            <Hint label={_t("status.remoteUnpulled")} side="top">
              <span className="flex items-center gap-0.5 text-info-ink">
                <ArrowDownIcon className="size-3" />
                {_t("badge.notPulled")}</span>
            </Hint>
          ) : null}
        </div>
        {commit.refs.length || pull ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {visibleRefs(commit.refs).map((ref) => (
              <RefBadge key={`${ref.kind}:${ref.name}`} gitRef={ref} />
            ))}
            {pull ? <PrChip pull={pull} onOpen={() => onOpenPull(pull.number)} /> : null}
          </div>
        ) : null}
        <div className="mt-3 flex items-center gap-1">
          <button
            type="button"
            onClick={() => ask(what)}
            className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
          >
            <MessageSquareQuoteIcon />
            {_t("action.addToChat")}</button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 aria-expanded:bg-muted [&_svg]:size-3.5"
              >
                <BotIcon />
                {_t("action.handToAgent")}<ChevronDownIcon className="text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
              {AGENT_ASKS.map((item) => (
                <DropdownMenuItem key={item.label} onSelect={() => ask(what, tl(item.phrase))}>
                  <item.icon />
                  {tl(item.label)}…
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <GroupLabel action={<DiffStat additions={additions} deletions={deletions} />}>{_t("commit.changedPrefix")} {files.length}  {_t("commit.filesSuffix")}</GroupLabel>
      <ChunkedRows items={files} rowEstimate={HISTORY_ROW_PX} render={(file) => (
        <FileChangeRow
          key={file.path}
          repoId={repo.id}
          repoName={repo.name}
          commitHash={commit.hash}
          change={file}
          onQuote={() => ask(_t("commit.fileRef", { hash: commit.shortHash, path: file.path }))}
          onOpenDiffTab={onOpenDiffTab ? () => onOpenDiffTab(commit.hash, file) : undefined}
          onDropOpenDiffTab={
            onDropOpenDiffTab
              ? (groupId) => onDropOpenDiffTab(groupId, commit.hash, file)
              : undefined
          }
        />
      )} />
    </div>
  )
}

function BackRow({ onBack }: { onBack: () => void }) {
  const _t = useT(NS)
  return (
    <button
      type="button"
      onClick={onBack}
      className="mb-1 flex h-7 items-center gap-1 rounded-md px-2 text-label text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
    >
      <ArrowLeftIcon />
      {_t("tab.history")}</button>
  )
}
