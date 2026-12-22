// 左轨上的「审查」：注册图标与面板（面板挂在自己的缝上，别的插件能 wrap / override）。停用插件 = 图标与面板一起撤下。
// 自动化 / Wiki / 安全与审计 2026-12-02 撤掉了：第一阶段不做，以后做成插件加回来。

import { GitPullRequestArrowIcon } from "lucide-react"
import { type Context, Seam } from "@vantaloom/workbench-kernel"

import { registerMessages, t } from "@vantaloom/plugin-sdk/shared/i18n"
import { RailReviewGlyph } from "@vantaloom/plugin-sdk/shared/sidebar-icons"

import { REVIEW_PANEL_SEAM } from "../modules/sidebar-panels/extension-points"
import { MESSAGES, NS } from "./i18n"
import { ReviewInnerPanel } from "./review-panel"

export const inject = ["shell", "ui", "pullRequests"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.pull-requests"))
  ctx.ui.defineSeam(REVIEW_PANEL_SEAM, ReviewInnerPanel)
  ctx.shell.registerRailItem({
    id: "review",
    label: t(NS, "rail.label"),
    i18nNs: NS,
    section: "primary",
    order: 30,
    icon: ({ active }) => <RailReviewGlyph active={active} />,
    panel: () => <Seam id={REVIEW_PANEL_SEAM} />,
  })
}
