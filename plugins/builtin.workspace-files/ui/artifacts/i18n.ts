export const NS = "conversation-artifacts"

export const MESSAGES = {
  zh: {
    "kind.artifact": "产物",
    "artifact.missing": "这个产物不在了",
    "artifact.loading": "正在读取产物",
    "artifact.readError": "读不了这个产物：{reason}",
    "artifact.revealInFiles": "在文件浏览器中定位",
    "artifact.openWithSystem": "用系统程序打开",
    "artifact.openFailed": "打不开：{reason}",
  },
  en: {
    "kind.artifact": "Artifacts",
    "artifact.missing": "This artifact no longer exists",
    "artifact.loading": "Loading artifact",
    "artifact.readError": "Can't read this artifact: {reason}",
    "artifact.revealInFiles": "Reveal in file browser",
    "artifact.openWithSystem": "Open with system app",
    "artifact.openFailed": "Couldn't open it: {reason}",
  },
} as const
