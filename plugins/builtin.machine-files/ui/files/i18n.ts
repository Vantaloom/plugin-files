export const NS = "machine-files"

export const MESSAGES = {
  zh: {
    "plugin.name": "机器文件",
    "plugin.summary": "浏览各台机器上的文件，选文件和文件夹",
    "drive.local": "本地磁盘 ({drive})",
    "size.bytes": "{n} 字节",
    "place.thisPc": "此电脑",
    "kind.folder": "文件夹",
    "mkdir.defaultName": "新建文件夹",
    "error.disconnected": "后端未连接，无法访问机器文件系统",
    "error.listDir": "读取目录「{path}」失败：{message}",
    "error.mkdir": "新建文件夹失败：{message}",
    "error.rename": "重命名失败：{message}",
    "error.renameConflict": "目标名称「{name}」已存在",
  },
  en: {
    "plugin.name": "Machine files",
    "plugin.summary": "Browse files on any machine, pick files and folders",
    "drive.local": "Local Disk ({drive})",
    "size.bytes": "{n} bytes",
    "place.thisPc": "This PC",
    "kind.folder": "File folder",
    "mkdir.defaultName": "New folder",
    "error.disconnected": "Backend is disconnected; machine filesystem unavailable",
    "error.listDir": "Failed to read folder \"{path}\": {message}",
    "error.mkdir": "Failed to create folder: {message}",
    "error.rename": "Failed to rename entry: {message}",
    "error.renameConflict": "Target name \"{name}\" already exists",
  },
} as const
