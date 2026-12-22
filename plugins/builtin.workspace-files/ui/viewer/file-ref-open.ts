// 回复里的文件引用、产物的源文件：点了才去找（L68 第 11、13、18 条；L88 智能体原生目录；L96 跨机 `machine://<nodeId>/<path>`）。
// 核心解析与探测逻辑在 `file-ref-open-core.ts`（纯 TS，供单测直接加载）；这里挂上工作台的 `toast.error` 提示。

import { toast } from "@vantaloom/ui/components/sonner"
import type { Context } from "@vantaloom/workbench-kernel"

import type { FileRefRequest } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"

import {
  openFileRefCore,
  parseFileRefTarget,
  resolveLocalImageUrlCore,
  revealFileRefCore,
} from "./file-ref-open-core"

export { parseFileRefTarget }

const toastError = (msg: string) => {
  toast.error(msg)
}

/** 点文件引用：找到就在标签页里开（文件夹在「文件」卡片里定位），找不到提示。 */
export function openFileRef(ctx: Context, groupId: string, ref: FileRefRequest): Promise<void> {
  return openFileRefCore(ctx, groupId, ref, toastError)
}

/** 右键「在文件浏览器中定位」：在工作文件夹 / 智能体目录里找到就让「文件」卡片定位过去，找不到提示。 */
export function revealFileRef(ctx: Context, groupId: string, ref: FileRefRequest): Promise<void> {
  return revealFileRefCore(ctx, groupId, ref, toastError)
}

/** 对话流行内图片（L88 / L96）：按同一套文件引用候选集在目标机器上找图片并读出可渲染的 data URL。 */
export function resolveLocalImageUrl(ctx: Context, groupId: string, target: string): Promise<string | undefined> {
  return resolveLocalImageUrlCore(ctx, groupId, target)
}
