// 文件标签版本下拉里的「智能体改动前 / 后」：智能体在这个会话里每次改这个文件之前、之后的样子（后端会话文件夹插件的
// 文件历史），按会话所在的机器取。

import { create } from "@bufbuild/protobuf"
import {
  CommandMetaSchema,
  FileHistoryService,
  ListFileVersionsRequestSchema,
  QosTier,
  ReadFileVersionRequestSchema,
} from "@vantaloom/contracts"
import type { Context } from "@vantaloom/workbench-kernel"

import type { FileContent, FileVersion } from "../modules/workspace-files/api"
import type { FileVersionArgs, FileVersionSourceEntry } from "../modules/workspace-files/extension-points"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"

const SOURCE_ID = "session-files.history"

function absPathOf(args: FileVersionArgs): string {
  const root = args.root.displayPath.replace(/[\\/]+$/, "")
  return `${root}/${args.path}`
}

function decodeBase64(content: string): Uint8Array {
  const bin = atob(content)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export function agentHistoryVersions(ctx: Context): FileVersionSourceEntry {
  const rpc = () => ctx.backend.transport.client(FileHistoryService)
  const target = (conversationId: string) => {
    const nodeId = ctx.backend.normalizeNodeId(ctx.conversations.get(conversationId).record.machine)
    return {
      meta: create(CommandMetaSchema, {
        commandId: crypto.randomUUID(),
        qos: QosTier.P1_CONTROL,
        targetNodeId: nodeId,
        clientSentAtUnixMs: BigInt(Date.now()),
      }),
      options: nodeId === "local" ? undefined : { headers: { "X-Vantaloom-Node-Id": nodeId } },
    }
  }
  return {
    id: SOURCE_ID,
    async listVersions(args) {
      const { meta, options } = target(args.conversationId)
      const { versions } = await rpc().listFileVersions(
        create(ListFileVersionsRequestSchema, { meta, conversationId: args.conversationId, path: absPathOf(args) }),
        options
      )
      return versions.map(
        (v): FileVersion => ({
          id: `${SOURCE_ID}:${v.id}`,
          kind: "history",
          sourceId: SOURCE_ID,
          at: Number(v.createdAtUnixMs),
          message: v.state === "before" ? t(NS, "history.before") : t(NS, "history.after"),
          author: v.toolName || undefined,
          shortId: v.mutationId,
        })
      )
    },
    async readVersion(args, version): Promise<FileContent> {
      // id = <来源>:<mutationId>:<state>
      const rest = version.id.slice(SOURCE_ID.length + 1)
      const cut = rest.lastIndexOf(":")
      const { meta, options } = target(args.conversationId)
      const res = await rpc().readFileVersion(
        create(ReadFileVersionRequestSchema, {
          meta,
          conversationId: args.conversationId,
          mutationId: rest.slice(0, cut),
          state: rest.slice(cut + 1),
          path: absPathOf(args),
        }),
        options
      )
      const file = { path: args.path, versionId: version.id, size: Number(res.size), mime: res.mimeType || undefined }
      if (res.encoding !== "base64") return { ...file, kind: "text", text: res.content }
      if (res.mimeType.startsWith("image/") && !res.truncated) {
        const url = URL.createObjectURL(new Blob([decodeBase64(res.content) as BlobPart], { type: res.mimeType }))
        return { ...file, kind: "image", url }
      }
      return { ...file, kind: "binary" }
    },
  }
}
