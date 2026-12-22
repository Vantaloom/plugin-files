package service

import (
	"os"
	"path/filepath"
	"testing"
)

// H10: an absolute path inside a folder the turn context names (skills, memory) can be read; anything else outside
// the workspace still cannot; a relative path stays in the workspace.
func TestReadablePathCoversTheNamedFoldersOnly(t *testing.T) {
	rawWS, rawMemory, rawOther := t.TempDir(), t.TempDir(), t.TempDir()
	ws, err := filepath.EvalSymlinks(rawWS)
	if err != nil {
		ws = rawWS
	}
	memory, err := filepath.EvalSymlinks(rawMemory)
	if err != nil {
		memory = rawMemory
	}
	other, err := filepath.EvalSymlinks(rawOther)
	if err != nil {
		other = rawOther
	}
	for _, f := range []string{filepath.Join(rawMemory, "user_role.md"), filepath.Join(rawOther, "secret.txt")} {
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// Verify un-canonicalized inputs (e.g. macOS `/var/folders/...` -> `/private/var/folders/...`) resolve and match `IsPathWithinRoot`!
	if got, err := resolveReadablePath(filepath.Join(rawMemory, "user_role.md"), rawWS, []string{rawWS}, []string{rawMemory}); err != nil || got != filepath.Join(memory, "user_role.md") || !IsPathWithinRoot(got, rawMemory) {
		t.Fatalf("memory file: %q (want %q) err=%v", got, filepath.Join(memory, "user_role.md"), err)
	}
	if _, err := resolveReadablePath(filepath.Join(other, "secret.txt"), rawWS, []string{rawWS}, []string{rawMemory}); err == nil {
		t.Fatal("a folder nobody named must stay unreadable")
	}
	if _, err := resolveReadablePath(filepath.Join(rawMemory, "..", filepath.Base(rawOther), "secret.txt"), rawWS, []string{rawWS}, []string{rawMemory}); err == nil {
		t.Fatal("no climbing out of a named folder")
	}
	if got, err := resolveReadablePath("notes.md", rawWS, []string{rawWS}, []string{rawMemory}); err != nil || got != filepath.Join(ws, "notes.md") || !IsPathWithinRoot(got, rawWS) {
		t.Fatalf("relative: %q (want %q) err=%v", got, filepath.Join(ws, "notes.md"), err)
	}
}
