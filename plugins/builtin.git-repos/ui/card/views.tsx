// 「改动」「分支」「拉取请求」三页。都是拿来看的：点一行看详情（逐行差异 / 在历史里找到它 / 开拉取请求标签），
// 要做的事（提交、切分支、合并、删分支……）只往输入框里放一个 Git token 加一句话，由 agent 去做。

import * as React from "react"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  CheckIcon,
  CloudOffIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitMergeIcon,
  HistoryIcon,
  LogInIcon,
  MessageSquareQuoteIcon,
  MoreHorizontalIcon,
  ScanEyeIcon,
  Trash2Icon,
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

import { type GitBranch, type GitFileChange, type GitRepo, type GitReposService, type GitStatus, useGitValue } from "../modules/git-repos/api"
import type { PullRequest } from "../../../builtin.pull-requests/ui/modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { gitTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-token-parse"
import {
  FileChangeRow,
  GIT_DRAGGING_INSET_CLASS,
  GroupLabel,
  ROW_CLASS,
  RowAction,
  TimeLabel,
  useGitDragItem,
} from "./parts"
import { PrChip } from "./pr-chip"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

type Ask = (what?: string, phrase?: string) => void

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState compact description={children} />
}

/* -------------------------------------------------------------------------- */
/* 改动                                                                           */
/* -------------------------------------------------------------------------- */

export function ChangesView({
  repo,
  status,
  ask,
  onOpenInTab,
  onOpenDiffTab,
  onDropOpenDiffTab,
}: {
  repo: GitRepo
  status: GitStatus
  ask: Ask
  /** 这个仓库就是会话的工作根时：在「改动」标签里看全部（大一点、能并排看）。 */
  onOpenInTab?: (path: string) => void
  onOpenDiffTab?: (change: GitFileChange) => void
  onDropOpenDiffTab?: (groupId: string, change: GitFileChange) => void
}) {
  const _t = useT(NS)
  const { changes } = status
  const conflicts = new Set(status.operation?.conflicts ?? [])
  if (!changes.length) return <Empty>{_t("changes.empty")}</Empty>
  const additions = changes.reduce((sum, change) => sum + change.additions, 0)
  const deletions = changes.reduce((sum, change) => sum + change.deletions, 0)
  return (
    <div>
      <GroupLabel
        action={
          <span className="flex items-center gap-1">
            <DiffStat additions={additions} deletions={deletions} />
            <ToolbarButton label={_t("hint.addChangesToChat")} onClick={() => ask(_t("label.uncommittedChanges"))}>
              <MessageSquareQuoteIcon />
            </ToolbarButton>
            {onOpenInTab ? (
              <ToolbarButton label={_t("hint.openChangesTab")} onClick={() => onOpenInTab(changes[0]!.path)}>
                <FileDiffIcon />
              </ToolbarButton>
            ) : null}
          </span>
        }
      >
        {changes.length}  {_t("changes.uncommittedCountSuffix")}</GroupLabel>
      {/* 几千个改动：按块渲染。 */}
      <ChunkedRows items={changes} rowEstimate={28} render={(change) => (
        <FileChangeRow
          key={change.path}
          repoId={repo.id}
          repoName={repo.name}
          change={change}
          conflict={conflicts.has(change.path)}
          onQuote={() => ask(_t("change.ref", { path: change.path }))}
          onOpenDiffTab={onOpenDiffTab ? () => onOpenDiffTab(change) : undefined}
          onDropOpenDiffTab={
            onDropOpenDiffTab ? (groupId) => onDropOpenDiffTab(groupId, change) : undefined
          }
        />
      )} />
    </div>
  )
}

function ToolbarButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Hint label={label} side="top">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="grid size-6 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
      >
        {children}
      </button>
    </Hint>
  )
}

/* -------------------------------------------------------------------------- */
/* 分支                                                                           */
/* -------------------------------------------------------------------------- */

const NO_BRANCHES: readonly GitBranch[] = []

