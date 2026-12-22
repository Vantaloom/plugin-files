// 回复里的文件引用点了以后去哪找（L68 第 11、13、18 条；L88 各智能体原生目录）。纯函数，单测钉住：
//   · file:// 地址先解码路径并剥掉 #L 行号锚点；$CODEX_HOME/... 剥成相对路径；
//   · Windows 宿主上 /c/... → C:\...，/tmp/... → 本机系统临时目录（并续试草稿区与智能体目录）；
//   · 绝对路径（盘符 / UNC / POSIX）就是它；~ 换成会话所在机器的主文件夹；
//   · 相对路径依次按：用户选的工作文件夹 → Vantaloom 草稿区 → 本会话智能体原生目录（agentNative）去拼；
//     若首段与草稿区 / 智能体目录末级同名（如 scratchpad/a.md、generated_images/p.png），追加去重首段后的候选；
//   · 「在文件浏览器中定位」认所有挂在文件树里的根（含草稿区与智能体目录），并兼容 macOS /tmp ↔ /private/tmp。

export interface RootLike {
  id: string
  displayPath: string
  scratchpad?: boolean
  agentNative?: boolean
}

const DRIVE = /^[A-Za-z]:[\\/]/

export function isAbsolutePathLike(path: string): boolean {
  return DRIVE.test(path) || path.startsWith("\\\\") || path.startsWith("/")
}

function separatorOf(base: string): "\\" | "/" {
  return base.includes("\\") || /^[A-Za-z]:$/.test(base) ? "\\" : "/"
}

/** base 下面的相对路径（. 与 .. 照常处理；分隔符跟 base 走）。.. 越过 base 的根时给 undefined。 */
export function joinUnder(base: string, rel: string): string | undefined {
  const sep = separatorOf(base)
  const parts = base.replace(/[\\/]+$/, "").split(/[\\/]/)
  const head = parts.length > 0 && (parts[0] === "" || /^[A-Za-z]:$/.test(parts[0]!)) ? 1 : 0
  for (const piece of rel.split(/[\\/]/)) {
    if (piece === "" || piece === ".") continue
    if (piece === "..") {
      if (parts.length <= head) return undefined
      parts.pop()
      continue
    }
    parts.push(piece)
  }
  if (head === 1 && parts.length === 1) return `${parts[0]}${sep}`
  return parts.join(sep)
}

