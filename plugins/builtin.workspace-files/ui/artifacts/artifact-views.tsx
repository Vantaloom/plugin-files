// 会话产物（L68）：新标签页里的「产物」分区与产物预览标签。
//   · 分区：这个会话（标签页组 = 会话）最新的 3 个，一行两个；「还有 N 个」展开最近一轮交付的全部产物；搜索时列出全部匹配的；
//   · 预览标签：按文件标签页同一套预览器尽量画出来（HTML 进沙箱、Markdown、代码着色、纯文本）；图片 / SVG 用共用的图片
//     查看器、视频用共用的播放器（L70，shared/media，带下载）；画不了的给文件信息与「在文件浏览器中定位 / 用系统程序打开」
//     （打开的是交付时读的源文件），查看器 / 播放器加载失败时也给这两个。

import * as React from "react"
import { CodeXmlIcon, ExternalLinkIcon, FolderSearchIcon } from "lucide-react"

import { Button } from "@vantaloom/ui/components/button"
import { toast } from "@vantaloom/ui/components/sonner"
import { type TabRenderProps, useContributions, useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import {
  type ArtifactContentState,
  type ConversationArtifact,
  useArtifactContent,
  useConversation,
  useConversationArtifacts,
  useConversationArtifactsReady,
} from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { FilePreview } from "../modules/file-viewer/api"
import { FILE_PREVIEWERS, type FilePreviewerEntry } from "../modules/file-viewer/extension-points"
import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
import { useMachineFiles } from "../../../builtin.machine-files/ui/modules/machine-files/api"
import { MoreToggle, NewTabSectionTitle } from "@vantaloom/plugin-sdk/plugins/tabs/api"
import { NEW_TAB_ITEM_ATTR, type NewTabSectionContext } from "@vantaloom/plugin-sdk/plugins/tabs/extension-points"
import type { FileContent } from "../modules/workspace-files/api"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { FileTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import { PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { FadingImage } from "@vantaloom/plugin-sdk/shared/media/fading-image"
import { ImageViewer, type ImageViewerAction } from "@vantaloom/plugin-sdk/shared/media/image-viewer"
import { svgIntrinsicSize } from "@vantaloom/plugin-sdk/shared/media/media-format"
import { VideoPlayer } from "@vantaloom/plugin-sdk/shared/media/video-player"
import { TabHeader, TabHeaderButton, TabHeaderSpacer, TabHeaderTitle } from "@vantaloom/plugin-sdk/shared/tab-header"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { canOpenArtifactWithLocalSystem } from "./artifact-source-guard"
import { isHtml, isVideo, previewPath } from "./artifact-preview"
import { NS as FILE_VIEWER_NS } from "../viewer/i18n"
import { decodeFlag } from "../viewer/ui-state"
import { NS } from "./i18n"

/** 分区收起时显示几个。 */
const SHOWN = 3

function extensionLabel(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot > 0 && name.length - dot <= 9 ? name.slice(dot + 1).toUpperCase() : ""
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const isSvg = (artifact: ConversationArtifact) => artifact.mimeType === "image/svg+xml" || /\.svg$/i.test(artifact.name)
const isVisual = (artifact: ConversationArtifact) => artifact.kind === "image" || isHtml(artifact) || isSvg(artifact)

/** 分区卡片上的缩略：看得见的产物画出内容（HTML 缩成四分之一），其余是彩色文件图标 + 类型。 */
function ArtifactThumb({ artifact }: { artifact: ConversationArtifact }) {
  const visual = isVisual(artifact)
  const content = useArtifactContent(visual ? artifact.id : undefined, artifact.conversationId)
  const svgSrc = React.useMemo(
    () => (isSvg(artifact) && content.text ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content.text)}` : undefined),
    [artifact, content.text]
  )
  if (visual && isHtml(artifact) && content.text) {
    return (
      <iframe
        sandbox="allow-scripts"
        srcDoc={content.text}
        tabIndex={-1}
        aria-hidden
        loading="lazy"
        className="pointer-events-none absolute top-0 left-0 size-[400%] origin-top-left scale-25 border-0 bg-white"
      />
    )
  }
  const src = svgSrc ?? (visual ? content.url : undefined)
  const glyph = <ThumbGlyph name={artifact.name} />
  return src ? <FadingImage src={src} alt={artifact.name} className="size-full object-contain" fallback={glyph} /> : glyph
}

function ThumbGlyph({ name }: { name: string }) {
  const type = extensionLabel(name)
  return (
    <span className="flex flex-col items-center gap-1">
      <FileTypeIcon name={name} className="size-7" />
      {type ? <span className="text-micro font-semibold text-muted-foreground">{type}</span> : null}
    </span>
  )
}

/** 分区里要显示的：收起时最新的几个；展开时再加上最近一轮交付的其余产物。 */
export function artifactSectionItems(
  artifacts: readonly ConversationArtifact[],
  expanded: boolean
): { shown: readonly ConversationArtifact[]; hidden: number } {
  const collapsed = artifacts.slice(0, SHOWN)
  const latestRound = artifacts[0]?.roundId
  const rest = latestRound ? artifacts.filter((a) => a.roundId === latestRound && !collapsed.includes(a)) : []
  return { shown: expanded ? [...collapsed, ...rest] : collapsed, hidden: rest.length }
}

export function ArtifactsSection({ groupId, query, open }: NewTabSectionContext) {
  const _t = useT(NS)
  const artifacts = useConversationArtifacts(groupId)
  const [expanded, setExpanded] = React.useState(false)
  const matches = query ? artifacts.filter((a) => `${a.name} ${a.summary}`.toLowerCase().includes(query)) : artifacts
  if (!matches.length) return null
  const { shown, hidden } = query ? { shown: matches, hidden: 0 } : artifactSectionItems(artifacts, expanded)
  return (
    <section>
      <NewTabSectionTitle>{_t("kind.artifact")}</NewTabSectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {shown.map((artifact) => (
          <button
            key={artifact.id}
            type="button"
            {...{ [NEW_TAB_ITEM_ATTR]: "" }}
            onClick={() =>
              open("artifact", {
                key: artifact.id,
                params: { id: artifact.id, name: artifact.name, conversationId: artifact.conversationId },
              })
            }
            className="vtl-card-hover flex h-31.25 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <span className="relative grid min-h-0 flex-1 place-items-center overflow-hidden bg-muted">
              <ArtifactThumb artifact={artifact} />
            </span>
            <span className="flex h-7 shrink-0 items-center gap-2 border-t border-border px-3">
              <FileTypeIcon name={artifact.name} className="size-3.5" />
              <span className="truncate text-body text-foreground">{artifact.name}</span>
            </span>
          </button>
        ))}
      </div>
      {query ? null : <MoreToggle hidden={hidden} open={expanded} onToggle={() => setExpanded((value) => !value)} />}
    </section>
  )
}

/** 产物内容 → 文件标签页预览器认的那份内容（文字类；图片、视频由共用的查看器 / 播放器画）。 */
function previewContent(artifact: ConversationArtifact, content: ArtifactContentState): FileContent | undefined {
  const base = { path: previewPath(artifact), versionId: String(artifact.updatedAt), size: artifact.byteLength, mime: artifact.mimeType }
  if (content.text !== undefined) return { ...base, kind: "text", text: content.text }
  return undefined
}

/** 「在文件浏览器中定位 / 用系统程序打开」交付时读的源文件（没有源文件路径时什么都不给）。 */
function ArtifactSourceActions({ artifact, groupId }: { artifact: ConversationArtifact; groupId: string }) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const files = useMachineFiles()
  const rawMachine = useConversation(artifact.conversationId).record.machine
  const canOpenLocal = canOpenArtifactWithLocalSystem({
    conversationMachine: rawMachine,
    artifact,
    normalizeNodeId: ctx.backend?.normalizeNodeId,
  })
  const source = artifact.sourcePath
  if (!source) return null
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => ctx.emit(CONVERSATION_EVENTS.revealFileRef, groupId, { path: source })}>
        <FolderSearchIcon />
        {_t("artifact.revealInFiles")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!canOpenLocal}
        onClick={() => {
          if (!canOpenLocal) return
          void files
            .openWithSystem({ id: "local" }, source)
            .catch((err: unknown) =>
              toast.error(_t("artifact.openFailed", { reason: err instanceof Error ? err.message : String(err) }))
            )
        }}
      >
        <ExternalLinkIcon />
        {_t("artifact.openWithSystem")}
      </Button>
    </>
  )
}

/** 画不了的格式：文件信息，在文件浏览器中定位 / 用系统程序打开（交付时读的源文件）。 */
function ArtifactFileInfo({ artifact, groupId }: { artifact: ConversationArtifact; groupId: string }) {
  return (
    <div className="grid min-h-full place-items-center p-6">
      <div className="flex flex-col items-center gap-3 text-body text-muted-foreground">
        <FileTypeIcon name={artifact.name} className="size-10" />
        <span className="text-foreground">{artifact.name}</span>
        <span>{formatBytes(artifact.byteLength)}</span>
        <div className="flex items-center gap-2">
          <ArtifactSourceActions artifact={artifact} groupId={groupId} />
        </div>
      </div>
    </div>
  )
}

/** 产物标签的表头没有下载 / 复制：放进查看器的药丸里（L70，和旧版查看器一样）。 */
const IMAGE_ACTIONS: readonly ImageViewerAction[] = ["download", "copy"]

/** 图片 / SVG 产物：共用的图片查看器（L70）。 */
function ArtifactImage({ artifact, content, groupId }: { artifact: ConversationArtifact; content: ArtifactContentState; groupId: string }) {
  const svgText = isSvg(artifact) ? content.text : undefined
  const svgSrc = React.useMemo(
    () => (svgText !== undefined ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}` : undefined),
    [svgText]
  )
  const intrinsic = React.useMemo(() => (svgText !== undefined ? svgIntrinsicSize(svgText) : undefined), [svgText])
  const src = svgSrc ?? content.url
  if (!src) return <ArtifactFileInfo artifact={artifact} groupId={groupId} />
  return (
    <ImageViewer
      src={src}
      name={artifact.name}
      byteSize={artifact.byteLength}
      mime={artifact.mimeType}
      intrinsicSize={intrinsic}
      actions={IMAGE_ACTIONS}
      checker
      errorActions={<ArtifactSourceActions artifact={artifact} groupId={groupId} />}
    />
  )
}

const isImageArtifact = (artifact: ConversationArtifact) =>
  isSvg(artifact) || artifact.kind === "image" || (artifact.mimeType?.startsWith("image/") ?? false)

const artifactViewState = { namespace: "builtin.workspace-files.artifact-preview", backendOnly: true }

export function ArtifactTabView({ tab, groupId, active }: TabRenderProps) {
  const _t = useT(NS)
  const fileLabel = useT(FILE_VIEWER_NS)
  const id = typeof tab.params?.id === "string" ? tab.params.id : ""
  const conversationId = typeof tab.params?.conversationId === "string" ? tab.params.conversationId : groupId
  const artifacts = useConversationArtifacts(conversationId)
  const ready = useConversationArtifactsReady(conversationId)
  const artifact = artifacts.find((a) => a.id === id)
  const infoOnly = artifact?.kind === "file" && !isVideo(artifact) && !isHtml(artifact)
  const content = useArtifactContent(artifact && !infoOnly ? id : undefined, conversationId)
  const previewers = useContributions<FilePreviewerEntry>(FILE_PREVIEWERS)
  const [raw, setRaw] = useUiState(artifactViewState, JSON.stringify([conversationId, id]), decodeFlag)
  const name = artifact?.name ?? artifactTabTitle(tab.params)

  let canToggle = false
  let body: React.ReactNode
  if (!artifact) {
    body = ready ? <EmptyState description={_t("artifact.missing")} /> : <PanelLoadingState label={_t("artifact.loading")} />
  } else if (infoOnly) {
    body = <ArtifactFileInfo artifact={artifact} groupId={groupId} />
  } else if (content.loading) {
    body = <PanelLoadingState label={_t("artifact.loading")} detail={artifact.name} />
  } else if (content.error) {
    body = <EmptyState description={_t("artifact.readError", { reason: content.error })} />
  } else if (content.url && isVideo(artifact)) {
    // 共用的视频播放器（L70）：放不了的格式照实显示原因，下面给下载与定位 / 用系统程序打开。
    body = (
      <VideoPlayer
        key={`${artifact.id}@${artifact.updatedAt}`}
        src={content.url}
        name={artifact.name}
        mime={artifact.mimeType}
        download
        active={active}
        errorActions={<ArtifactSourceActions artifact={artifact} groupId={groupId} />}
      />
    )
  } else if (isImageArtifact(artifact) && (content.url || content.text !== undefined)) {
    body = <ArtifactImage key={`${artifact.id}@${artifact.updatedAt}`} artifact={artifact} content={content} groupId={groupId} />
  } else {
    const preview = previewContent(artifact, content)
    canToggle = Boolean(preview && previewers.find((entry) => entry.match(preview.path, preview))?.rendered)
    body = preview ? (
      <FilePreview key={`${artifact.id}@${artifact.updatedAt}`} path={preview.path} content={preview} raw={raw} />
    ) : (
      <ArtifactFileInfo artifact={artifact} groupId={groupId} />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TabHeader>
        <TabHeaderTitle icon={<FileTypeIcon name={name} />}>{name}</TabHeaderTitle>
        {canToggle ? (
          <>
            <TabHeaderSpacer />
            <TabHeaderButton
              label={fileLabel(raw ? "file.showRendered" : "file.showSource")}
              pressed={raw}
              onClick={() => setRaw((previous) => !previous)}
            >
              <CodeXmlIcon />
            </TabHeaderButton>
          </>
        ) : null}
      </TabHeader>
      <div className="min-h-0 flex-1 overflow-auto bg-background">{body}</div>
    </div>
  )
}

export function artifactTabTitle(params?: Readonly<Record<string, unknown>>): string {
  return typeof params?.name === "string" && params.name.trim() ? params.name : t(NS, "kind.artifact")
}