export function BranchesView({
  repo,
  status,
  pulls,
  ask,
  onShow,
  onOpenPull,
}: {
  repo: GitRepo
  status: GitStatus
  pulls: readonly PullRequest[]
  ask: Ask
  /** 点一个分支：到「历史」里它的最新提交那。 */
  onShow: (hash: string) => void
  onOpenPull: (number: number) => void
}) {
  const _t = useT(NS)
  const branches = useGitValue(React.useCallback((service: GitReposService) => service.branches(repo.id), [repo.id])) ?? NO_BRANCHES
  const branchesLoading = useGitValue(
    React.useCallback((service: GitReposService) => service.isBranchesLoading?.(repo.id) ?? false, [repo.id])
  )
  if (!branches.length && branchesLoading) {
    return <PanelLoadingState label={_t("loading.branches")} showBar compact />
  }
  const local = branches.filter((branch) => !branch.remoteOnly)
  const remote = branches.filter((branch) => branch.remoteOnly)
  const host = repo.remote?.host ?? _t("tab.remotes")
  const row = (branch: GitBranch) => (
    <BranchRow
      key={branch.name}
      repoName={repo.name}
      branch={branch}
      host={host}
      current={branch.current}
      currentName={status.branch}
      pull={pulls.find((item) => item.head === branch.name)}
      ask={ask}
      onShow={() => onShow(branch.tip)}
      onOpenPull={onOpenPull}
    />
  )
  return (
    <div>
      <GroupLabel>{_t("branches.local")}</GroupLabel>
      <ChunkedRows items={local} rowEstimate={28} render={row} />
      {remote.length ? (
        <>
          <GroupLabel>{_t("branches.remoteOnlyPrefix")} {host}  {_t("branches.remoteOnlySuffix")}</GroupLabel>
          <ChunkedRows items={remote} rowEstimate={28} render={row} />
        </>
      ) : null}
    </div>
  )
}

