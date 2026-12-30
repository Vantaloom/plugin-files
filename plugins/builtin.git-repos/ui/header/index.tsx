// 对话顶栏标题后面的两个小件：关联的拉取请求（点了发 CONVERSATION_EVENTS.openPullRequest，默认在右侧开
// 「拉取请求」标签）、工作分支。

import * as React from "react"
import { CopyIcon, ExternalLinkIcon, GitBranchIcon, GitPullRequestIcon } from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  type ContextMenuTarget,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import type { Context } from "@vantaloom/workbench-kernel"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"

import {
  CONVERSATION_EVENTS,
  CONVERSATION_SLOTS,
  type ConversationPaneProps,
} from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { registerMessages, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

function HeaderChip({
  icon,
  label,
  title,
  className,
  onClick,
  menu,
  menuTarget,
}: {
  icon: React.ReactNode
  label: React.ReactNode
  title: string
  className?: string
  onClick?: () => void
  menu?: React.ReactNode
  menuTarget: ContextMenuTarget
}) {
  const button = (
    <button
      type="button"
      aria-label={title}
      onClick={onClick}
      className={cn(
        "vtl-press flex h-7 items-center gap-1 rounded-md px-1.5 text-label text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5",
        className
      )}
    >
      {icon}
      {label}
    </button>
  )
  if (!menu) {
    return (
      <Hint label={title} side="bottom">
        {button}
      </Hint>
    )
  }
  return (
    <ContextMenu>
      <Hint label={title} side="bottom">
        <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      </Hint>
      <ContextMenuContent menuTarget={menuTarget} className="min-w-44">{menu}</ContextMenuContent>
    </ContextMenu>
  )
}

function PullRequestsHeaderChip({
  pullRequests,
  onOpenFirst,
}: {
  pullRequests: readonly number[] | undefined
  onOpenFirst: (prNumber: number) => void
}) {
  const _t = useT(NS)
  const first = pullRequests?.[0]
  if (first === undefined) return null
  return (
    <HeaderChip
      title={_t("chip.pr")}
      menuTarget={{ kind: "git.header-pull", id: String(first) }}
      icon={<GitPullRequestIcon className="text-vivid-violet" />}
      label={<span className="tabular-nums">{pullRequests!.length}</span>}
      onClick={() => onOpenFirst(first)}
      menu={
        <>
          <ContextMenuItem onSelect={() => onOpenFirst(first)}>
            <ExternalLinkIcon />
            {_t("action.openPr")}
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              void copyTextToClipboard(`#${first}`)
                .then((ok) => {
                  if (ok) toast.success(_t("toast.copiedPr", { number: first }))
                  else toast.error(_t("toast.copyFailed"))
                })
                .catch(() => {
                  toast.error(_t("toast.copyFailed"))
                })
            }}
          >
            <CopyIcon />
            {_t("action.copyNumber")}
          </ContextMenuItem>
        </>
      }
    />
  )
}

function BranchHeaderChip({ branch }: { branch: string | undefined }) {
  const _t = useT(NS)
  if (!branch) return null
  return (
    <HeaderChip
      title={_t("chip.branch")}
      menuTarget={{ kind: "git.header-branch", id: branch }}
      icon={<GitBranchIcon />}
      label={<span className="font-mono">{branch}</span>}
      menu={
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(branch)
              .then((ok) => {
                if (ok) toast.success(_t("toast.copiedBranch", { branch }))
                else toast.error(_t("toast.copyFailed"))
              })
              .catch(() => {
                toast.error(_t("toast.copyFailed"))
              })
          }}
        >
          <CopyIcon />
          {_t("action.copyBranch")}
        </ContextMenuItem>
      }
    />
  )
}

export const inject = ["ui"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES))
  ctx.ui.contributeSlot<ConversationPaneProps>(CONVERSATION_SLOTS.headerMeta, {
    id: "pull-requests",
    order: 10,
    render: ({ conversation, groupId }) => (
      <PullRequestsHeaderChip
        pullRequests={conversation.pullRequests}
        onOpenFirst={(pr) => ctx.emit(CONVERSATION_EVENTS.openPullRequest, groupId, pr)}
      />
    ),
  })
  ctx.ui.contributeSlot<ConversationPaneProps>(CONVERSATION_SLOTS.headerMeta, {
    id: "branch",
    order: 20,
    render: ({ conversation }) => <BranchHeaderChip branch={conversation.branch} />,
  })
}
