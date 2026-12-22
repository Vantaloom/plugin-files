// Git 仓库系统插件（`core.git-repos`）：连接微内核 `GitReposService` 驱动 3 层限深多仓扫描、零分配流式提交图谱与逐文件差异。

import { GitBranchIcon } from "lucide-react"
import type { Context } from "@vantaloom/workbench-kernel"

import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

import { GIT_REPOS_SERVICE } from "../modules/git-repos/api"
import { MESSAGES, NS } from "./i18n"
import { GitReposServiceImpl } from "./service/git-repos-service"

export const inject = ["conversations", "workspaceFiles", "backend"]
export const provides = [GIT_REPOS_SERVICE]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.git-repos"))
  new GitReposServiceImpl(ctx)
}
