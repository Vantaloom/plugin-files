// 机器文件系统系统插件（`core.machine-files`）：连接微内核 `MachineFilesService` 走本机与远端高速磁盘目录枚举。

import { HardDriveIcon } from "lucide-react"
import type { Context } from "@vantaloom/workbench-kernel"

import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

import { MACHINE_FILES_SERVICE } from "../modules/machine-files/api"
import { MESSAGES, NS } from "./i18n"
import { MachineFilesServiceImpl } from "./service/machine-files-service"

export const inject = ["backend"]
export const provides = [MACHINE_FILES_SERVICE]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.machine-files"))
  new MachineFilesServiceImpl(ctx)
}
