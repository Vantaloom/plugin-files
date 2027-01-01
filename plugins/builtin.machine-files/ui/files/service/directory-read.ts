import { Code, ConnectError } from "@connectrpc/connect"

// ListDirectory reports ENOTDIR / ERROR_DIRECTORY as FailedPrecondition.
// The picker uses undefined for paths it can no longer browse.
export async function readDirectory<T extends { exists: boolean }>(
  request: Promise<T>
): Promise<T | undefined> {
  try {
    const result = await request
    return result.exists ? result : undefined
  } catch (error) {
    if (error instanceof ConnectError && error.code === Code.FailedPrecondition) return undefined
    throw error
  }
}
