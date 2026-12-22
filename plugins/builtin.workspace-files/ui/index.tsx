// 工作区文件的界面：数据服务，右侧的文件树，文件标签和改动标签，输入框上的机器与文件夹，会话产物的预览。

import type { Context } from "@vantaloom/workbench-kernel"

import * as workspace from "./workspace/index"
import * as card from "./card/index"
import { changesTabs, fileTabs } from "./viewer/index"
import * as chips from "./chips/index"
import * as artifacts from "./artifacts/index"

export const provides = workspace.provides

export function apply(ctx: Context): void {
  ctx.plugin(workspace)
  ctx.plugin(card)
  ctx.plugin(changesTabs)
  ctx.plugin(fileTabs)
  ctx.plugin(chips)
  ctx.plugin(artifacts)
}
