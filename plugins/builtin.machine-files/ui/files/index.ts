// 机器文件的数据：经 `MachineFilesService` 列出本机和别的机器上的文件夹。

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
