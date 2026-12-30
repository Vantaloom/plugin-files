// Git 卡片里几处共用的小件。时间格式、引用徽章、hash 芯片照抄 release 版 apps/vantaloom/features/git/components/shared.tsx；
// 「放进对话」（把一个 Git token 加进输入框，由 agent 去做）是 v3 卡片新加的。
//
// 悬停的反馈一律即时：行底色、行尾按钮都不做过渡（2026-12-02 用户要「划上去的瞬间响应」）。

import * as React from "react"
import { CloudIcon, CopyIcon, ExternalLinkIcon, FileDiffIcon, GitBranchIcon, MessageSquareQuoteIcon, TagIcon } from "lucide-react"

import { BrandIcon } from "@vantaloom/ui/components/brand-icon"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { DiffStat } from "@vantaloom/ui/components/diff-stat"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { DiffBlock } from "../../../builtin.workspace-files/ui/modules/file-viewer/api"
import {
  GIT_STATUS_LETTER,
  type GitFileChange,
  type GitPerson,
  type GitRef,
  type GitRepo,
  type GitReposService,
  useGitValue,
} from "../modules/git-repos/api"
import { CodeDiffSkeleton } from "@vantaloom/plugin-sdk/shared/loading-state"
import { gitTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-token-parse"
import {
  useDragClickGuard,
  useLongPressDrag,
  useWorkbenchDragSnapshot,
  type WorkbenchDragPayload,
} from "@vantaloom/plugin-sdk/plugins/drag-drop/api"

import { graphColor } from "./graph"
import { t, useLocale, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

/* -------------------------------------------------------------------------- */
/* 时间（照抄 release 版）                                                          */
/* -------------------------------------------------------------------------- */

export function formatRelativeTime(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at)
  const min = 60_000
  const hour = 60 * min
  const day = 24 * hour
  if (diff < min) return t(NS, "time.justNow")
  if (diff < hour) return t(NS, "time.minAgo", { n: Math.floor(diff / min) })
  if (diff < day) return t(NS, "time.hourAgo", { n: Math.floor(diff / hour) })
  if (diff < 30 * day) return t(NS, "time.dayAgo", { n: Math.floor(diff / day) })
  const d = new Date(at)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return sameYear ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export function formatFullTime(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function TimeLabel({ at, className }: { at: number; className?: string }) {
  useT(NS)
  return (
    <Hint label={formatFullTime(at)} side="left">
      <span className={cn("shrink-0 whitespace-nowrap text-caption text-muted-foreground tabular-nums", className)}>
        {formatRelativeTime(at)}
      </span>
    </Hint>
  )
}

/* -------------------------------------------------------------------------- */
/* 引用徽章 / hash / 作者                                                          */
/* -------------------------------------------------------------------------- */

/** 分支 / 远程分支 / 标签的小胶囊（照抄 release 版 RefBadge）：分支跟着图谱线的颜色，当前分支填一点底色。 */
export function RefBadge({ gitRef, colorIndex, className }: { gitRef: GitRef; colorIndex?: number; className?: string }) {
  const _t = useT(NS)
  const color = gitRef.kind !== "tag" && colorIndex !== undefined ? graphColor(colorIndex) : undefined
  const Icon = gitRef.kind === "tag" ? TagIcon : gitRef.kind === "remote" ? CloudIcon : GitBranchIcon
  const title =
    gitRef.kind === "tag"
      ? _t("ref.tag", { name: gitRef.name })
      : gitRef.kind === "remote"
        ? _t("ref.remote", { name: gitRef.name })
        : gitRef.current
          ? _t("ref.branchCurrent", { name: gitRef.name })
          : _t("ref.branch", { name: gitRef.name })
  return (
    <Hint label={title} side="top">
      <span
        className={cn(
          "inline-flex h-4.5 max-w-36 shrink-0 items-center gap-1 rounded-full border px-1.5 font-mono text-caption leading-none whitespace-nowrap",
          gitRef.current ? "font-semibold" : "font-medium",
          gitRef.kind === "tag" && "border-warning/40 text-warning-ink",
          !color && gitRef.kind !== "tag" && "border-border text-muted-foreground",
          className
        )}
        style={
          color
            ? {
                borderColor: `color-mix(in srgb, ${color} 45%, transparent)`,
                color,
                background: gitRef.current ? `color-mix(in srgb, ${color} 14%, transparent)` : undefined,
              }
            : undefined
        }
      >
        <Icon className="size-2.5 shrink-0" />
        <span className="truncate">{gitRef.name}</span>
      </span>
    </Hint>
  )
}

/** Git 面板任意条目共用的内嵌贴边拖拽高亮样式（严格 ring-inset，绝不越界被滚动区裁出缺角、不缩放切断相邻图谱连线）。 */
export const GIT_DRAGGING_INSET_CLASS =
  "bg-info/[0.06] opacity-60 ring-1 ring-inset ring-info/55"

export function useGitDragItem<T extends HTMLElement>(
  dragId: string | undefined,
  buildPayload?: () => WorkbenchDragPayload | null
) {
  const ref = React.useRef<T>(null)
  const snap = useWorkbenchDragSnapshot()
  const shouldSuppressClick = useDragClickGuard()
  const isBeingDragged = Boolean(dragId && snap.active && snap.item?.id === dragId)
  const onPointerDown = useLongPressDrag({
    enabled: Boolean(dragId && buildPayload),
    getRowElement: () => ref.current,
    buildPayload: () => buildPayload?.() ?? null,
  })
  return { ref, onPointerDown, isBeingDragged, shouldSuppressClick }
}

/** 提交号：点了复制完整的；长按可作为 Git 提交 token 拖入输入框。 */
export function HashChip({
  hash,
  repoName,
  className,
}: {
  hash: string
  repoName?: string
  className?: string
}) {
  const _t = useT(NS)
  const short = hash.slice(0, 7)
  const dragId = repoName ? `git-hash:${repoName}:${hash}` : undefined
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLButtonElement>(
    dragId,
    repoName
      ? () => ({
          id: dragId!,
          title: short,
          iconKind: "git",
          composerToken: gitTokenRaw(repoName, _t("commit.ref", { hash: short })),
        })
      : undefined
  )
  return (
    <Hint label={_t("copy.hash", { hash })} side="top">
      <button
        ref={ref}
        type="button"
        onPointerDown={onPointerDown}
        onClick={(event) => {
          event.stopPropagation()
          if (shouldSuppressClick()) {
            event.preventDefault()
            return
          }
          void copyTextToClipboard(hash).then((ok) =>
            ok ? toast(_t("copy.copiedFullHash")) : toast.error(_t("copy.failed"))
          )
        }}
        className={cn(
          "inline-flex h-4.5 items-center rounded-sm border border-border/60 bg-muted/40 px-1.5 font-mono text-caption text-muted-foreground hover:bg-muted hover:text-foreground",
          isBeingDragged && GIT_DRAGGING_INSET_CLASS,
          className
        )}
      >
        {short}
      </button>
    </Hint>
  )
}

export function PersonAvatar({ person, className }: { person: GitPerson; className?: string }) {
  if (person.kind === "agent") {
    return (
      <span aria-hidden className={cn("grid size-4 shrink-0 place-items-center rounded-full bg-foreground text-background", className)}>
        <BrandIcon className="h-auto w-3" />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={cn("grid size-4 shrink-0 place-items-center rounded-full bg-muted text-micro font-medium text-foreground", className)}
    >
      {person.name.slice(0, 1)}
    </span>
  )
}

/* -------------------------------------------------------------------------- */
/* 放进对话                                                                       */
/* -------------------------------------------------------------------------- */

/** 往这个会话的输入框里加一个 Git token（和一句建议的话）：用户接着写两句、回车交给 agent。 */
export function useAskAgent(groupId: string | null, repo: GitRepo | undefined) {
  const ctx = useWorkbench()
  return React.useCallback(
    (what?: string, phrase?: string) => {
      if (!groupId || !repo) return
      const token = gitTokenRaw(repo.name, what)
      ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, groupId, phrase ? `${token} ${phrase}` : token)
    },
    [ctx, groupId, repo]
  )
}

/** 行尾悬停才出现的小按钮（即时出现，不渐变）。 */
export function RowAction({
  label,
  onClick,
  children = <MessageSquareQuoteIcon />,
  className,
}: {
  label: string
  onClick: () => void
  children?: React.ReactNode
  className?: string
}) {
  return (
    <Hint label={label} side="top">
      <button
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/row:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5",
          className
        )}
      >
        {children}
      </button>
    </Hint>
  )
}

/** 一行的统一样子：28px 高、悬停即时变底色。 */
export const ROW_CLASS =
  "group/row flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-body outline-none select-none hover:bg-muted/60 focus-visible:bg-muted/60"

/* -------------------------------------------------------------------------- */
/* 改动的文件                                                                      */
/* -------------------------------------------------------------------------- */

const STATUS_COLOR: Record<GitFileChange["status"], string> = {
  added: "text-success-ink",
  modified: "text-warning-ink",
  deleted: "text-destructive",
  renamed: "text-info-ink",
}

export function StatusLetter({ status }: { status: GitFileChange["status"] }) {
  useLocale()
  const meta = GIT_STATUS_LETTER[status]
  return (
    <Hint label={meta.label} side="left">
      <span className={cn("w-3 shrink-0 text-center font-mono text-label font-semibold", STATUS_COLOR[status])}>
        {meta.letter}
      </span>
    </Hint>
  )
}

function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf("/")
  return cut < 0 ? { dir: "", name: path } : { dir: path.slice(0, cut), name: path.slice(cut + 1) }
}

