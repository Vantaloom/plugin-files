import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
// 右侧「Git」卡片（2026-12-02 用户定）：
//   · 跟着当前会话所在的机器走（标题行标出不在本机的机器）；会话的工作文件夹不止一个，先扫出里面所有的仓库（含嵌在
//     里面的），顶上的仓库条切换；
//   · 一块「现在怎么样」：在哪个分支上（或者没在分支上）、和 GitHub 上差几个提交、几个文件改了没提交、合并到一半有冲突、
//     当前分支的拉取请求——每一句都是大白话，后面跟一个「交给 agent」的动作；
//   · 四页：改动 / 历史（提交图谱，release 版 IDE 窗口那套照抄）/ 分支 / 拉取请求。点拉取请求在对话的标签页里开它。
// 卡片上不直接动仓库：所有「做」都是往输入框里放一个 Git token（`@git:"仓库 · 东西"`）加一句话，用户补两句、回车交给
// agent。只知道「提交」是什么的人也能用、也不会在这里闯祸。

import * as React from "react"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CloudOffIcon,
  FolderGit2Icon,
  FolderIcon,
  GitBranchIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { useWorkbench } from "@vantaloom/workbench-kernel"

import { CompanionPanel } from "@vantaloom/plugin-sdk/plugins/companion/api"
import { useCurrentConversationId, useCurrentMachineName } from "@vantaloom/plugin-sdk/plugins/conversation/api"
import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { FILE_VIEWER_EVENTS } from "../../../builtin.workspace-files/ui/modules/file-viewer/extension-points"
import {
  GIT_OPERATION_LABEL,
  type GitFileChange,
  type GitRepo,
  type GitReposService,
  type GitScan,
  type GitStatus,
  useGitRepos,
  useGitValue,
} from "../modules/git-repos/api"
import {
  type PullRequest,
  PR_STATUS_LABEL,
  REVIEW_STATE_LABEL,
  reviewRoute,
} from "../../../builtin.pull-requests/ui/modules/pull-requests/api"
import { HeaderIconButton } from "@vantaloom/plugin-sdk/plugins/sidebar/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { MENU_CONTENT_CLASS, MenuValue } from "@vantaloom/plugin-sdk/shared/menu"
import { gitTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-token-parse"
import type { WorkbenchDragPayload } from "@vantaloom/plugin-sdk/plugins/drag-drop/api"

import { CommitDetailView, HistoryView } from "./history"
import { GIT_DRAGGING_INSET_CLASS, useAskAgent, useGitDragItem } from "./parts"
import { useOptionalPulls } from "./use-optional-pulls"
import { BranchesView, ChangesView, PullsView } from "./views"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

type GitPage = "changes" | "history" | "branches" | "pulls"

const NO_SCAN: GitScan = { state: "failed", message: MESSAGES.zh["empty.openConversation"] }

/** 每个会话上次看的是哪个仓库（切走再切回来还在那个仓库）。 */
const gitViews = { namespace: "builtin.git-repos.views", backendOnly: true }

export function GitCompanionPanel() {
  const _t = useT(NS)
  const conversationId = useCurrentConversationId()
  const machine = useCurrentMachineName()
  const service = useGitRepos()
  const scan = useGitValue(
    React.useCallback((s: GitReposService) => (conversationId ? s.scan(conversationId) : NO_SCAN), [conversationId])
  )
  const repos = scan.state === "ready" ? scan.repos : []
  const key = conversationId ?? ""
  const [history, updateHistory] = useUiState(gitViews, "repos",
    (raw): Array<{ key: string; id: string }> => Array.isArray(raw) ? raw.filter(item => typeof item?.id === "string") : [])
  const remembered = history.find(row => row.key === key)?.id
  const repo = repos.find((item) => item.id === remembered) ?? repos[0]
  const select = (id: string) => updateHistory(old => [...old.filter(item => item.key !== key), { key, id }].slice(-128))

  return (
    <CompanionPanel
      header={{
        panelId: "git",
        title: "Git",
        machine,
        children: conversationId ? (
          <HeaderIconButton label={_t("action.rescanRepos")} onClick={() => service.rescan(conversationId)}>
            <RefreshCwIcon />
          </HeaderIconButton>
        ) : null,
      }}
      scroll={false}
    >
      {!conversationId ? (
        <EmptyState compact description={_t("empty.openConversation")} className="h-full" />
      ) : scan.state === "scanning" ? (
        <PanelLoadingState label={_t("loading.scanning")} showBar delayMs={0} />
      ) : scan.state === "no-git" ? (
        <Notice icon={<TriangleAlertIcon />}>{_t("error.noGit")}</Notice>
      ) : scan.state === "failed" ? (
        <Notice icon={<TriangleAlertIcon />}>{scan.message}</Notice>
      ) : !repo ? (
        <EmptyState
          compact
          description={
            <>
              {_t("empty.noRepos")}
              {scan.plainFolders.length ? _t("empty.checkedFolders", { folders: scan.plainFolders.join(", ") }) : ""}
            </>
          }
          className="h-full"
        />
      ) : (
        <RepoView
          key={repo.id}
          conversationId={key}
          repo={repo}
          repos={repos}
          plainFolders={scan.plainFolders}
          onSelect={select}
          onRescan={() => service.rescan(key)}
        />
      )}
    </CompanionPanel>
  )
}

function Notice({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-body text-muted-foreground [&>svg]:size-5">
      {icon}
      <p>{children}</p>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 一个仓库                                                                       */
/* -------------------------------------------------------------------------- */

const NO_PULLS: readonly PullRequest[] = []

function RepoView({
  conversationId,
  repo,
  repos,
  plainFolders,
  onSelect,
  onRescan,
}: {
  conversationId: string
  repo: GitRepo
  repos: readonly GitRepo[]
  plainFolders: readonly string[]
  onSelect: (id: string) => void
  onRescan: () => void
}) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const status = useGitValue(React.useCallback((s: GitReposService) => s.status(repo.id), [repo.id]))
  const statusLoading = useGitValue(
    React.useCallback((s: GitReposService) => s.isStatusLoading?.(repo.id) ?? false, [repo.id])
  )
  const allPulls = useOptionalPulls()
  const pulls = React.useMemo(
    () => (repo.remote && allPulls ? allPulls.filter((pull) => pull.repo === repo.remote!.slug) : NO_PULLS),
    [allPulls, repo.remote]
  )
  const ask = useAskAgent(conversationId, repo)
  const [savedPages, updatePages] = useUiState(gitViews, "pages",
    (raw): Array<{ repo: string; page: GitPage }> => Array.isArray(raw) ? raw.filter(item => typeof item?.repo === "string") : [])
  const picked = savedPages.find(item => item.repo === repo.id)?.page ?? "history"
  const setPage = (page: GitPage) => updatePages(old => [...old.filter(item => item.repo !== repo.id), { repo: repo.id, page }].slice(-128))
  const page = picked === "pulls" && !allPulls ? "history" : picked
  const [commit, setCommit] = React.useState<string>()
  const [focus, setFocus] = React.useState<{ hash: string; nonce: number }>()

  const openPullInGroup = React.useCallback(
    (targetGroupId: string, number: number) => {
      if (!targetGroupId) return
      ctx.tabs.ensureGroup(targetGroupId)
      ctx.tabs.setPaneOpen(true)
      if (!ctx.tabs.getLayout().fits) ctx.tabs.setPeek(true)
      ctx.emit(CONVERSATION_EVENTS.openPullRequest, targetGroupId, number)
    },
    [ctx]
  )
  const openPull = (number: number) => openPullInGroup(conversationId, number)
  const go = (next: GitPage) => {
    setPage(next)
    setCommit(undefined)
  }

  const openDiffTabInGroup = React.useCallback(
    (targetGroupId: string, change: GitFileChange, commitHash?: string) => {
      if (!targetGroupId) return
      ctx.tabs.ensureGroup(targetGroupId)
      ctx.tabs.setPaneOpen(true)
      if (!ctx.tabs.getLayout().fits) ctx.tabs.setPeek(true)
      ctx.emit(FILE_VIEWER_EVENTS.openDiffTab, targetGroupId, {
        path: change.path,
        repoId: repo.id,
        repoName: repo.name,
        rootId: repo.workspaceRoot,
        commitHash,
        additions: change.additions,
        deletions: change.deletions,
        binary: change.binary,
      })
    },
    [ctx, repo.id, repo.name, repo.workspaceRoot]
  )
  const openDiffTab = (change: GitFileChange, commitHash?: string) =>
    openDiffTabInGroup(conversationId, change, commitHash)

  if (!status) {
    if (statusLoading) {
      return <PanelLoadingState label={_t("loading.status")} detail={repo.name} showBar />
    }
    return <Notice icon={<TriangleAlertIcon />}>{_t("error.statusUnavailable")}</Notice>
  }

  const activePulls = pulls.filter((pull) => pull.status === "open" || pull.status === "draft").length
  const pages: Array<{ id: GitPage; label: string; count?: number; alert?: boolean }> = [
    { id: "changes", label: _t("tab.changes"), count: status.changes.length || undefined, alert: Boolean(status.operation?.conflicts.length) },
    { id: "history", label: _t("tab.history") },
    { id: "branches", label: _t("tab.branches") },
    ...(repo.remote && allPulls ? [{ id: "pulls" as const, label: _t("tab.pullRequests"), count: activePulls || undefined }] : []),
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-2">
        <RepoPicker repo={repo} repos={repos} branch={status.branch} plainFolders={plainFolders} onSelect={onSelect} onRescan={onRescan} />
        <StatusBlock
          repo={repo}
          status={status}
          pulls={pulls}
          ask={ask}
          onOpenPull={openPull}
          onOpenPullInGroup={openPullInGroup}
          onOpenChangesInGroup={
            repo.workspaceRoot
              ? (targetGroupId) => {
                  ctx.tabs.ensureGroup(targetGroupId)
                  ctx.tabs.setPaneOpen(true)
                  if (!ctx.tabs.getLayout().fits) ctx.tabs.setPeek(true)
                  const firstPath = status.changes[0]?.path ?? ""
                  ctx.emit(CONVERSATION_EVENTS.openDiff, targetGroupId, {
                    name: firstPath ? firstPath.slice(firstPath.lastIndexOf("/") + 1) : repo.name,
                    path: firstPath,
                  })
                }
              : undefined
          }
          onShowChanges={() => go("changes")}
          onOpenReview={(pull) => ctx.shell.navigate(reviewRoute(pull))}
        />
        <div role="tablist" aria-label="Git" className="mt-2 flex items-center gap-0.5 border-b border-border pb-1.5">
          {pages.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={page === item.id}
              onClick={() => go(item.id)}
              className={cn(
                "flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                page === item.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              )}
            >
              {item.label}
              {item.count !== undefined ? (
                <span className={cn("text-label tabular-nums", item.alert ? "text-destructive" : "text-muted-foreground")}>{item.count}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2">
        {page === "changes" ? (
          <ChangesView
            repo={repo}
            status={status}
            ask={ask}
            onOpenDiffTab={(change) => openDiffTab(change)}
            onDropOpenDiffTab={(groupId, change) => openDiffTabInGroup(groupId, change)}
            onOpenInTab={
              repo.workspaceRoot
                ? (path) => {
                    ctx.tabs.setPaneOpen(true)
                    ctx.emit(CONVERSATION_EVENTS.openDiff, conversationId, { name: path.slice(path.lastIndexOf("/") + 1), path })
                  }
                : undefined
            }
          />
        ) : page === "history" ? (
          commit ? (
            <CommitDetailView
              repo={repo}
              hash={commit}
              status={status}
              pulls={pulls}
              onBack={() => setCommit(undefined)}
              onOpenPull={openPull}
              onOpenDiffTab={(commitHash, file) => openDiffTab(file, commitHash)}
              onDropOpenDiffTab={(groupId, commitHash, file) => openDiffTabInGroup(groupId, file, commitHash)}
              ask={ask}
            />
          ) : (
            <HistoryView key={focus?.nonce} repo={repo} status={status} focusHash={focus?.hash} onOpenCommit={setCommit} ask={ask} />
          )
        ) : page === "branches" ? (
          <BranchesView
            repo={repo}
            status={status}
            pulls={pulls}
            ask={ask}
            onOpenPull={openPull}
            onShow={(hash) => {
              go("history")
              setFocus({ hash, nonce: Date.now() })
            }}
          />
        ) : (
          <PullsView
            repoName={repo.name}
            pulls={pulls}
            host={repo.remote?.host ?? _t("tab.remotes")}
            ask={ask}
            onOpenPull={openPull}
            onOpenPullInGroup={openPullInGroup}
          />
        )}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 仓库条                                                                         */
/* -------------------------------------------------------------------------- */

function repoLocation(repo: GitRepo): string {
  return repo.relative ? `${repo.folder}/${repo.relative}` : repo.folder
}

function RepoPicker({
  repo,
  repos,
  branch,
  plainFolders,
  onSelect,
  onRescan,
}: {
  repo: GitRepo
  repos: readonly GitRepo[]
  branch?: string
  plainFolders: readonly string[]
  onSelect: (id: string) => void
  onRescan: () => void
}) {
  const _t = useT(NS)
  const [open, setOpen] = React.useState(false)
  const nested = repo.relative ? repo.relative.slice(0, repo.relative.lastIndexOf("/") + 1) : ""
  const dragId = `git-repo:${repo.id}`
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLButtonElement>(dragId, () => ({
    id: dragId,
    title: repo.name,
    iconKind: "git",
    composerToken: gitTokenRaw(repo.name),
  }))
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next && shouldSuppressClick()) return
        setOpen(next)
      }}
    >
      <Hint label={repo.path} side="bottom" disabled={open}>
        <DropdownMenuTrigger asChild>
          <button
            ref={ref}
            type="button"
            onPointerDown={onPointerDown}
            className={cn(
              "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40 aria-expanded:bg-muted/60",
              isBeingDragged && GIT_DRAGGING_INSET_CLASS
            )}
          >
            <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 items-baseline truncate text-body">
              {repo.relative ? <span className="truncate text-muted-foreground">{`${repo.folder}/${nested}`}</span> : null}
              <span className="shrink-0 font-medium text-foreground">{repo.name}</span>
            </span>
            <span className="min-w-2 flex-1" />
            {repos.length > 1 ? (
              <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{repos.length}  {_t("repo.countSuffix")}</span>
            ) : null}
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
      </Hint>
      <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
        {repos.map((item) => (
          <Hint key={item.id} label={item.path} side="left" sideOffset={8}>
            <DropdownMenuItem onSelect={() => onSelect(item.id)}>
              <FolderGit2Icon />
              <span className="flex-1 truncate">{repoLocation(item)}</span>
              {item.id === repo.id ? (
                <>
                  {branch ? <MenuValue>{branch}</MenuValue> : null}
                  <CheckIcon className="text-foreground" />
                </>
              ) : null}
            </DropdownMenuItem>
          </Hint>
        ))}
        {plainFolders.map((folder) => (
          <Hint key={folder} label={_t("repo.nonGit")} side="left" sideOffset={8}>
            <DropdownMenuItem disabled>
              <FolderIcon />
              <span className="flex-1 truncate">{folder}</span>
              <MenuValue>{_t("repo.notRepo")}</MenuValue>
            </DropdownMenuItem>
          </Hint>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onRescan}>
          <RefreshCwIcon />
          {_t("action.rescan")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/* -------------------------------------------------------------------------- */
/* 现在怎么样                                                                     */
/* -------------------------------------------------------------------------- */

type Tone = "plain" | "quiet" | "warning" | "danger"

const TONE: Record<Tone, string> = {
  plain: "text-muted-foreground",
  quiet: "text-success-ink",
  warning: "text-warning-ink",
  danger: "text-destructive",
}

function StatusLine({
  icon,
  tone = "plain",
  children,
  action,
  onClick,
  title,
  dragId,
  buildDragPayload,
}: {
  icon: React.ReactNode
  tone?: Tone
  children: React.ReactNode
  /** 后面那个「交给 agent」的动作：往输入框里放 token + 一句话。 */
  action?: { label: string; run: () => void; title: string }
  onClick?: () => void
  title?: string
  dragId?: string
  buildDragPayload?: () => WorkbenchDragPayload | null
}) {
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLDivElement>(
    dragId,
    buildDragPayload
  )
  return (
    <Hint label={title} side="left">
      <div
        ref={ref}
        role={onClick ? "button" : undefined}
        tabIndex={onClick ? 0 : undefined}
        onPointerDown={onPointerDown}
        onClick={
          onClick
            ? (event) => {
                if (shouldSuppressClick()) {
                  event.preventDefault()
                  return
                }
                onClick()
              }
            : undefined
        }
        onKeyDown={
          onClick
            ? (event) => {
                if (event.key === "Enter") onClick()
              }
            : undefined
        }
        className={cn(
          "flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-body outline-none",
          (onClick || buildDragPayload) && "cursor-pointer hover:bg-muted/60 focus-visible:bg-muted/60",
          isBeingDragged && GIT_DRAGGING_INSET_CLASS
        )}
      >
        <span className={cn("flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5", TONE[tone])}>{icon}</span>
        <span className={cn("min-w-0 flex-1 truncate", tone === "danger" ? "text-destructive" : "text-foreground")}>{children}</span>
        {action ? (
          <Hint label={action.title} side="left">
            <button
              type="button"
              aria-label={action.label}
              onClick={(event) => {
                event.stopPropagation()
                action.run()
              }}
              className="h-6 shrink-0 rounded-md border border-border px-2 text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {action.label}
            </button>
          </Hint>
        ) : null}
      </div>
    </Hint>
  )
}

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-label">{children}</span>
}

function StatusBlock({
  repo,
  status,
  pulls,
  ask,
  onOpenPull,
  onOpenPullInGroup,
  onOpenChangesInGroup,
  onShowChanges,
  onOpenReview,
}: {
  repo: GitRepo
  status: GitStatus
  pulls: readonly PullRequest[]
  ask: (what?: string, phrase?: string) => void
  onOpenPull: (number: number) => void
  onOpenPullInGroup?: (groupId: string, number: number) => void
  onOpenChangesInGroup?: (groupId: string) => void
  onShowChanges: () => void
  onOpenReview: (pull: PullRequest) => void
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const host = repo.remote?.host
  const branchWhat = status.branch ? _t("ref.branch", { name: status.branch }) : undefined
  const pull = status.branch
    ? (pulls.find((item) => item.head === status.branch && (item.status === "open" || item.status === "draft")) ??
      pulls.find((item) => item.head === status.branch))
    : undefined
  const handOff = (label: string, what: string | undefined, phrase: string) => ({
    label,
    title: _t("hint.sendToComposer"),
    run: () => ask(what, phrase),
  })
  const conflictWhat = status.operation
    ? _t("conflict.kind", { kind: tl(GIT_OPERATION_LABEL[status.operation.kind]) })
    : ""
  const detachedWhat = status.headTag
    ? _t("detached.at", { ref: status.headTag })
    : _t("detached.at", { ref: status.head.slice(0, 7) })

  return (
    <div className="mt-1 flex flex-col">
      {status.operation ? (
        <StatusLine
          icon={<TriangleAlertIcon />}
          tone="danger"
          action={handOff(_t("action.resolveConflicts"), conflictWhat, _t("prompt.resolveConflicts"))}
          onClick={onShowChanges}
          title={status.operation.conflicts.join("\n")}
          dragId={`git-status:${repo.id}:conflict`}
          buildDragPayload={() => ({
            id: `git-status:${repo.id}:conflict`,
            title: conflictWhat,
            iconKind: "git",
            composerToken: gitTokenRaw(repo.name, conflictWhat),
            canDropOnTabs: Boolean(onOpenChangesInGroup),
            tabDropLabel: _t("drag.openChangesInTab"),
            onDropToTabs: onOpenChangesInGroup,
          })}
        >
          {_t("status.inProgressPrefix")}{tl(GIT_OPERATION_LABEL[status.operation.kind])}，{status.operation.conflicts.length} {_t("status.conflictFilesSuffix")}
        </StatusLine>
      ) : null}

      {status.branch ? (
        <StatusLine
          icon={<GitBranchIcon />}
          title={status.base ? _t("status.branchedFrom", { base: status.base }) : undefined}
          dragId={`git-status:${repo.id}:branch:${status.branch}`}
          buildDragPayload={() => ({
            id: `git-status:${repo.id}:branch:${status.branch}`,
            title: status.branch!,
            iconKind: "git",
            composerToken: gitTokenRaw(repo.name, branchWhat),
          })}
        >
          {_t("status.onBranchPrefix")} <Mono>{status.branch}</Mono> {_t("status.onBranchSuffix")}
          {status.base ? <span className="text-muted-foreground"> {_t("status.branchedFromPrefix")} <Mono>{status.base}</Mono> {_t("status.branchedFromSuffix")}</span> : null}
        </StatusLine>
      ) : (
        <StatusLine
          icon={<TriangleAlertIcon />}
          tone="warning"
          title={_t("status.detachedHint")}
          action={
            status.defaultBranch
              ? handOff(
                  _t("action.returnToBranch", { branch: status.defaultBranch }),
                  detachedWhat,
                  _t("prompt.returnToBranch", { branch: status.defaultBranch })
                )
              : undefined
          }
          dragId={`git-status:${repo.id}:detached`}
          buildDragPayload={() => ({
            id: `git-status:${repo.id}:detached`,
            title: status.headTag ?? status.head.slice(0, 7),
            iconKind: "git",
            composerToken: gitTokenRaw(repo.name, detachedWhat),
          })}
        >
          {_t("status.detachedPrefix")} <Mono>{status.headTag ?? status.head.slice(0, 7)}</Mono>
        </StatusLine>
      )}

      {host && status.branch ? (
        !status.upstream ? (
          <StatusLine
            icon={<CloudOffIcon />}
            tone="warning"
            action={handOff(_t("action.pushEllipsis"), branchWhat, _t("prompt.firstPush", { host }))}
          >
            {_t("status.unpushedBranchPrefix")} {host}
          </StatusLine>
        ) : status.ahead && status.behind ? (
          <StatusLine
            icon={<ArrowUpDownIcon />}
            tone="warning"
            action={handOff(_t("action.syncEllipsis"), branchWhat, _t("prompt.sync", { host }))}
          >
            {_t("status.aheadPrefix")} {status.ahead} {_t("status.aheadMid")}{host} {_t("status.behindMid")} {status.behind} {_t("status.behindUnit")}
          </StatusLine>
        ) : status.ahead ? (
          <StatusLine icon={<ArrowUpIcon />} tone="warning" action={handOff(_t("action.pushEllipsis"), branchWhat, _t("prompt.push", { host }))}>
            {status.ahead} {_t("status.unpushedCommitsSuffix")} {host}
          </StatusLine>
        ) : status.behind ? (
          <StatusLine icon={<ArrowDownIcon />} action={handOff(_t("action.pullEllipsis"), branchWhat, _t("prompt.pull", { host }))}>
            {host} {_t("status.remoteAheadMid")} {status.behind} {_t("status.remoteAheadSuffix")}
          </StatusLine>
        ) : (
          <StatusLine icon={<CheckIcon />} tone="quiet">
            <span className="text-muted-foreground">{_t("status.upToDatePrefix")} {host} {_t("status.upToDateSuffix")}</span>
          </StatusLine>
        )
      ) : null}

      {status.changes.length ? (
        <StatusLine
          icon={<CircleDotIcon />}
          tone="warning"
          onClick={onShowChanges}
          title={_t("hint.viewInChangesTab")}
          action={handOff(_t("action.commitEllipsis"), _t("label.uncommittedChanges"), _t("prompt.commitChanges"))}
          dragId={`git-status:${repo.id}:changes`}
          buildDragPayload={() => ({
            id: `git-status:${repo.id}:changes`,
            title: `${status.changes.length} ${_t("status.uncommittedFilesSuffix")}`,
            iconKind: "git",
            composerToken: gitTokenRaw(repo.name, _t("label.uncommittedChanges")),
            canDropOnTabs: Boolean(onOpenChangesInGroup),
            tabDropLabel: _t("drag.openChangesInTab"),
            onDropToTabs: onOpenChangesInGroup,
          })}
        >
          {status.changes.length} {_t("status.uncommittedFilesSuffix")}
        </StatusLine>
      ) : (
        <StatusLine icon={<CheckIcon />} tone="quiet">
          <span className="text-muted-foreground">{_t("status.clean")}</span>
        </StatusLine>
      )}

      {pull ? (
        <StatusLine
          icon={<PrStatusIcon status={pull.status} />}
          onClick={() => onOpenPull(pull.number)}
          title={_t("pr.openTabHint", { number: pull.number, title: pull.title })}
          dragId={`git-status:${repo.id}:pr:${pull.number}`}
          buildDragPayload={() => ({
            id: `git-status:${repo.id}:pr:${pull.number}`,
            title: `#${pull.number} ${pull.title}`,
            iconKind: "git",
            composerToken: gitTokenRaw(repo.name, `PR #${pull.number}`),
            canDropOnTabs: Boolean(onOpenPullInGroup),
            tabDropLabel: _t("drag.openPrInTab"),
            onDropToTabs: onOpenPullInGroup ? (gid) => onOpenPullInGroup(gid, pull.number) : undefined,
          })}
          action={
            pull.review
              ? { label: _t("pr.viewReviewState", { state: tl(REVIEW_STATE_LABEL[pull.review.state]) }), title: _t("hint.openReviewPage"), run: () => onOpenReview(pull) }
              : pull.status === "open" || pull.status === "draft"
                ? handOff(_t("action.reviewEllipsis"), `PR #${pull.number}`, _t("prompt.reviewPr"))
                : undefined
          }
        >
          <span className="text-muted-foreground">#{pull.number}</span> {pull.title}
          <span className="text-muted-foreground"> · {tl(PR_STATUS_LABEL[pull.status])}</span>
        </StatusLine>
      ) : null}
    </div>
  )
}
