// Package filemedia classifies video previews consistently inside and outside workspaces.
package filemedia

import (
	"path/filepath"
	"strings"
)

// Keep the same containers as deliver_artifact. The player reports unsupported codecs.
var videoTypes = map[string]string{
	".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/x-m4v",
	".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
	".flv": "video/x-flv", ".ogv": "video/ogg", ".3gp": "video/3gpp", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
}

func VideoMIME(path string) string {
	return videoTypes[strings.ToLower(filepath.Ext(path))]
}
