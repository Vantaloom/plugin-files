// 左轨「审查」（2026-12-02 用户定）：长得和「会话」一样——标题行 + 右上角的按钮，下面一节一节的列表。
//   · 标题行：审查设置（先占位：以后在这里定拉取请求提过来之后怎么处理——人放行还是自动开工、用什么模型……）+「…」视图菜单
//     （排序 / 筛选 / 分组 / 属性可见性，和会话同一个菜单）；**没有「发起审查」**——只能在会话右侧的 Git 卡片里让 agent 发起，
//     发起了就出现在这里；
//   · 列表：审查中 → 待审查 → 待合并（审完了、拉取请求还开着）→ 已归档（拉取请求合了或关了，审没审完都算，默认收着）。
//   · 点一行到审查页（/reviews/<号>/c/<审查会话>）：标题前面的开关切「信息 / 对话」。
// 数据只经服务 pullRequests（有 review 的那些）。

import * as React from "react"
import {
  ArchiveIcon,
  ArrowDown01Icon,
  BotIcon,
  CircleDashedIcon,
  ClockArrowDownIcon,
  ClockArrowUpIcon,
  CopyIcon,
  FolderGit2Icon,
  GitMergeIcon,
  GitPullRequestIcon,
  HashIcon,
  ListIcon,
  LoaderCircleIcon,
  UserIcon,
} from "lucide-react"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { MarqueeText } from "@vantaloom/ui/components/marquee-text"
import { cn } from "@vantaloom/ui/lib/utils"
import { useShellState, useWorkbench } from "@vantaloom/workbench-kernel"

import {
  type PullRequest,
  type PullRequestsService,
  reviewRoute,
  usePullRequestsValue,
} from "../modules/pull-requests/api"
import {
  CollapsibleRegion,
  PanelHeaderSeam,
  Section,
  useFlyoutRetain,
  useSavedView,
  type ViewConfig,
  ViewMenu,
  type ViewState,
} from "@vantaloom/plugin-sdk/plugins/sidebar/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { formatAgo } from "@vantaloom/plugin-sdk/shared/time-ago"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"
import { REVIEW_UI_STATE, REVIEW_VIEW_KEY } from "./ui-state"

const selectAll = (service: PullRequestsService) => service.list()

function reviewConfig(repos: readonly string[]): ViewConfig {
  return {
    state: { binding: REVIEW_UI_STATE, key: REVIEW_VIEW_KEY },
    defaults: {
      sort: "recent",
      group: "status",
      filters: { repo: [], author: [], verdict: [] },
      appearance: { number: true, lastActive: true, compact: false },
      revealChildren: false,
    },
    sortOptions: {
      recent: { label: t(NS, "sort.newest"), icon: ClockArrowDownIcon },
      oldest: { label: t(NS, "sort.oldest"), icon: ClockArrowUpIcon },
      number: { label: t(NS, "sort.number"), icon: ArrowDown01Icon },
    },
    groupOptions: {
      status: { label: t(NS, "group.progress"), icon: LoaderCircleIcon },
      repo: { label: t(NS, "group.repo"), icon: FolderGit2Icon },
      none: { label: t(NS, "group.none"), icon: ListIcon },
    },
    filterCategories: [
      {
        key: "repo",
        label: t(NS, "group.repo"),
        icon: FolderGit2Icon,
        options: repos.map((repo) => ({ value: repo, label: repo, leading: <FolderGit2Icon className="text-muted-foreground" /> })),
      },
      {
        key: "author",
        label: t(NS, "filter.author"),
        icon: UserIcon,
        options: [
          { value: "agent", label: "agent", leading: <BotIcon className="text-vivid-violet" /> },
          { value: "human", label: t(NS, "filter.human"), leading: <UserIcon className="text-muted-foreground" /> },
        ],
      },
      {
        key: "verdict",
        label: t(NS, "filter.verdict"),
        icon: GitMergeIcon,
        options: [
          { value: "approve", label: t(NS, "verdict.approve"), leading: <GitMergeIcon className="text-success-ink" /> },
          { value: "changes", label: t(NS, "verdict.changes"), leading: <GitPullRequestIcon className="text-warning-ink" /> },
          { value: "none", label: t(NS, "verdict.pending"), leading: <CircleDashedIcon className="text-muted-foreground" /> },
        ],
      },
    ],
    visibilityItems: [
      { key: "number", label: t(NS, "sort.number") },
      { key: "lastActive", label: t(NS, "field.created") },
    ],
  }
}

