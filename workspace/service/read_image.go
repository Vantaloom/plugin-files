package service

import (
	"bytes"
	"fmt"
	"image"
	_ "image/gif"  // image.DecodeConfig
	_ "image/jpeg" // image.DecodeConfig
	_ "image/png"  // image.DecodeConfig
	"net/http"
	"path/filepath"

	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
)

// maxReadImageBytes is the largest image vantaloom_read_file hands to the model (the strictest vendor limit is 5 MB
// per image). Bigger images are refused with an explicit error, never downscaled or dropped silently.
const maxReadImageBytes = 5 * 1024 * 1024

// readableImageTypes are the image formats every vision API accepts.
var readableImageTypes = map[string]bool{
	"image/png":  true,
	"image/jpeg": true,
	"image/gif":  true,
	"image/webp": true,
}

// sniffReadableImage reports the image MIME type when raw is a PNG / JPEG / GIF / WebP image.
func sniffReadableImage(raw []byte) (string, bool) {
	mt := http.DetectContentType(raw[:min(len(raw), 512)])
	return mt, readableImageTypes[mt]
}

// readImageResult turns an image file into a tool result the model can look at: a short text line plus the image.
func readImageResult(abs, mimeType string, raw []byte) (*harnessv1.InvokeCapabilityToolResponse, error) {
	if len(raw) > maxReadImageBytes {
		return nil, fmt.Errorf("%s is an image of %.1f MiB, larger than the %d MiB a model can take; it cannot be viewed",
			filepath.Base(abs), float64(len(raw))/(1024*1024), maxReadImageBytes/(1024*1024))
	}
	img := &harnessv1.CapabilityToolImage{MimeType: mimeType, Data: raw}
	dims := ""
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(raw)); err == nil {
		img.Width, img.Height = uint32(cfg.Width), uint32(cfg.Height)
		dims = fmt.Sprintf(", %d×%d", cfg.Width, cfg.Height)
	}
	return &harnessv1.InvokeCapabilityToolResponse{
		ContentText: fmt.Sprintf("Image %s (%s%s, %d bytes) is attached to this result.", filepath.Base(abs), mimeType, dims, len(raw)),
		Locations:   []*harnessv1.CapabilityToolLocation{{Path: abs, Line: 1}},
		Images:      []*harnessv1.CapabilityToolImage{img},
	}, nil
}
