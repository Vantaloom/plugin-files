import type { ConversationArtifact } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"

/**
 * Determines whether an artifact's `sourcePath` can be opened directly via the local OS shell (`openWithSystem`).
 * Disabled (`false`) whenever:
 * 1. `sourcePath` is empty or starts with `machine://`, OR
 * 2. `conversationMachine` normalizes to a non-`"local"` remote node, OR
 * 3. `artifact.sourceNodeId` is present and normalizes to a non-`"local"` remote node.
 */
export function canOpenArtifactWithLocalSystem(params: {
  conversationMachine?: string | null
  artifact: Pick<ConversationArtifact, "sourcePath" | "sourceNodeId">
  normalizeNodeId?: (nodeId?: string | null) => string
}): boolean {
  const rawPath = params.artifact.sourcePath?.trim()
  if (!rawPath) return false
  if (rawPath.toLowerCase().startsWith("machine://")) return false

  const norm = (id?: string | null): string =>
    params.normalizeNodeId ? params.normalizeNodeId(id) : (id?.trim() || "local")

  if (norm(params.conversationMachine) !== "local") return false
  if (params.artifact.sourceNodeId && norm(params.artifact.sourceNodeId) !== "local") return false
  return true
}
