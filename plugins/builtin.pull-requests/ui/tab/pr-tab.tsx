// 拉取请求标签（照 Devin 的 PR 页做，按标签页规范 §12 排）：
//   顶栏（40px）：状态图标 + 仓库 #号 | 在 GitHub 上打开、复制链接、在对话框内引用、「…」；
//   内容：拉取请求的「文档」（pr-document.tsx，和左轨「审查」的信息页共用）。

import * as React from "react"
import {
  CircleCheckIcon,
  CopyIcon,
  GitBranchIcon,
  GithubIcon,
  GitPullRequestClosedIcon,
  LinkIcon,
  MessageSquareQuoteIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  TypeIcon,
} from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { type TabRenderProps, useTabsLayout, useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { type PullRequest, usePullRequest, usePullRequests } from "../modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { useSelectionQuoteTarget } from "@vantaloom/plugin-sdk/shared/context-menu-host"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeader, TabHeaderButton, TabHeaderSpacer, TabHeaderTitle } from "@vantaloom/plugin-sdk/shared/tab-header"

import { PrDocument } from "./pr-document"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

function copy(text: string, what: string) {
  void copyTextToClipboard(text).then((ok) => (ok ? toast(t(NS, "copy.copiedWhat", { what })) : toast.error(t(NS, "copy.failed"))))
}

export function PullRequestTabView({ tab, groupId }: TabRenderProps) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const layout = useTabsLayout()
  const service = usePullRequests()
  const number = typeof tab.params?.number === "number" ? tab.params.number : undefined
  const pr = usePullRequest(number)

  // 标签条的标题 / 图标由服务现取，但它只在标签变了时重画：状态变了（合并、关闭）推它一下。
  const status = pr?.status
  React.useEffect(() => {
    if (status) ctx.tabs.update(groupId, tab.id, {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在状态变了时推
  }, [status])

  const quote = React.useCallback(
    (text: string) => {
      ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, groupId, text)
      // 输入框被标签页挡着（铺满 / 叠放）就让开。
      if (layout.maximized) ctx.tabs.setMaximized(false)
      else if (!layout.fits) ctx.tabs.setPeek(false)
    },
    [ctx, groupId, layout.fits, layout.maximized]
  )
  const docContainerRef = React.useRef<HTMLDivElement>(null)
  useSelectionQuoteTarget(
    docContainerRef,
    React.useCallback(
      (text: string) => {
        if (!pr) return
        const body = text
          .trim()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")
        if (!body) return
        quote(_t("quote.prSnippet", { number: pr.number, body }))
      },
      [pr, quote]
    )
  )

  if (!pr) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TabHeader>
          <TabHeaderTitle>{_t("title")}</TabHeaderTitle>
        </TabHeader>
        <div className="px-4 py-3 text-body text-muted-foreground">{_t("error.notFoundPrefix")}{number ?? "?"}</div>
      </div>
    )
  }

  const openExternalPr = () => {
    if (pr.url && typeof window !== "undefined") {
      window.open(pr.url, "_blank", "noopener,noreferrer")
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <TabHeader>
            <TabHeaderTitle icon={<PrStatusIcon status={pr.status} className="size-4" />} title={`${pr.repo} #${pr.number}`}>
              {pr.repo} #{pr.number}
            </TabHeaderTitle>
            <TabHeaderSpacer />
            <TabHeaderButton
              label={_t("action.openOnGithub")}
              disabled={!pr.url}
              onClick={openExternalPr}
            >
              <GithubIcon />
            </TabHeaderButton>
            <TabHeaderButton label={_t("copy.link")} onClick={() => copy(pr.url, _t("field.link"))}>
              <LinkIcon />
            </TabHeaderButton>
            <TabHeaderButton label={_t("file.quoteInChat")} onClick={() => quote(`${pr.repo}#${pr.number}（${pr.title}） `)}>
              <MessageSquareQuoteIcon />
            </TabHeaderButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <TabHeaderButton label={_t("action.more")}>
                  <MoreHorizontalIcon />
                </TabHeaderButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
                <DropdownMenuItem onSelect={() => copy(`#${pr.number}`, _t("field.number"))}>
                  <CopyIcon />
                  {_t("copy.number")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copy(pr.title, _t("field.title"))}>
                  <TypeIcon />
                  {_t("copy.title")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copy(pr.head, _t("field.branchName"))}>
                  <GitBranchIcon />
                  {_t("copy.branchName")}</DropdownMenuItem>
                {pr.status === "draft" ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => service.markReady(pr.number)}>
                      <CircleCheckIcon />
                      {_t("action.readyForReview")}</DropdownMenuItem>
                  </>
                ) : null}
                {pr.status === "closed" ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => service.reopen(pr.number)}>
                      <RotateCcwIcon />
                      {_t("action.reopen")}</DropdownMenuItem>
                  </>
                ) : null}
                {pr.status === "open" || pr.status === "draft" ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => service.close(pr.number)}>
                      <GitPullRequestClosedIcon />
                      {_t("action.closePr")}</DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </TabHeader>
        </ContextMenuTrigger>
        <ContextMenuContent menuTarget={{ kind: "review.tab", id: String(pr.number), scope: pr.repo }} className="min-w-44">
          <ContextMenuItem disabled={!pr.url} onSelect={openExternalPr}>
            <GithubIcon />
            {_t("action.openOnGithub")}</ContextMenuItem>
          <ContextMenuItem onSelect={() => quote(`${pr.repo}#${pr.number}（${pr.title}） `)}>
            <MessageSquareQuoteIcon />
            {_t("file.quoteInChat")}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => copy(pr.url, _t("field.link"))}>
            <LinkIcon />
            {_t("copy.link")}</ContextMenuItem>
          <ContextMenuItem onSelect={() => copy(`#${pr.number}`, _t("field.number"))}>
            <CopyIcon />
            {_t("copy.number")}</ContextMenuItem>
          <ContextMenuItem onSelect={() => copy(pr.title, _t("field.title"))}>
            <TypeIcon />
            {_t("copy.title")}</ContextMenuItem>
          <ContextMenuItem onSelect={() => copy(pr.head, _t("field.branchName"))}>
            <GitBranchIcon />
            {_t("copy.branchName")}</ContextMenuItem>
          {pr.status === "draft" ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => service.markReady(pr.number)}>
                <CircleCheckIcon />
                {_t("action.readyForReview")}</ContextMenuItem>
            </>
          ) : null}
          {pr.status === "closed" ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => service.reopen(pr.number)}>
                <RotateCcwIcon />
                {_t("action.reopen")}</ContextMenuItem>
            </>
          ) : null}
          {pr.status === "open" || pr.status === "draft" ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onSelect={() => service.close(pr.number)}>
                <GitPullRequestClosedIcon />
                {_t("action.closePr")}</ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      <div ref={docContainerRef} className="flex min-h-0 flex-1 flex-col">
        <PrDocument key={pr.number} pr={pr} groupId={groupId} variant="tab" quote={quote} />
      </div>
    </div>
  )
}

export function pullRequestTabTitle(pr: PullRequest | undefined, number: unknown): string {
  return pr ? `#${pr.number} ${pr.title}` : typeof number === "number" ? `#${number}` : t(NS, "title")
}
