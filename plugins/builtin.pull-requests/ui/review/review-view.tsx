// 审查页（左轨「审查」点进来：/reviews/<号>/c/<审查会话>）：就是审查会话的对话视图，只换两块（ConversationViewProps 的 body / side）——
//   · 标题是拉取请求的标题，不能改；标题前面一个开关切「信息 / 对话」（包装对话顶栏的标题缝）；
//   · 右边：多标签页换成拉取请求的信息栏（PrSidePanel：问题、审查、审查人、检查、自动修复、自动放行、负责人、标签），
//     默认宽度、拖宽、收起都和多标签页一样；
//   · 左边顶栏下面：「信息」= 拉取请求的文档（和「拉取请求」标签同一份 PrDocument，居中一栏、正文大一号）；「对话」= 对话流 + 输入框。
// 切换只换左边那一块，整个布局不动。文档和信息栏里随便选中一段文字，旁边出「加到对话」。
// 「加到对话」的段落直接交给对话插件（输入框没挂着时它先攒着，切到对话那一面时放进去）。

import * as React from "react"
import { CopyIcon, InfoIcon, MessageSquareIcon, MessageSquarePlusIcon } from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { Seam, useWorkbench } from "@vantaloom/workbench-kernel"
import { useSelectionQuoteTarget } from "@vantaloom/plugin-sdk/shared/context-menu-host"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"

import { CONVERSATION_EVENTS, CONVERSATION_SEAMS, type ConversationViewProps } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { useConversation, useConversations } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { PrDocument, type PrDocumentHandle, PrSidePanel } from "../tab/api"
import {
  type PrBug,
  type PullRequest,
  type PullRequestsService,
  reviewRoute,
  usePullRequest,
  usePullRequestsValue,
} from "../modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"

import { addPending, clearPending, type ReviewMode, setReviewMode, usePendingCount, useReviewMode } from "./store"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export function parseReviewRoute(route: string): { number: number; conversationId?: string } | null {
  const match = /^\/reviews\/(\d+)(?:\/c\/([^/]+))?/.exec(route)
  if (!match) return null
  return { number: Number(match[1]), conversationId: match[2] ? decodeURIComponent(match[2]) : undefined }
}

/* -------------------------------------------------------------------------- */
/* 标题：开关 + 拉取请求的标题                                                     */
/* -------------------------------------------------------------------------- */

function ModeSwitch({ number, conversationId }: { number: number; conversationId: string }) {
  const _t = useT(NS)
  const mode = useReviewMode(number)
  const pending = usePendingCount(conversationId)
  const item = (value: ReviewMode, label: string, Icon: React.ComponentType<{ className?: string }>, extra?: React.ReactNode) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      onClick={() => setReviewMode(number, value)}
      className={cn(
        "relative flex h-6 items-center gap-1 rounded-md px-2 text-label outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        mode === value ? "bg-background font-medium text-foreground shadow-raised" : "text-muted-foreground hover:text-foreground"
      )}
    >
      <Icon className="size-3.5" />
      {label}
      {extra}
    </button>
  )
  return (
    <div role="radiogroup" aria-label={_t("mode.aria")} className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5">
      {item("info", _t("mode.info"), InfoIcon)}
      {item(
        "chat",
        _t("mode.chat"),
        MessageSquareIcon,
        pending ? (
          <Hint label={_t("mode.pendingCount", { count: pending })} side="bottom">
            <span className="grid h-4 min-w-4 place-items-center rounded-full bg-vivid-violet px-1 text-micro leading-none font-semibold text-white tabular-nums">
              {pending}
            </span>
          </Hint>
        ) : null
      )}
    </div>
  )
}

