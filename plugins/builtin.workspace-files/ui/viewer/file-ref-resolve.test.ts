// 文件引用点了去哪找（L68 第 11、13 条；L88 各智能体原生目录）：绝对路径、~、file://、$CODEX_HOME、Windows /c 与 /tmp、
// 相对路径依次用户工作文件夹 → 草稿区 → 智能体原生目录（末级名去重）、定位兼容 /tmp ↔ /private/tmp。

import assert from "node:assert/strict"
import test from "node:test"

import { canonicalPathInRoot, fileRefCandidates, joinUnder, rootContaining, splitParent } from "./file-ref-resolve.ts"

const roots = [
  { id: "scratch", displayPath: "C:\\Users\\me\\.vantaloom\\scratch\\c1", scratchpad: true },
  { id: "ws", displayPath: "D:\\Projects\\app" },
  { id: "ws2", displayPath: "D:\\Projects\\lib" },
]

test("相对路径：先用户选的工作文件夹（按顺序），草稿区最后；. 与 .. 照常处理", () => {
  assert.deepEqual(fileRefCandidates("src/a.ts", roots, undefined), [
    "D:\\Projects\\app\\src\\a.ts",
    "D:\\Projects\\lib\\src\\a.ts",
    "C:\\Users\\me\\.vantaloom\\scratch\\c1\\src\\a.ts",
  ])
  assert.deepEqual(fileRefCandidates("./b.md", [roots[1]!], undefined), ["D:\\Projects\\app\\b.md"])
  assert.deepEqual(fileRefCandidates("../lib/c.go", [roots[1]!], undefined), ["D:\\Projects\\lib\\c.go"])
  assert.deepEqual(fileRefCandidates("a.ts", [], undefined), [])
})

test("L88：智能体原生目录排在用户工作文件夹与草稿区之后，末级同名首段自动去重；$CODEX_HOME 优先智能体目录", () => {
  const withAgents = [
    ...roots,
    { id: "ag-brain", displayPath: "C:\\Users\\me\\.gemini\\antigravity-cli\\brain\\sid-1", agentNative: true },
    { id: "ag-claude", displayPath: "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid-2\\scratchpad", agentNative: true },
    { id: "ag-codex", displayPath: "C:\\Users\\me\\.codex\\generated_images", agentNative: true },
  ]
  assert.deepEqual(fileRefCandidates("task.md", withAgents, undefined), [
    "D:\\Projects\\app\\task.md",
    "D:\\Projects\\lib\\task.md",
    "C:\\Users\\me\\.vantaloom\\scratch\\c1\\task.md",
    "C:\\Users\\me\\.gemini\\antigravity-cli\\brain\\sid-1\\task.md",
    "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid-2\\scratchpad\\task.md",
    "C:\\Users\\me\\.codex\\generated_images\\task.md",
  ])
  // 写成 scratchpad/plan.md 时对末级名为 scratchpad 的智能体目录追加去重后的候选。
  const scratchCandidates = fileRefCandidates("scratchpad/plan.md", withAgents, undefined)
  assert.ok(scratchCandidates.includes("C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid-2\\scratchpad\\plan.md"))
  // $CODEX_HOME/generated_images/cat.png 与 ${CODEX_HOME}/generated_images/cat.png 优先落在 Codex 原生目录且不双拼 generated_images。
  const codexCandidates = fileRefCandidates("$CODEX_HOME/generated_images/cat.png", withAgents, undefined)
  assert.ok(codexCandidates.includes("C:\\Users\\me\\.codex\\generated_images\\cat.png"))
  assert.equal(
    codexCandidates.indexOf("C:\\Users\\me\\.codex\\generated_images\\cat.png") <
      codexCandidates.indexOf("D:\\Projects\\app\\generated_images\\cat.png"),
    true
  )
  const bracedCodex = fileRefCandidates("${CODEX_HOME}/generated_images/dog.png", withAgents, undefined)
  assert.ok(bracedCodex.includes("C:\\Users\\me\\.codex\\generated_images\\dog.png"))
})

test("绝对路径就是它；~ 换成主文件夹（不知道主文件夹时没有候选）", () => {
  assert.deepEqual(fileRefCandidates("D:/x/y.txt", roots, undefined), ["D:/x/y.txt"])
  assert.deepEqual(fileRefCandidates("/home/me/a.py", roots, undefined), ["/home/me/a.py"])
  assert.deepEqual(fileRefCandidates("~/.codex/config.toml", roots, "/home/me"), ["/home/me/.codex/config.toml"])
  assert.deepEqual(fileRefCandidates("~/a.txt", roots, "C:\\Users\\me"), ["C:\\Users\\me\\a.txt"])
  assert.deepEqual(fileRefCandidates("~/a.txt", roots, undefined), [])
})

