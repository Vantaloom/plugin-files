import type { FsEntry } from "../modules/machine-files/api"

type PathEntry = Pick<FsEntry, "path" | "kind">

export function selectedTargets<T extends PathEntry>(entries: T[], folderMode: boolean): T[] {
  if (folderMode) return entries.filter((entry) => entry.kind !== "file")
  if (entries.length === 1) return entries
  return entries.filter((entry) => entry.kind === "file")
}

export function selectionAction(targets: PathEntry[], folderMode: boolean) {
  if (targets.length === 0) return
  if (folderMode) {
    if (targets.some((entry) => entry.kind === "file")) return { kind: "need-folder" } as const
  } else if (targets.some((entry) => entry.kind !== "file")) {
    if (targets.length === 1) return { kind: "navigate", path: targets[0]!.path } as const
    return { kind: "need-file" } as const
  }
  return { kind: "finish", paths: targets.map((entry) => entry.path) } as const
}

export async function resolveTypedEntry(
  path: string,
  parent: string | null,
  windows: boolean,
  loadDirectory: (path: string) => Promise<readonly PathEntry[] | undefined>
): Promise<PathEntry | undefined> {
  if (parent !== null) {
    const entries = await loadDirectory(parent)
    const match = entries?.find((entry) => entry.path === path)
      ?? (windows ? entries?.find((entry) => entry.path.toLowerCase() === path.toLowerCase()) : undefined)
    if (match) return match
  }
  // Roots and paths like "." may have no matching entry in the parent list.
  if (await loadDirectory(path) !== undefined) return { path, kind: "folder" }
}