/** 审查会话顶栏的标题（对话那一面经 CONVERSATION_SEAMS.title 的包装用它，信息那一面自己用它）：开关 + 标题（不能改）+ 号。 */
export function ReviewTitle({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  const mode = useReviewMode(pr.number)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="flex min-w-0 items-center gap-2">
          <ModeSwitch number={pr.number} conversationId={pr.review!.conversationId} />
          <PrStatusIcon status={pr.status} className="size-4" />
          <Hint label={pr.title} side="bottom">
            <span className="min-w-0 truncate text-reading font-medium text-foreground">
              {pr.title}
            </span>
          </Hint>
          <span className="shrink-0 font-mono text-label text-muted-foreground">#{pr.number}</span>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menuTarget={{ kind: "review.view", id: String(pr.number), scope: pr.repo }} className="min-w-44">
        <ContextMenuItem onSelect={() => setReviewMode(pr.number, mode === "info" ? "chat" : "info")}>
          {mode === "info" ? <MessageSquareIcon /> : <InfoIcon />}
          {mode === "info" ? _t("mode.switchToChat") : _t("mode.switchToInfo")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(pr.title).then((ok) => {
              if (ok) toast.success(_t("toast.copiedTitle"))
              else toast.error(_t("toast.copyFailed"))
            })
          }}
        >
          <CopyIcon />
          {_t("action.copyTitle")}</ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyTextToClipboard(`#${pr.number}`).then((ok) => {
              if (ok) toast.success(_t("toast.copiedNumber", { number: pr.number }))
              else toast.error(_t("toast.copyFailed"))
            })
          }}
        >
          <CopyIcon />
          {_t("action.copyNumber")}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                           */
/* -------------------------------------------------------------------------- */

/** /review（顶栏搜索里的「跳转至：审查」）：直接打开最该看的那一个——审查中的、等着开审的、审完等合并的，再没有就最近归档的。 */
export function ReviewHome() {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const target = usePullRequestsValue(
    React.useCallback((service: PullRequestsService) => {
      const reviews = service.list().filter((pr) => pr.review)
      const rank = (pr: PullRequest) =>
        pr.status === "merged" || pr.status === "closed" ? 3 : pr.review!.state === "reviewing" ? 0 : pr.review!.state === "waiting" ? 1 : 2
      return [...reviews].sort((a, b) => rank(a) - rank(b) || a.review!.requestedMinutesAgo - b.review!.requestedMinutesAgo)[0]
    }, [])
  )
  React.useEffect(() => {
    if (target) ctx.shell.navigate(reviewRoute(target))
  }, [ctx, target])
  if (target) {
    return <PanelLoadingState label="" delayMs={0} className="flex-1" />
  }
  return <EmptyState description={_t("empty.noReviews")} />
}

export function ReviewRoute({ route }: { route: string }) {
  const _t = useT(NS)
  const parsed = parseReviewRoute(route)
  const pr = usePullRequest(parsed?.number)
  if (!parsed || !pr?.review) {
    return (
      <EmptyState
        description={
          pr
            ? _t("empty.notReviewed", { number: pr.number })
            : _t("empty.notFound", { number: parsed?.number ?? "?" })
        }
      />
    )
  }
  return <ReviewPage key={pr.number} pr={pr} />
}

/**
 * 审查页 = 对话视图原样（顶栏、分隔线、宽度比例、收起 / 叠放都是它的），只换两块：
 *   · 右边：多标签页换成拉取请求的信息栏（同样的默认宽度、同样能拖宽）；
 *   · 「信息」时顶栏下面的对话流 + 输入框换成拉取请求的文档；「对话」时就是这个审查会话本身。
 * 切「信息 / 对话」只换左边那一块，整个布局不动。
 */
