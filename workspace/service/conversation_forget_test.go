package service

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// R15: a deleted conversation's folder binding is dropped (in memory and in roots.json); the folder itself stays
// registered, and so do the bindings of conversations that exist.
func TestDeletedConversationsLoseTheirFolderBindings(t *testing.T) {
	h := NewHandler(context.Background(), "")
	defer h.Close()
	if err := h.EnablePersistence(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	shared, own := t.TempDir(), t.TempDir()
	for _, b := range []struct{ path, conv string }{{shared, "c-gone"}, {shared, "c-keep"}, {own, "c-gone"}} {
		if _, err := h.ensureDiskRoot(b.path, b.conv); err != nil {
			t.Fatal(err)
		}
	}
	h.saveRootsState()

	h.DropDeletedConversations(context.Background(), map[string]bool{"c-keep": true})

	h.mu.RLock()
	_, goneBound := h.convRoots["c-gone"]
	keepBound := len(h.convRoots["c-keep"])
	roots := len(h.rootOrder)
	h.mu.RUnlock()
	if goneBound || keepBound != 1 {
		t.Fatalf("bindings after the drop: gone=%v keep=%d", goneBound, keepBound)
	}
	if roots != 2 {
		t.Fatalf("the user's folders stay registered, got %d roots", roots)
	}
	saved, _ := h.stateStore.Get()
	if _, ok := saved.ConvPaths["c-gone"]; ok || len(saved.ConvPaths["c-keep"]) != 1 {
		t.Fatalf("roots.json conv paths = %v", saved.ConvPaths)
	}
}

type fixedScratchpads map[string]string

func (f fixedScratchpads) ResolveScratchpad(_ context.Context, convID string) (string, error) {
	return f[convID], nil
}

// A conversation's scratchpad is never stored among the user's folders: a conversation created before a restart and
// deleted after it leaves nothing behind, and roots.json files that stored scratchpads (or folders since deleted)
// are cleaned when they are loaded.
func TestScratchpadsAreNotStoredAndLegacyOnesAreDropped(t *testing.T) {
	data := t.TempDir()
	sessions := filepath.Join(data, "session-files", "sessions", "ab")
	live := filepath.Join(sessions, "c-live", "scratchpad")
	if err := os.MkdirAll(live, 0o700); err != nil {
		t.Fatal(err)
	}
	userFolder := t.TempDir()

	h := NewHandler(context.Background(), "")
	if err := h.EnablePersistence(data); err != nil {
		t.Fatal(err)
	}
	h.SetScratchpadResolver(fixedScratchpads{"c-live": live})
	if _, err := h.ensureDiskRoot(userFolder, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := h.scratchpadRoot(context.Background(), "c-live"); err != nil {
		t.Fatal(err)
	}
	h.saveRootsState()
	saved, _ := h.stateStore.Get()
	h.Close()
	if !slices.Equal(saved.RootPaths, []string{userFolder}) {
		t.Fatalf("roots.json root paths = %v, want only the user's folder", saved.RootPaths)
	}

	// A roots.json from before: the live conversation's scratchpad, a deleted one's, and a folder since removed.
	gone := filepath.Join(sessions, "c-gone", "scratchpad")
	removed := filepath.Join(t.TempDir(), "removed")
	if _, _, err := h.stateStore.Update(0, func(st persistedRootsState) (persistedRootsState, error) {
		st.RootPaths = []string{userFolder, live, gone, removed}
		return st, nil
	}); err != nil {
		t.Fatal(err)
	}
	h2 := NewHandler(context.Background(), "")
	defer h2.Close()
	if err := h2.EnablePersistence(data); err != nil {
		t.Fatal(err)
	}
	h2.mu.RLock()
	var paths []string
	for _, id := range h2.rootOrder {
		paths = append(paths, h2.rootsByID[id].absPath)
	}
	h2.mu.RUnlock()
	if !slices.Equal(paths, []string{userFolder}) {
		t.Fatalf("restored roots = %v, want only the user's folder", paths)
	}
	again, _ := h2.stateStore.Get()
	if !slices.Equal(again.RootPaths, []string{userFolder}) {
		t.Fatalf("roots.json after loading = %v", again.RootPaths)
	}
}

func TestConversationScratchpadPathShape(t *testing.T) {
	for p, want := range map[string]bool{
		filepath.Join("C:", "data", "session-files", "sessions", "87", "c-1fddfc7c-4ad", "scratchpad"):        true,
		filepath.Join("C:", "data", "session-files", "sessions", "87", "conv-1a27d84fcd4-4077", "scratchpad"): true,
		filepath.Join("D:", "Projects", "app", "scratchpad"):                                                  false,
		filepath.Join("C:", "data", "session-files", "sessions", "87", "notes", "scratchpad"):                 false,
	} {
		if got := isConversationScratchpadPath(p); got != want {
			t.Errorf("%s: %v, want %v", p, got, want)
		}
	}
}
