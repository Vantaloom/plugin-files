// 审查页插件（builtin.review-view）：左轨「审查」面板里点一行进来的那一页（/reviews/<号>/c/<审查会话>）。
//   · 主画布视图（STAGE_VIEWS，排在对话视图前面）：「信息」= 拉取请求的文档 + 右边一整栏信息；「对话」= 审查会话的对话视图；
//   · 包装对话顶栏的标题（CONVERSATION_SEAMS.title）：审查会话的标题换成「信息 / 对话」开关 + 拉取请求的标题，不能改名。
// 数据经 pullRequests（review 字段）与 conversations。左轨列表在 plugins/sidebar-panels/review-panel.tsx。

import { ScanEyeIcon } from "lucide-react"
import * as React from "react"
import type { Context } from "@vantaloom/workbench-kernel"

import { CONVERSATION_SEAMS, type ConversationTitleProps } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { type PullRequestsService, usePullRequestsValue } from "../modules/pull-requests/api"
import { STAGE_VIEWS, type StageViewEntry } from "@vantaloom/plugin-sdk/plugins/shell/extension-points"

import { ReviewHome, ReviewRoute, ReviewTitle } from "./review-view"
import { clearReviewStore } from "./store"
import { MESSAGES } from "./i18n"
import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

function ReviewAwareTitle({ Original, props }: { Original: React.ComponentType<ConversationTitleProps>; props: ConversationTitleProps }) {
  const pr = usePullRequestsValue(
    React.useCallback(
      (service: PullRequestsService) => service.list().find((item) => item.review?.conversationId === props.conversationId),
      [props.conversationId]
    )
  )
  return pr ? <ReviewTitle pr={pr} /> : <Original {...props} />
}

export const inject = ["ui", "shell", "pullRequests", "conversations"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.pull-requests"))
  ctx.effect(() => () => clearReviewStore(), "review-view.store")
  ctx.on("backend/account-switched", () => clearReviewStore())
  ctx.ui.contribute<StageViewEntry>(STAGE_VIEWS, {
    id: "review",
    // 审查会话的路由带着会话 id（/reviews/<号>/c/<会话>），对话视图也认得它：排在它前面。
    order: 50,
    match: (route) => route === "/review" || route.startsWith("/reviews/"),
    render: (route) => (route === "/review" ? <ReviewHome /> : <ReviewRoute route={route} />),
  })
  ctx.ui.wrap<ConversationTitleProps>(CONVERSATION_SEAMS.title, (Original, props) => (
    <ReviewAwareTitle Original={Original} props={props} />
  ))
}
