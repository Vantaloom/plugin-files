// 列表里敲字母跳到对应的项，规则同 Windows 资源管理器。

/** 两次按键隔得比这久就重新开始。 */
const RESET_MS = 1000

export interface TypeAhead {
  text: string
  at: number
}

export function typeAhead(previous: TypeAhead, key: string, at: number): TypeAhead {
  return { text: (at - previous.at > RESET_MS ? "" : previous.text) + key.toLowerCase(), at }
}

/** 应该选中第几项；没有匹配的给 -1。current 是现在选中的项（没有是 -1）。 */
export function typeAheadIndex(names: readonly string[], current: number, text: string): number {
  const chars = [...text]
  // 一直按同一个键：找下一个以它开头的；否则按整串前缀找，当前项还匹配就不动。
  const repeated = chars.every((char) => char === chars[0])
  const prefix = repeated ? chars[0] : text
  if (!prefix) return -1
  const start = current < 0 ? 0 : repeated ? current + 1 : current
  for (let offset = 0; offset < names.length; offset++) {
    const index = (start + offset) % names.length
    if (names[index]!.toLowerCase().startsWith(prefix)) return index
  }
  return -1
}
