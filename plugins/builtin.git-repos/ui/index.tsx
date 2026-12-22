// Git 的界面：数据服务，右侧的 Git 卡片，对话顶栏上的分支与拉取请求。

import type { Context } from "@vantaloom/workbench-kernel"

import * as repos from "./repos/index"
import * as card from "./card/index"
import * as header from "./header/index"

export const provides = repos.provides

export function apply(ctx: Context): void {
  ctx.plugin(repos)
  ctx.plugin(card)
  ctx.plugin(header)
}
