import type { ConversationArtifact } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"

type PreviewMetadata = Pick<ConversationArtifact, "name" | "kind" | "mimeType">

export function isHtml(artifact: PreviewMetadata): boolean {
  return artifact.kind === "html" || /^text\/html(?:;|$)/i.test(artifact.mimeType ?? "") || /\.html?$/i.test(artifact.name)
}

export function isVideo(artifact: PreviewMetadata): boolean {
  return artifact.kind === "video" || /^video\//i.test(artifact.mimeType ?? "")
}

// 交付标题可覆盖文件名。只为预览器补上类型，保留标签标题与源文件路径。
export function previewPath(artifact: PreviewMetadata): string {
  if (isHtml(artifact) && !/\.html?$/i.test(artifact.name)) return `${artifact.name}.html`
  return artifact.name
}
