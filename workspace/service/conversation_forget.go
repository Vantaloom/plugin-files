package service

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"vantaloom.dev/sdk/go/node"
)

func (h *Handler) requestOriginNode(ctx context.Context, hdr http.Header) string {
	var origin string
	if hdr != nil {
		origin = strings.TrimSpace(hdr.Get(node.HeaderOriginNode))
	}
	if origin == "" {
		origin = strings.TrimSpace(node.OriginNodeFrom(ctx))
	}
	return origin
}

func (h *Handler) isRemotePeerOrigin(ctx context.Context, hdr http.Header) bool {
	origin := h.requestOriginNode(ctx, hdr)
	if origin == "" {
		return false
	}
	h.mu.RLock()
	selfID := h.selfNodeID
	h.mu.RUnlock()
	return !node.IsLocal(origin, selfID)
}

func (h *Handler) markRemoteBoundConv(convID string, isRemoteOrigin bool) bool {
	trimmed := strings.TrimSpace(convID)
	if trimmed == "" || !isRemoteOrigin {
		return false
	}
	h.mu.Lock()
	was := h.remoteBoundConvs[trimmed]
	h.remoteBoundConvs[trimmed] = true
	h.mu.Unlock()
	if !was {
		h.saveRootsState()
		return true
	}
	return false
}

func (h *Handler) unmarkRemoteBoundConvIfEmptyLocked(convID string) {
	if len(h.convRoots[convID]) == 0 && len(h.agentSpecs[convID]) == 0 {
		delete(h.remoteBoundConvs, convID)
	}
}

// ForgetConversation drops one deleted conversation's folder bindings and scratchpad root.
func (h *Handler) ForgetConversation(_ context.Context, convID string) {
	if h.forget(strings.TrimSpace(convID)) {
		h.saveRootsState()
	}
}

// DropDeletedConversations forgets every conversation not in the whole list of existing local ones
// (preserving folder bindings registered on behalf of remote-hosted conversations).
func (h *Handler) DropDeletedConversations(_ context.Context, existing map[string]bool) {
	h.mu.RLock()
	var gone []string
	for id := range h.convRoots {
		if !existing[id] && !h.remoteBoundConvs[id] {
			gone = append(gone, id)
		}
	}
	for id := range h.scratchIDs {
		if !existing[id] && !slices.Contains(gone, id) {
			gone = append(gone, id)
		}
	}
	for id := range h.agentSpecs {
		if !existing[id] && !h.remoteBoundConvs[id] && !slices.Contains(gone, id) {
			gone = append(gone, id)
		}
	}
	for id := range h.agentRootIDs {
		if !existing[id] && !h.remoteBoundConvs[id] && !slices.Contains(gone, id) {
			gone = append(gone, id)
		}
	}
	h.mu.RUnlock()
	changed := false
	for _, id := range gone {
		changed = h.forget(id) || changed
	}
	if changed {
		h.saveRootsState()
	}
}

// forget reports whether anything was dropped.
func (h *Handler) forget(convID string) bool {
	if convID == "" {
		return false
	}
	abortedUploads := 0
	if h.uploads != nil {
		abortedUploads = h.uploads.abortConversation(convID)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	_, bound := h.convRoots[convID]
	delete(h.convRoots, convID)
	_, wasRemoteBound := h.remoteBoundConvs[convID]
	delete(h.remoteBoundConvs, convID)
	scratchID := h.scratchIDs[convID]
	delete(h.scratchIDs, convID)
	if scratchID != "" {
		if mr := h.rootsByID[scratchID]; mr != nil && mr.scratchpad {
			if mr.watchCancel != nil {
				mr.watchCancel()
			}
			delete(h.rootsByID, scratchID)
			h.rootOrder = slices.DeleteFunc(h.rootOrder, func(id string) bool { return id == scratchID })
		}
	}
	_, hadAgentSpecs := h.agentSpecs[convID]
	delete(h.agentSpecs, convID)
	agentIDs, hadAgentRoots := h.agentRootIDs[convID]
	delete(h.agentRootIDs, convID)
	for _, agID := range agentIDs {
		h.gcUnreferencedAgentRootLocked(agID)
	}
	return bound || wasRemoteBound || scratchID != "" || hadAgentSpecs || hadAgentRoots || abortedUploads > 0
}
