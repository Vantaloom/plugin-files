// 拉取请求的界面：数据服务，拉取请求标签，审查页，左轨的审查列表。

import type { Context } from "@vantaloom/workbench-kernel"

import * as data from "./data/index"
import * as tab from "./tab/index"
import * as review from "./review/index"
import * as rail from "./rail/index"

export const provides = data.provides

export function apply(ctx: Context): void {
  ctx.plugin(data)
  ctx.plugin(tab)
  ctx.plugin(review)
  ctx.plugin(rail)
}
