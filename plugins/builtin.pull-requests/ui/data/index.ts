import type { Context } from "@vantaloom/workbench-kernel"

import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

import { PULL_REQUESTS_SERVICE } from "../modules/pull-requests/api"
import { MESSAGES, NS } from "./i18n"
import { UnimplementedPullRequestsService } from "./unimplemented-pr-service"

export const inject = ["shell", "workspaceFiles"]
export const provides = [PULL_REQUESTS_SERVICE]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.pull-requests"))
  new UnimplementedPullRequestsService(ctx)
}