test("L88：file:// 解码（含空格、#L 行号）与 Windows 宿主上 /d/...、/tmp/... 规整", () => {
  assert.deepEqual(fileRefCandidates("file:///D:/Projects/app/src/a%20b.ts#L12", roots, undefined), [
    "D:/Projects/app/src/a b.ts",
  ])
  assert.deepEqual(fileRefCandidates("/d/Projects/app/src/a.ts", roots, undefined), [
    "D:\\Projects\\app\\src\\a.ts",
  ])
  const withClaude = [
    ...roots,
    { id: "ag-claude", displayPath: "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid\\scratchpad", agentNative: true },
  ]
  assert.deepEqual(
    fileRefCandidates("/tmp/claude/h1/sid/scratchpad/note.md", withClaude, "C:\\Users\\me"),
    [
      "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid\\scratchpad\\note.md",
      "C:\\Users\\me\\.vantaloom\\scratch\\c1\\claude\\h1\\sid\\scratchpad\\note.md",
      "C:\\Users\\me\\AppData\\Local\\Temp\\claude\\h1\\sid\\scratchpad\\claude\\h1\\sid\\scratchpad\\note.md",
    ]
  )
  // POSIX 宿主上 /tmp/... 原样保留，不做 Windows 临时目录改写。
  const posixRoots = [{ id: "ws", displayPath: "/Users/me/proj" }]
  assert.deepEqual(fileRefCandidates("/tmp/claude/a.md", posixRoots, "/Users/me"), ["/tmp/claude/a.md"])
})

test("joinUnder：分隔符跟着工作文件夹；越过根给 undefined", () => {
  assert.equal(joinUnder("/srv/app", "x/../y.ts"), "/srv/app/y.ts")
  assert.equal(joinUnder("D:\\", "a\\b.txt"), "D:\\a\\b.txt")
  assert.equal(joinUnder("D:\\a", "..\\..\\x"), undefined)
  assert.equal(joinUnder("/", "etc/hosts"), "/etc/hosts")
})

test("定位：落在哪个工作文件夹里（最深的那个，不分大小写与分隔符，兼容 macOS /tmp ↔ /private/tmp）", () => {
  assert.equal(rootContaining("d:/projects/APP/src/a.ts", roots)?.id, "ws")
  assert.equal(rootContaining("D:\\Projects\\app", roots)?.id, "ws")
  assert.equal(rootContaining("D:\\Projects\\application\\a.ts", roots), undefined)
  assert.equal(rootContaining("E:\\other\\a.ts", roots), undefined)
  const nested = [...roots, { id: "deep", displayPath: "D:\\Projects\\app\\packages\\ui" }]
  assert.equal(rootContaining("D:\\Projects\\app\\packages\\ui\\x.ts", nested)?.id, "deep")

  const macRoots = [
    { id: "ws", displayPath: "/Users/me/proj" },
    { id: "ag-claude", displayPath: "/private/tmp/claude/h1/sid/scratchpad", agentNative: true },
  ]
  const matched = rootContaining("/tmp/claude/h1/sid/scratchpad/Sub/Report.md", macRoots)
  assert.equal(matched?.id, "ag-claude")
  assert.equal(
    canonicalPathInRoot("/tmp/claude/h1/sid/scratchpad/Sub/Report.md", matched!),
    "/private/tmp/claude/h1/sid/scratchpad/Sub/Report.md"
  )
  assert.equal(canonicalPathInRoot("d:/projects/app/src/Main.ts", roots[1]!), "D:\\Projects\\app\\src\\Main.ts")
})

test("splitParent", () => {
  assert.deepEqual(splitParent("D:\\a\\b.txt"), { dir: "D:\\a", name: "b.txt" })
  assert.deepEqual(splitParent("D:\\b.txt"), { dir: "D:\\", name: "b.txt" })
  assert.deepEqual(splitParent("/etc/hosts"), { dir: "/etc", name: "hosts" })
  assert.deepEqual(splitParent("/hosts"), { dir: "/", name: "hosts" })
  assert.deepEqual(splitParent("D:\\a\\dir\\"), { dir: "D:\\a", name: "dir" })
})