/** 一个改过的文件：点了在下面展开逐行差异（和「改动」标签同一个查看器），再点收起。 */
export function FileChangeRow({
  repoId,
  repoName,
  commitHash,
  change,
  conflict,
  onQuote,
  onOpenDiffTab,
  onDropOpenDiffTab,
}: {
  repoId: string
  repoName?: string
  /** 指定提交号时读该提交的差异；省略则读工作区未提交差异。 */
  commitHash?: string
  change: GitFileChange
  /** 这个文件还有冲突（合并到一半）。 */
  conflict?: boolean
  onQuote?: () => void
  onOpenDiffTab?: () => void
  onDropOpenDiffTab?: (groupId: string) => void
}) {
  const _t = useT(NS)
  const [open, setOpen] = React.useState(false)
  const { dir, name } = splitPath(change.path)
  const dragId = repoName ? `git-change:${repoId}:${commitHash ?? "wt"}:${change.path}` : undefined
  const { ref, onPointerDown, isBeingDragged, shouldSuppressClick } = useGitDragItem<HTMLDivElement>(
    dragId,
    repoName
      ? () => {
          const what = commitHash
            ? _t("commit.fileRef", { hash: commitHash.slice(0, 7), path: change.path })
            : _t("change.ref", { path: change.path })
          return {
            id: dragId!,
            title: name,
            iconKind: "file",
            composerToken: gitTokenRaw(repoName, what),
            canDropOnTabs: Boolean(onDropOpenDiffTab),
            tabDropLabel: _t("drag.openDiffInTab"),
            onDropToTabs: onDropOpenDiffTab,
          }
        }
      : undefined
  )

  // 通过 useGitValue 订阅 GitReposService：首次展开触发异步拉取后，结果一返回立刻响应式重渲染，不再误判「没有文字改动」。
  const diff = useGitValue(
    React.useCallback(
      (s: GitReposService) =>
        !open
          ? undefined
          : commitHash
            ? s.commitDiff(repoId, commitHash, change.path)
            : s.workingDiff(repoId, change.path),
      [open, repoId, commitHash, change.path]
    )
  )
  const diffLoading = useGitValue(
    React.useCallback(
      (s: GitReposService) =>
        !open
          ? false
          : commitHash
            ? (s.isCommitDiffLoading?.(repoId, commitHash, change.path) ?? false)
            : (s.isWorkingDiffLoading?.(repoId, change.path) ?? false),
      [open, repoId, commitHash, change.path]
    )
  )

  return (
    <div>
      <ContextMenu>
        <Hint label={change.path} side="left">
          <ContextMenuTrigger asChild>
            <div
              ref={ref}
              role="button"
              tabIndex={0}
              aria-expanded={open}
              onPointerDown={onPointerDown}
              onClick={(event) => {
                if (shouldSuppressClick()) {
                  event.preventDefault()
                  return
                }
                setOpen((value) => !value)
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault()
                  setOpen((value) => !value)
                }
              }}
              className={cn(
                ROW_CLASS,
                open && "bg-muted/60",
                isBeingDragged && GIT_DRAGGING_INSET_CLASS
              )}
            >
              <StatusLetter status={change.status} />
              <span className={cn("shrink-0 text-foreground", change.status === "deleted" && "text-muted-foreground line-through")}>{name}</span>
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{dir}</span>
              {conflict ? (
                <Hint label={_t("conflict.merge")} side="top">
                  <span className="shrink-0 rounded-sm bg-destructive/10 px-1 text-caption text-destructive">
                    {_t("conflict.badge")}</span>
                </Hint>
              ) : null}
              <DiffStat additions={change.additions} deletions={change.deletions} />
              {onQuote ? <RowAction label={_t("action.addToChat")} onClick={onQuote} /> : null}
            </div>
          </ContextMenuTrigger>
        </Hint>
        <ContextMenuContent menuTarget={{ kind: "git.change", id: change.path, scope: repoId }} className="min-w-44">
          <ContextMenuItem onSelect={() => setOpen((value) => !value)}>
            <FileDiffIcon />
            {open ? _t("diff.collapse") : _t("diff.expand")}
          </ContextMenuItem>
          {onOpenDiffTab ? (
            <ContextMenuItem onSelect={onOpenDiffTab}>
              <ExternalLinkIcon />
              {_t("diff.openInNewTab")}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            onSelect={() => {
              void copyTextToClipboard(change.path).then((ok) => {
                if (ok) toast.success(_t("copy.copiedPath"))
                else toast.error(_t("copy.failed"))
              })
            }}
          >
            <CopyIcon />
            {_t("copy.path")}</ContextMenuItem>
          {onQuote ? (
            <ContextMenuItem onSelect={onQuote}>
              <MessageSquareQuoteIcon />
              {_t("action.addToChat")}</ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {open ? (
        <div className="mt-1 mb-2 ml-5 max-h-96 overflow-auto rounded-md border border-border">
          {diffLoading && !diff ? (
            <CodeDiffSkeleton label={_t("loading.diff")} compact lines={4} />
          ) : diff ? (
            <DiffBlock path={change.path} diff={diff} />
          ) : (
            <p className="px-3 py-2 text-label text-muted-foreground">
              {change.binary ? _t("diff.binary") : _t("diff.noText")}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}

/** 一节的小标题（灰、小字），右边可以放一个按钮。 */
export function GroupLabel({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2 px-2 text-caption font-medium text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {action}
    </div>
  )
}
