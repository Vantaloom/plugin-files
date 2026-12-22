import assert from "node:assert/strict"
import test from "node:test"

import { canOpenArtifactWithLocalSystem } from "./artifact-source-guard"

test("M-02: canOpenArtifactWithLocalSystem disables local openWithSystem for remote conversations, remote sourceNodeId, and machine:// paths", () => {
  const canonicalSelf = "node-self-abcdef123456"
  const normalizeNodeId = (id?: string | null): string => {
    const clean = id?.trim() || ""
    if (!clean || clean === "local" || clean === canonicalSelf) return "local"
    return clean
  }

  // 1. Local conversation + local native path -> allowed
  assert.equal(
    canOpenArtifactWithLocalSystem({
      conversationMachine: undefined,
      artifact: { sourcePath: "D:\\Projects\\report.pdf" },
      normalizeNodeId,
    }),
    true
  )

  // 2. Local conversation stamped with canonical self nodeId + sourceNodeId = canonicalSelf -> allowed
  assert.equal(
    canOpenArtifactWithLocalSystem({
      conversationMachine: canonicalSelf,
      artifact: { sourcePath: "D:\\Projects\\report.pdf", sourceNodeId: canonicalSelf },
      normalizeNodeId,
    }),
    true
  )

  // 3. Remote conversation machine -> disabled!
  assert.equal(
    canOpenArtifactWithLocalSystem({
      conversationMachine: "node-remote-linux",
      artifact: { sourcePath: "/srv/app/report.pdf" },
      normalizeNodeId,
    }),
    false
  )

  // 4. Local conversation, but artifact delivered from remote sourceNodeId -> disabled!
  assert.equal(
    canOpenArtifactWithLocalSystem({
      conversationMachine: "local",
      artifact: { sourcePath: "/srv/app/report.pdf", sourceNodeId: "node-remote-linux" },
      normalizeNodeId,
    }),
    false
  )

  // 5. Local conversation, but sourcePath is a machine:// URI -> disabled!
  assert.equal(
    canOpenArtifactWithLocalSystem({
      conversationMachine: "local",
      artifact: { sourcePath: "  MACHINE://node-remote-linux/srv/app/report.pdf" },
      normalizeNodeId,
    }),
    false
  )
})
