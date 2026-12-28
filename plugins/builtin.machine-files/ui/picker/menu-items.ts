// 选择窗口里右键出现哪些项。不适用的项直接不给；分组之间画一条线。

export type MenuId =
  | "open"
  | "choose"
  | "openWithSystem"
  | "openInManager"
  | "newFolder"
  | "addFavorite"
  | "removeFavorite"
  | "rename"
  | "refresh"
  | "copyName"
  | "copyPath"

export type MenuTarget =
  | { type: "entries"; entries: readonly { path: string; kind: "folder" | "file" | "drive" }[] }
  /** 列表空白处：说的是当前文件夹。 */
  | { type: "blank"; path: string }
  /** 左侧导航里的一项。 */
  | { type: "place"; path: string; favorite: boolean }

export interface MenuContext {
  /** 只有本机能调起系统的程序：别的机器会开在那台机器的屏幕上。 */
  local: boolean
  /** 这个路径能收藏时给 "add"，已经收藏给 "remove"，不能收藏给 null。 */
  favorite: (path: string) => "add" | "remove" | null
  canCreate: boolean
  /** 当前位置是「此电脑」这类没有路径的顶层。 */
  atVirtualRoot: boolean
}

export function menuGroups(target: MenuTarget, context: MenuContext): MenuId[][] {
  const favorite = (path: string): MenuId[] => {
    const state = context.favorite(path)
    return state ? [state === "add" ? "addFavorite" : "removeFavorite"] : []
  }
  const copy: MenuId[] = ["copyName", "copyPath"]
  let groups: MenuId[][]
  if (target.type === "place") {
    groups = target.favorite ? [["open"], ["removeFavorite"], copy] : [["open"], ["copyPath"]]
  } else if (target.type === "blank") {
    groups = [
      context.canCreate ? ["newFolder"] : [],
      favorite(target.path),
      ["refresh"],
      context.atVirtualRoot ? [] : ["copyPath"],
    ]
  } else if (target.entries.length > 1) {
    groups = [copy]
  } else {
    const entry = target.entries[0]
    if (!entry) return []
    const system: MenuId[] = context.local ? [entry.kind === "file" ? "openWithSystem" : "openInManager"] : []
    groups = [
      [entry.kind === "file" ? "choose" : "open", ...system],
      entry.kind === "file" ? [] : favorite(entry.path),
      entry.kind === "drive" ? [] : ["rename"],
      copy,
    ]
  }
  return groups.filter((group) => group.length > 0)
}
