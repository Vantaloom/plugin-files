/** 工作根的完整路径 + 根内相对路径（用 `/` 分隔）→ 那台机器上的完整路径。 */
export function fullPathOf(rootPath: string, path: string): string {
  if (!path) return rootPath
  const separator = rootPath.includes("\\") ? "\\" : "/"
  return `${rootPath.replace(/[\\/]+$/, "")}${separator}${path.split("/").join(separator)}`
}