const FILTERS: Record<string, (pr: PullRequest, value: string) => boolean> = {
  repo: (pr, value) => pr.repo === value,
  author: (pr, value) => pr.author.kind === value,
  verdict: (pr, value) => (value === "none" ? !pr.review?.verdict : pr.review?.verdict === value),
}

function passes(pr: PullRequest, filters: ViewState["filters"]): boolean {
  return Object.entries(FILTERS).every(([key, test]) => {
    const values = filters[key] ?? []
    return values.length === 0 || values.some((value) => test(pr, value))
  })
}

function sorted(list: PullRequest[], sort: string): PullRequest[] {
  const copy = [...list]
  if (sort === "number") copy.sort((a, b) => b.number - a.number)
  else if (sort === "oldest") copy.sort((a, b) => (b.review?.requestedMinutesAgo ?? 0) - (a.review?.requestedMinutesAgo ?? 0))
  else copy.sort((a, b) => (a.review?.requestedMinutesAgo ?? 0) - (b.review?.requestedMinutesAgo ?? 0))
  return copy
}

const archived = (pr: PullRequest) => pr.status === "merged" || pr.status === "closed"

/** 行首的点：审查中绿色在跳、待审查琥珀、审完了按结论（建议合并紫 / 要改橙）；归档的用拉取请求自己的状态图标。 */
function ReviewDot({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  if (archived(pr)) return <PrStatusIcon status={pr.status} className="size-3" />
  const review = pr.review!
  if (review.state === "reviewing") {
    return <span aria-label={_t("state.reviewing")} className="size-1.5 shrink-0 animate-pulse rounded-full bg-success" />
  }
  if (review.state === "waiting") {
    return (
      <Hint label={_t("state.waiting")} side="right">
        <span aria-label={_t("state.waiting")} className="size-1.5 shrink-0 rounded-full bg-warning" />
      </Hint>
    )
  }
  return (
    <Hint label={review.verdict === "changes" ? _t("state.doneChanges") : _t("state.doneApprove")} side="right">
      <span
        aria-label={_t("state.done")}
        className={cn("size-1.5 shrink-0 rounded-full", review.verdict === "changes" ? "bg-warning-ink" : "bg-vivid-violet")}
      />
    </Hint>
  )
}

function ReviewRow({ pr, active, appearance, onOpen }: { pr: PullRequest; active: boolean; appearance: ViewState["appearance"]; onOpen: () => void }) {
  const _t = useT(NS)
  const retain = useFlyoutRetain()
  return (
    <ContextMenu onOpenChange={retain}>
      <Hint label={`${pr.repo} #${pr.number} ${pr.title}`} side="right">
        <ContextMenuTrigger asChild>
          <button
            type="button"
            onClick={onOpen}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group flex w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left text-body data-[state=open]:bg-muted data-[state=open]:text-foreground",
              appearance.compact ? "py-0.5" : "py-1",
              active ? "bg-muted text-foreground" : archived(pr) ? "text-muted-foreground hover:bg-muted hover:text-foreground" : "text-foreground/80 hover:bg-muted hover:text-foreground"
            )}
          >
            <span className="flex size-3 shrink-0 items-center justify-center">
              <ReviewDot pr={pr} />
            </span>
            <MarqueeText className="flex-1">{pr.title}</MarqueeText>
            {appearance.number ? (
              <span className="shrink-0 font-mono text-micro leading-none text-muted-foreground/70 tabular-nums">#{pr.number}</span>
            ) : null}
            {appearance.lastActive && pr.review ? (
              <span className="shrink-0 text-micro leading-none text-muted-foreground/60 tabular-nums">{formatAgo(pr.review.requestedMinutesAgo)}</span>
            ) : null}
          </button>
        </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent menuTarget={{ kind: "review.item", id: String(pr.number), scope: pr.repo }} className={MENU_CONTENT_CLASS}>
        <ContextMenuItem onSelect={onOpen}>
          <GitPullRequestIcon />
          {_t("action.openReview")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() =>
            void copyTextToClipboard(`#${pr.number}`).then((ok) =>
              ok ? toast(_t("toast.copiedNumber")) : toast.error(_t("toast.copyFailed"))
            )
          }
        >
          <HashIcon />
          {_t("action.copyNumber")}</ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void copyTextToClipboard(pr.title).then((ok) =>
              ok ? toast(_t("toast.copiedTitle")) : toast.error(_t("toast.copyFailed"))
            )
          }
        >
          <CopyIcon />
          {_t("action.copyTitle")}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function ReviewInnerPanel() {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const shell = useShellState()
  const all = usePullRequestsValue(selectAll)
  const reviews = React.useMemo(() => all.filter((pr) => pr.review), [all])
  const repoKey = [...new Set(reviews.map((pr) => pr.repo))].sort().join("|")
  const config = React.useMemo(() => reviewConfig(repoKey ? repoKey.split("|") : []), [repoKey])
  const [view, setView] = useSavedView(config)
  const visible = sorted(
    reviews.filter((pr) => passes(pr, view.filters)),
    view.sort
  )
  const open = (pr: PullRequest) => {
    const route = reviewRoute(pr)
    ctx.shell.navigate(route)
    ctx.shell.record("review", `打开审查 #${pr.number} (${route})`)
  }
  const rows = (list: PullRequest[]) => (
    <div className={view.appearance.compact ? "space-y-px" : "space-y-0.5"}>
      {list.map((pr) => (
        <ReviewRow
          key={pr.number}
          pr={pr}
          active={shell.currentRoute.startsWith(`/reviews/${pr.number}`)}
          appearance={view.appearance}
          onOpen={() => open(pr)}
        />
      ))}
    </div>
  )
  const active = visible.filter((pr) => !archived(pr))
  const done = visible.filter(archived)
  const reviewing = active.filter((pr) => pr.review!.state === "reviewing")
  const waiting = active.filter((pr) => pr.review!.state === "waiting")
  const mergeable = active.filter((pr) => pr.review!.state === "done")
  const repos = [...new Set(active.map((pr) => pr.repo))]

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeaderSeam title={_t("rail.label")}>
        <ViewMenu config={config} view={view} onChange={setView} childrenLabel={null} />
      </PanelHeaderSeam>

      <div className="vtl-scrollbar-hidden min-h-0 flex-1 overflow-y-auto pr-1">
        {reviews.length === 0 ? (
          <EmptyState compact description={_t("empty.noReviews")} className="min-h-40" />
        ) : view.group === "status" ? (
          <>
            <CollapsibleRegion open={reviewing.length > 0}>
              <Section icon={<LoaderCircleIcon />} label={_t("state.reviewing")} count={reviewing.length}>
                {rows(reviewing)}
              </Section>
            </CollapsibleRegion>
            <Section icon={<CircleDashedIcon />} label={_t("state.waiting")} count={waiting.length}>
              {waiting.length ? rows(waiting) : <Empty>{_t("empty.noWaiting")}</Empty>}
            </Section>
            <Section icon={<GitMergeIcon />} label={_t("section.readyToMerge")} count={mergeable.length}>
              {mergeable.length ? rows(mergeable) : <Empty>{_t("empty.noReadyToMerge")}</Empty>}
            </Section>
          </>
        ) : view.group === "repo" ? (
          repos.map((repo) => (
            <Section key={repo} icon={<FolderGit2Icon />} label={repo} count={active.filter((pr) => pr.repo === repo).length}>
              {rows(active.filter((pr) => pr.repo === repo))}
            </Section>
          ))
        ) : (
          <Section icon={<GitPullRequestIcon />} label={_t("section.inProgress")} count={active.length}>
            {rows(active)}
          </Section>
        )}
        {done.length ? (
          <Section icon={<ArchiveIcon />} label={_t("section.archived")} count={done.length} defaultOpen={false}>
            {rows(done)}
          </Section>
        ) : null}
        {reviews.length > 0 && visible.length === 0 ? <Empty>{_t("empty.noMatches")}</Empty> : null}
      </div>
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState compact description={children} className="py-3" />
}
