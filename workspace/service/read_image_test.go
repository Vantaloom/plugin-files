package service

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func TestReadImageResultCarriesImage(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 40, 24))
	img.Set(0, 0, color.RGBA{R: 200, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	mt, ok := sniffReadableImage(buf.Bytes())
	if !ok || mt != "image/png" {
		t.Fatalf("sniff = %q %v", mt, ok)
	}
	res, err := readImageResult("C:/x/red.png", mt, buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if len(res.GetImages()) != 1 || res.GetImages()[0].GetWidth() != 40 || res.GetImages()[0].GetHeight() != 24 {
		t.Fatalf("images = %+v", res.GetImages())
	}
	if !strings.Contains(res.GetContentText(), "40×24") {
		t.Fatalf("text = %q", res.GetContentText())
	}
}

func TestReadImageResultRefusesOversize(t *testing.T) {
	raw := make([]byte, maxReadImageBytes+1)
	if _, err := readImageResult("big.png", "image/png", raw); err == nil {
		t.Fatal("expected an error for an oversize image")
	}
}

func TestSniffIgnoresText(t *testing.T) {
	if _, ok := sniffReadableImage([]byte("hello world")); ok {
		t.Fatal("text sniffed as image")
	}
}