function ReviewPage({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const conversations = useConversations()
  const mode = useReviewMode(pr.number)
  const conversationId = pr.review!.conversationId
  const snapshot = useConversation(conversationId)
  const docRef = React.useRef<PrDocumentHandle>(null)
  const pendingJump = React.useRef<PrBug | null>(null)

  // 切到「对话」：信息页加过来的段落这时已经在输入框里了，「对话」按钮上的数清零。
  React.useEffect(() => {
    if (mode === "chat") clearPending(conversationId)
  }, [mode, conversationId])
  // 在「对话」那一面点了右栏的问题：先切回「信息」，文档挂上之后再跳到它的文件卡。
  React.useEffect(() => {
    const bug = pendingJump.current
    if (mode !== "info" || !bug) return
    pendingJump.current = null
    window.requestAnimationFrame(() => docRef.current?.jumpToBug(bug))
  }, [mode])

  /** 交给对话（输入框没挂着时对话插件先攒着，切到「对话」时放进去）。 */
  const stash = React.useCallback(
    (text: string) => {
      ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, conversationId, text)
      const count = addPending(conversationId)
      toast(count > 1 ? _t("toast.addedToChatCount", { count }) : _t("toast.addedToChat"), {
        action: { label: _t("action.goToChat"), onClick: () => setReviewMode(pr.number, "chat") },
      })
    },
    [ctx, conversationId, pr.number]
  )

  const body =
    mode === "info" ? (
      <QuoteSelection pr={pr} onAdd={stash} className="flex min-h-0 flex-1 flex-col">
        <PrDocument
          ref={docRef}
          pr={pr}
          groupId={conversationId}
          variant="page"
          quote={stash}
          onChat={() => setReviewMode(pr.number, "chat")}
        />
      </QuoteSelection>
    ) : undefined
  const side = (
    <QuoteSelection pr={pr} onAdd={stash} className="min-h-0 flex-1 overflow-y-auto bg-muted/20 select-text">
      <PrSidePanel
        pr={pr}
        onJumpBug={(bug) => {
          if (mode === "info") docRef.current?.jumpToBug(bug)
          else {
            pendingJump.current = bug
            setReviewMode(pr.number, "info")
          }
        }}
        onOpenConversation={(id) => ctx.shell.navigate(`/conversations/${encodeURIComponent(id)}`)}
        conversationTitle={(id) => conversations.get(id).record.title}
      />
    </QuoteSelection>
  )
  return <Seam<ConversationViewProps> id={CONVERSATION_SEAMS.view} props={{ conversation: snapshot.record, body, side }} />
}

function quoteOf(pr: PullRequest, text: string): string {
  const body = text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
  return t(NS, "quote.prefix", { number: pr.number, body })
}

/** 包一块内容：在里面选中文字，选区末尾下面出「加到对话」；点了别处、选区没了、滚动就收起。 */
function QuoteSelection({
  pr,
  onAdd,
  className,
  children,
}: {
  pr: PullRequest
  onAdd: (text: string) => void
  className?: string
  children: React.ReactNode
}) {
  const _t = useT(NS)
  const areaRef = React.useRef<HTMLDivElement>(null)
  const [picked, setPicked] = React.useState<{ text: string; x: number; y: number } | null>(null)

  useSelectionQuoteTarget(
    areaRef,
    React.useCallback(
      (text: string) => {
        onAdd(quoteOf(pr, text))
        window.getSelection()?.removeAllRanges()
        setPicked(null)
      },
      [onAdd, pr]
    )
  )

  React.useEffect(() => {
    const area = areaRef.current
    if (!area) return
    const onUp = () => {
      window.setTimeout(() => {
        const selection = window.getSelection()
        const text = selection?.toString() ?? ""
        if (!selection || selection.isCollapsed || !text.trim() || !area.contains(selection.anchorNode)) {
          setPicked(null)
          return
        }
        const rects = selection.getRangeAt(0).getClientRects()
        const last = rects[rects.length - 1] ?? selection.getRangeAt(0).getBoundingClientRect()
        setPicked({ text, x: Math.min(last.right, window.innerWidth - 120), y: last.bottom + 6 })
      }, 0)
    }
    const onChange = () => {
      if (window.getSelection()?.isCollapsed) setPicked(null)
    }
    const onScroll = () => setPicked(null)
    area.addEventListener("mouseup", onUp)
    document.addEventListener("selectionchange", onChange)
    area.addEventListener("scroll", onScroll, true)
    return () => {
      area.removeEventListener("mouseup", onUp)
      document.removeEventListener("selectionchange", onChange)
      area.removeEventListener("scroll", onScroll, true)
    }
  }, [])

  return (
    <div ref={areaRef} className={className}>
      {children}
      {picked ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onAdd(quoteOf(pr, picked.text))
            window.getSelection()?.removeAllRanges()
            setPicked(null)
          }}
          style={{ left: picked.x, top: picked.y }}
          className="vtl-chip-in fixed z-50 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-md border border-border bg-popover px-2.5 text-label text-foreground shadow-float outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
        >
          <MessageSquarePlusIcon className="text-vivid-violet" />
          {_t("action.addToChat")}</button>
      ) : null}
    </div>
  )
}
