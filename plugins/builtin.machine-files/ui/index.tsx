// 机器文件的界面：数据服务，和选文件、选文件夹的窗口。

import type { Context } from "@vantaloom/workbench-kernel"

import * as files from "./files/index"
import * as picker from "./picker/index"

export const provides = [...files.provides, ...picker.provides]

export function apply(ctx: Context): void {
  ctx.plugin(files)
  ctx.plugin(picker)
}
