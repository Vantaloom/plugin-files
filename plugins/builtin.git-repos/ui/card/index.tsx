// 右侧「Git」卡片（builtin.companion-git）：右轨第 4 个按钮。跟着当前会话所在的机器走；会话的工作文件夹里扫出来的仓库
// 能切换；「现在怎么样」一块大白话 + 改动 / 历史（提交图谱）/ 分支 / 拉取请求四页。卡片上不直接动仓库，要做的事
// 都变成 Git token 放进对话框交给 agent。数据只经服务 gitRepos（core.git-repos）与 pullRequests。
// 设计与后端计划：docs/research/v3-git-2026-12/README.md。

import { GitBranchIcon } from "lucide-react"
import { type Context, Seam } from "@vantaloom/workbench-kernel"

import { CompanionGitGlyph } from "@vantaloom/plugin-sdk/plugins/companion/api"

import { GIT_PANEL_SEAM } from "../modules/companion-git/extension-points"
import { GitCompanionPanel } from "./git-panel"
import { MESSAGES } from "./i18n"
import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export const inject = ["shell", "ui", "tabs", "gitRepos", "conversations"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.git-repos"))
  ctx.ui.defineSeam(GIT_PANEL_SEAM, GitCompanionPanel)
  ctx.shell.registerCompanionItem({
    id: "git",
    label: "Git",
    i18nNs: NS,
    order: 40,
    icon: ({ active }) => <CompanionGitGlyph active={active} />,
    panel: () => <Seam id={GIT_PANEL_SEAM} />,
  })
}
