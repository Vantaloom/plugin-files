// 拉取请求插件（builtin.tab-pull-requests）：右侧标签页里的「拉取请求」标签（照 Devin 的 PR 页：改动 / 概要 / 问题 / 提交）
// 与新标签页的「拉取请求」分区；接对话顶栏的拉取请求小件（CONVERSATION_EVENTS.openPullRequest）。数据只经服务
// pullRequests（core.pull-requests，今天是仿真），逐行差异用 file-viewer 的 DiffBlock。

import "./pull-request.css"

import { GitPullRequestIcon } from "lucide-react"
import type { Context, TabRenderProps } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { type NewTabSectionContext, TABS_SLOTS } from "@vantaloom/plugin-sdk/plugins/tabs/extension-points"

import { PullRequestsSection } from "./new-tab-section"
import { pullRequestTabTitle, PullRequestTabView } from "./pr-tab"
import { registerMessages, t } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

export const inject = ["ui", "shell", "tabs", "pullRequests", "workspaceFiles"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.pull-requests"))
  const numberOf = (params?: Readonly<Record<string, unknown>>) =>
    typeof params?.number === "number" ? params.number : undefined
  ctx.tabs.registerKind({
    id: "pull-request",
    title: t(NS, "title"),
    i18nNs: NS,
    icon: <GitPullRequestIcon />,
    launcher: false,
    singleton: false,
    titleOf: (tab) => {
      const number = numberOf(tab.params)
      return pullRequestTabTitle(number === undefined ? undefined : ctx.pullRequests.get(number), number)
    },
    iconOf: (tab) => {
      const number = numberOf(tab.params)
      const pr = number === undefined ? undefined : ctx.pullRequests.get(number)
      return pr ? <PrStatusIcon status={pr.status} className="size-4" /> : <GitPullRequestIcon />
    },
    render: (props: TabRenderProps) => <PullRequestTabView {...props} />,
  })
  ctx.ui.contributeSlot<NewTabSectionContext>(TABS_SLOTS.newTabSections, {
    id: "pull-requests",
    order: 10,
    render: (c) => <PullRequestsSection {...c} />,
  })
  ctx.on(CONVERSATION_EVENTS.openPullRequest, (groupId, number) => {
    ctx.tabs.setPaneOpen(true)
    ctx.tabs.open(groupId, "pull-request", { key: String(number), params: { number } })
  })
}