function decodeInputPath(raw: string): string | null {
  let text = raw.trim()
  if (!text) return null
  if (/^file:\/\//i.test(text)) {
    let rest = text.slice(7)
    if (rest.toLowerCase().startsWith("localhost/")) rest = rest.slice(9)
    const cut = rest.search(/[?#]/)
    if (cut >= 0) rest = rest.slice(0, cut)
    try {
      rest = decodeURIComponent(rest)
    } catch {
      return null
    }
    if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1)
    text = rest
  } else {
    text = text.replace(/#L\d{1,7}(?:-L?\d{1,7})?$/i, "")
  }
  const lineSuffix = /^(.+?):\d{1,7}(?::\d{1,7}|-\d{1,7})?$/.exec(text)
  if (lineSuffix && lineSuffix[1] && !/^[A-Za-z]$/.test(lineSuffix[1])) {
    text = lineSuffix[1]
  }
  return text.trim() || null
}

function isWindowsHost(roots: readonly RootLike[], home: string | undefined): boolean {
  if (home && (DRIVE.test(home) || home.startsWith("\\\\"))) return true
  return roots.some((r) => DRIVE.test(r.displayPath) || r.displayPath.startsWith("\\\\"))
}

function windowsTempDir(roots: readonly RootLike[], home: string | undefined): string | undefined {
  if (home && DRIVE.test(home)) {
    return joinUnder(home, "AppData\\Local\\Temp")
  }
  for (const r of roots) {
    const m = /^([A-Za-z]:\\Users\\[^\\/]+)(?:[\\/]|$)/i.exec(r.displayPath)
    if (m?.[1]) return `${m[1]}\\AppData\\Local\\Temp`
  }
  return undefined
}

function leafNameOf(displayPath: string): string {
  const trimmed = displayPath.replace(/[\\/]+$/, "")
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

function appendRootCandidates(out: string[], root: RootLike, rel: string): void {
  const joined = joinUnder(root.displayPath, rel)
  if (joined && !out.includes(joined)) out.push(joined)
  if (root.agentNative || root.scratchpad) {
    const leaf = leafNameOf(root.displayPath)
    const relNorm = rel.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "")
    if (leaf && relNorm.toLowerCase().startsWith(`${leaf.toLowerCase()}/`)) {
      const rest = relNorm.slice(leaf.length + 1)
      if (rest) {
        const deduped = joinUnder(root.displayPath, rest)
        if (deduped && !out.includes(deduped)) out.push(deduped)
      }
    }
  }
}

/** 点一个引用要依次找的地方（绝对路径一个；相对路径依次工作文件夹、草稿区、智能体原生目录）。home 不知道时 ~ 路径没有候选。 */
export function fileRefCandidates(path: string, roots: readonly RootLike[], home: string | undefined): string[] {
  const decoded = decodeInputPath(path)
  if (!decoded) return []

  let clean = decoded
  let fromCodexHome = false
  const codexMatch = /^\$(?:CODEX_HOME|\{CODEX_HOME\})(?:[\\/](.*))?$/i.exec(clean)
  if (codexMatch) {
    fromCodexHome = true
    clean = (codexMatch[1] ?? "").trim()
    if (!clean) {
      const codexRoots = roots.filter((r) => r.agentNative).map((r) => r.displayPath)
      return codexRoots
    }
  }

  if (/^~[\\/]/.test(clean)) {
    const joined = home ? joinUnder(home, clean.slice(2)) : undefined
    return joined ? [joined] : []
  }

  const userRoots = roots.filter((r) => !r.scratchpad && !r.agentNative)
  const scratchRoots = roots.filter((r) => r.scratchpad && !r.agentNative)
  const agentRoots = roots.filter((r) => r.agentNative)

  if (!fromCodexHome && isWindowsHost(roots, home) && clean.startsWith("/") && !clean.startsWith("//")) {
    const msys = /^\/([A-Za-z])(?:\/(.*))?$/.exec(clean)
    if (msys) {
      const drive = `${msys[1]!.toUpperCase()}:\\`
      const rest = msys[2] ?? ""
      const joined = rest ? joinUnder(drive, rest) : drive
      return joined ? [joined] : []
    }
    const tmpMatch = /^\/(?:private\/tmp|var\/tmp|tmp)(?:\/(.*))?$/i.exec(clean)
    if (tmpMatch) {
      const rest = (tmpMatch[1] ?? "").replace(/^\/+/, "")
      const out: string[] = []
      const winTemp = windowsTempDir(roots, home)
      if (winTemp) {
        const mapped = rest ? joinUnder(winTemp, rest) : winTemp
        if (mapped && !out.includes(mapped)) out.push(mapped)
      }
      if (rest) {
        for (const root of [...scratchRoots, ...agentRoots]) {
          appendRootCandidates(out, root, rest)
        }
      }
      return out.length > 0 ? out : [clean]
    }
  }

  if (!fromCodexHome && isAbsolutePathLike(clean)) return [clean]

  const ordered = fromCodexHome
    ? [...agentRoots, ...userRoots, ...scratchRoots]
    : [...userRoots, ...scratchRoots, ...agentRoots]
  const out: string[] = []
  for (const root of ordered) {
    appendRootCandidates(out, root, clean)
  }
  return out
}

function comparable(path: string): string {
  const norm = path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
  if (norm === "/private/tmp") return "/tmp"
  if (norm.startsWith("/private/tmp/")) return `/tmp/${norm.slice("/private/tmp/".length)}`
  return norm
}

/** 完整路径落在哪个工作文件夹里（不在任何一个里给 undefined）。比较不分大小写、不分分隔符，兼容 /tmp ↔ /private/tmp。 */
export function rootContaining<R extends RootLike>(full: string, roots: readonly R[]): R | undefined {
  const target = comparable(full)
  let best: R | undefined
  let bestLen = -1
  for (const root of roots) {
    const base = comparable(root.displayPath)
    if (!base) continue
    if ((target === base || target.startsWith(`${base}/`)) && base.length > bestLen) {
      best = root
      bestLen = base.length
    }
  }
  return best
}

/** 把落在 root 里的路径规整成以 root.displayPath 为前缀与分隔符的写法（解决 /tmp vs /private/tmp、/ vs \ 导致树定位失配）。 */
export function canonicalPathInRoot(full: string, root: RootLike): string {
  const fullUnix = full.replace(/\\/g, "/").replace(/\/+$/, "")
  const baseUnix = root.displayPath.replace(/\\/g, "/").replace(/\/+$/, "")
  const rootTrimmed = root.displayPath.replace(/[\\/]+$/, "") || root.displayPath

  if (fullUnix.toLowerCase() === baseUnix.toLowerCase()) return rootTrimmed
  if (fullUnix.toLowerCase().startsWith(`${baseUnix.toLowerCase()}/`)) {
    const rel = fullUnix.slice(baseUnix.length + 1)
    return joinUnder(root.displayPath, rel) ?? full
  }

  const fullAlias = fullUnix.replace(/^\/private\/tmp(?=\/|$)/i, "/tmp")
  const baseAlias = baseUnix.replace(/^\/private\/tmp(?=\/|$)/i, "/tmp")
  if (fullAlias.toLowerCase() === baseAlias.toLowerCase()) return rootTrimmed
  if (fullAlias.toLowerCase().startsWith(`${baseAlias.toLowerCase()}/`)) {
    const rel = fullAlias.slice(baseAlias.length + 1)
    return joinUnder(root.displayPath, rel) ?? full
  }
  return full
}

/** 上一级目录与名字（Windows 盘符根给「D:\」）。 */
export function splitParent(full: string): { dir: string; name: string } | undefined {
  const trimmed = full.replace(/[\\/]+$/, "")
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  if (cut < 0) return undefined
  const name = trimmed.slice(cut + 1)
  let dir = trimmed.slice(0, cut)
  if (/^[A-Za-z]:$/.test(dir)) dir = `${dir}${trimmed[cut]}`
  if (dir === "") dir = "/"
  return name ? { dir, name } : undefined
}