function BranchRow({
  repoName,
  branch,
  host,
  current,
  currentName,
  pull,
  ask,
  onShow,
  onOpenPull,
}: {
  repoName: string
  branch: GitBranch
  host: string
  current: boolean
  currentName?: string
  pull?: PullRequest
  ask: Ask
  onShow: () => void
  onOpenPull: (number: number) => void
}) {
  const _t = useT(NS)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const what = _t("ref.branch", { name: branch.name })
  const dragId = `git-branch:${repoName}:${branch.name}`
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLDivElement>(dragId, () => ({
    id: dragId,
    title: branch.name,
    iconKind: "git",
    composerToken: gitTokenRaw(repoName, what),
  }))
  const asks = branch.remoteOnly
    ? [{ icon: LogInIcon, label: _t("action.fetchBranch"), phrase: _t("prompt.fetchAndCheckout", { host }) }]
    : current
      ? []
      : [
          { icon: LogInIcon, label: _t("action.checkoutBranch"), phrase: _t("prompt.checkoutBranch") },
          { icon: GitMergeIcon, label: _t("action.mergeInto", { target: currentName ?? _t("branch.currentFallback") }), phrase: _t("prompt.mergeInto", { target: currentName ?? _t("branch.currentFallback") }) },
          { icon: Trash2Icon, label: _t("action.deleteBranch"), phrase: _t("prompt.deleteBranch") },
        ]
  return (
    <ContextMenu>
      <Hint label={branch.name} side="left" disabled={menuOpen}>
        <ContextMenuTrigger asChild>
          <div
            ref={ref}
            role="button"
            tabIndex={0}
            onPointerDown={onPointerDown}
            onClick={(event) => {
              if (shouldSuppressClick()) {
                event.preventDefault()
                return
              }
              onShow()
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") onShow()
            }}
            className={cn(ROW_CLASS, isBeingDragged && GIT_DRAGGING_INSET_CLASS)}
          >
            {current ? (
              <CheckIcon className="size-3.5 shrink-0 text-foreground" aria-label={_t("hint.currentBranch")} />
            ) : (
              <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className={cn("min-w-0 truncate font-mono text-label", current ? "font-semibold text-foreground" : "text-foreground/90")}>
              {branch.name}
            </span>
            {pull ? <PrChip pull={pull} onOpen={() => onOpenPull(pull.number)} /> : null}
            <span className="min-w-2 flex-1" />
            {!branch.remoteOnly && !branch.upstream ? (
              <CloudOffIcon className="size-3 shrink-0 text-muted-foreground" aria-label={_t("branch.unpushedTo", { host })} />
            ) : null}
            {branch.ahead ? (
              <Hint label={_t("branch.aheadOf", { count: branch.ahead, host })} side="top">
                <span className="shrink-0 font-mono text-caption text-warning-ink tabular-nums">
                  ↑{branch.ahead}
                </span>
              </Hint>
            ) : null}
            {branch.behind ? (
              <Hint label={_t("branch.behindOf", { count: branch.behind, host })} side="top">
                <span className="shrink-0 font-mono text-caption text-info-ink tabular-nums">
                  ↓{branch.behind}
                </span>
              </Hint>
            ) : null}
            <TimeLabel at={branch.at} />
            <RowAction label={_t("action.addToChat")} onClick={() => ask(what)} />
            {asks.length ? (
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <Hint label={_t("action.handToAgent")} side="top" disabled={menuOpen}>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={_t("action.handToAgent")}
                      onClick={(event) => event.stopPropagation()}
                      className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/row:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 aria-expanded:opacity-100 [&_svg]:size-3.5"
                    >
                      <MoreHorizontalIcon />
                    </button>
                  </DropdownMenuTrigger>
                </Hint>
                <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS} onClick={(event) => event.stopPropagation()}>
                  {asks.map((item) => (
                    <DropdownMenuItem key={item.label} onSelect={() => ask(what, item.phrase)}>
                      <item.icon />
                      {item.label}…
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent menuTarget={{ kind: "git.branch", id: branch.name, scope: repoName }} className="min-w-44">
        <ContextMenuItem onSelect={onShow}>
          <HistoryIcon />
          {_t("action.viewInHistory")}</ContextMenuItem>
        <ContextMenuItem onSelect={() => ask(what)}>
          <MessageSquareQuoteIcon />
          {_t("action.addToChat")}</ContextMenuItem>
        {asks.length ? (
          <>
            <ContextMenuSeparator />
            {asks.map((item) => (
              <ContextMenuItem key={item.label} onSelect={() => ask(what, item.phrase)}>
                <item.icon />
                {item.label}…
              </ContextMenuItem>
            ))}
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(branch.name).then((ok) => {
              if (ok) toast.success(_t("copy.copiedBranch"))
              else toast.error(_t("copy.failed"))
            })
          }}
        >
          <CopyIcon />
          {_t("copy.branch")}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/* -------------------------------------------------------------------------- */
/* 拉取请求                                                                        */
/* -------------------------------------------------------------------------- */

export function PullsView({
  repoName,
  pulls,
  host,
  ask,
  onOpenPull,
  onOpenPullInGroup,
}: {
  repoName?: string
  pulls: readonly PullRequest[]
  host: string
  ask: Ask
  onOpenPull: (number: number) => void
  onOpenPullInGroup?: (groupId: string, number: number) => void
}) {
  const _t = useT(NS)
  if (!pulls.length) return <Empty>{_t("pr.emptyPrefix")} {host}  {_t("pr.emptySuffix")}</Empty>
  const active = pulls.filter((pull) => pull.status === "open" || pull.status === "draft")
  const done = pulls.filter((pull) => pull.status === "merged" || pull.status === "closed")
  const row = (pull: PullRequest) => (
    <PullRowItem
      key={pull.number}
      repoName={repoName}
      pull={pull}
      ask={ask}
      onOpenPull={onOpenPull}
      onOpenPullInGroup={onOpenPullInGroup}
    />
  )
  return (
    <div>
      {active.length ? (
        <>
          <GroupLabel>{_t("pr.open")}</GroupLabel>
          <ChunkedRows items={active} rowEstimate={28} render={row} />
        </>
      ) : null}
      {done.length ? (
        <>
          <GroupLabel>{_t("pr.closed")}</GroupLabel>
          <ChunkedRows items={done} rowEstimate={28} render={row} />
        </>
      ) : null}
    </div>
  )
}

function PullRowItem({
  repoName,
  pull,
  ask,
  onOpenPull,
  onOpenPullInGroup,
}: {
  repoName?: string
  pull: PullRequest
  ask: Ask
  onOpenPull: (number: number) => void
  onOpenPullInGroup?: (groupId: string, number: number) => void
}) {
  const _t = useT(NS)
  const dragId = repoName ? `git-pr:${repoName}:${pull.number}` : undefined
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLDivElement>(
    dragId,
    repoName
      ? () => ({
          id: dragId!,
          title: `#${pull.number} ${pull.title}`,
          iconKind: "git",
          composerToken: gitTokenRaw(repoName, `PR #${pull.number}`),
          canDropOnTabs: Boolean(onOpenPullInGroup),
          tabDropLabel: _t("drag.openPrInTab"),
          onDropToTabs: onOpenPullInGroup
            ? (groupId) => onOpenPullInGroup(groupId, pull.number)
            : undefined,
        })
      : undefined
  )
  return (
    <ContextMenu>
      <Hint label={`#${pull.number} ${pull.title}`} side="left">
        <ContextMenuTrigger asChild>
          <div
            ref={ref}
            role="button"
            tabIndex={0}
            onPointerDown={onPointerDown}
            onClick={(event) => {
              if (shouldSuppressClick()) {
                event.preventDefault()
                return
              }
              onOpenPull(pull.number)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") onOpenPull(pull.number)
            }}
            className={cn(ROW_CLASS, isBeingDragged && GIT_DRAGGING_INSET_CLASS)}
          >
            <PrStatusIcon status={pull.status} />
            <span className="min-w-0 flex-1 truncate text-foreground">{pull.title}</span>
            <span className="shrink-0 font-mono text-caption text-muted-foreground">#{pull.number}</span>
            <TimeLabel at={Date.now() - (pull.mergedMinutesAgo ?? pull.createdMinutesAgo) * 60_000} />
            {(pull.status === "open" || pull.status === "draft") && !pull.review ? (
              <RowAction label={_t("action.askAgentReview")} onClick={() => ask(`PR #${pull.number}`, _t("prompt.reviewPr"))}>
                <ScanEyeIcon />
              </RowAction>
            ) : null}
            <RowAction label={_t("action.addToChat")} onClick={() => ask(`PR #${pull.number}`)} />
          </div>
        </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent menuTarget={{ kind: "git.pull", id: String(pull.number), scope: repoName }} className="min-w-44">
        <ContextMenuItem onSelect={() => onOpenPull(pull.number)}>
          <ExternalLinkIcon />
          {_t("action.openInTab")}
        </ContextMenuItem>
        {(pull.status === "open" || pull.status === "draft") && !pull.review ? (
          <ContextMenuItem onSelect={() => ask(`PR #${pull.number}`, _t("prompt.reviewPr"))}>
            <ScanEyeIcon />
            {_t("action.askAgentReview")}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => ask(`PR #${pull.number}`)}>
          <MessageSquareQuoteIcon />
          {_t("action.addToChat")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(`#${pull.number}`).then((ok) => {
              if (ok) toast.success(_t("copy.copiedPrNumber", { number: pull.number }))
              else toast.error(_t("copy.failed"))
            })
          }}
        >
          <CopyIcon />
          {_t("copy.number")}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(pull.title).then((ok) => {
              if (ok) toast.success(_t("copy.copiedTitle"))
              else toast.error(_t("copy.failed"))
            })
          }}
        >
          <CopyIcon />
          {_t("copy.title")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
