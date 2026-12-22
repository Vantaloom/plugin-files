package service

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
)

// isConversationScratchpadPath recognizes the scratchpad folder builtin.session-files gives every conversation
// (".../session-files/sessions/<shard>/<conversation id>/scratchpad"), for cleaning roots.json files written before
// scratchpads were kept out of it.
func isConversationScratchpadPath(p string) bool {
	clean := filepath.Clean(strings.TrimSpace(p))
	if filepath.Base(clean) != "scratchpad" {
		return false
	}
	conv := filepath.Dir(clean)
	sessions := filepath.Dir(filepath.Dir(conv))
	id := filepath.Base(conv)
	return filepath.Base(sessions) == "sessions" && filepath.Base(filepath.Dir(sessions)) == "session-files" &&
		(strings.HasPrefix(id, "c-") || strings.HasPrefix(id, "conv-"))
}

func isExistingDir(p string) bool {
	st, err := os.Stat(strings.TrimSpace(p))
	return err == nil && st.IsDir()
}

// Every conversation has a scratchpad folder (builtin.session-files). It is listed as the conversation's last root
// (marked scratchpad, so the composer's folder chips leave it out) and is a fallback root for the file tools, but it
// is never stored among the user's chosen folders.

// ScratchpadResolver returns (creating if needed) a conversation's scratchpad folder.
type ScratchpadResolver interface {
	ResolveScratchpad(ctx context.Context, conversationID string) (string, error)
}

// SetScratchpadResolver wires the session-files client (main.go).
func (h *Handler) SetScratchpadResolver(r ScratchpadResolver) {
	h.mu.Lock()
	h.scratchpads = r
	h.mu.Unlock()
}

func (h *Handler) scratchpadRoot(ctx context.Context, convID string) (*managedRoot, error) {
	h.mu.RLock()
	resolver := h.scratchpads
	if id := h.scratchIDs[convID]; id != "" {
		if mr := h.rootsByID[id]; mr != nil {
			h.mu.RUnlock()
			return mr, nil
		}
	}
	h.mu.RUnlock()
	if resolver == nil {
		return nil, fmt.Errorf("workspace-files: no scratchpad for %s", convID)
	}
	path, err := resolver.ResolveScratchpad(ctx, convID)
	if err != nil {
		return nil, fmt.Errorf("workspace-files: resolve scratchpad of %s: %w", convID, err)
	}
	mr, err := h.ensureDiskRoot(path, "")
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	mr.scratchpad = true
	h.scratchIDs[strings.TrimSpace(convID)] = mr.id
	h.mu.Unlock()
	return mr, nil
}

// withScratchpad appends the conversation's scratchpad root to a root list answered to the workbench. Without a
// resolver (tests) or for non-local/cross-machine conversations, the list is returned as is.
func (h *Handler) withScratchpad(ctx context.Context, originNode, convID string, roots []*wfv1.WorkspaceRootItem) []*wfv1.WorkspaceRootItem {
	if strings.TrimSpace(convID) == "" || !h.allowLocalScratchpad(ctx, originNode, convID) {
		return roots
	}
	h.mu.RLock()
	hasResolver := h.scratchpads != nil
	h.mu.RUnlock()
	if !hasResolver {
		return roots
	}
	mr, err := h.scratchpadRoot(ctx, convID)
	if err != nil {
		log.Printf("[workspace-files] %v", err)
		return roots
	}
	return append(roots, mr.toProto())
}
