// 快速访问里哪些是用户自己收藏的：后端把自带位置和收藏放在同一节，只能按 id 区分。
const BUILTIN_PLACE_IDS = new Set(["desktop", "downloads", "documents", "pictures", "home-projects"])

export function isFavoritePlace(place: { id: string; section: "top" | "quick" | "drives" }): boolean {
  return place.section === "quick" && !BUILTIN_PLACE_IDS.has(place.id)
}

// 和后端去重的口径一致：不分大小写，忽略结尾的分隔符。
const pathKey = (path: string) => (path.replace(/[\\/]+$/, "") || path).toLowerCase()

/** 导航窗格里指向这个路径的那一项。 */
export function findPlace<T extends { path: string }>(places: readonly T[], path: string): T | undefined {
  const key = pathKey(path)
  return places.find((place) => pathKey(place.path) === key)
}
