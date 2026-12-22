package service

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/tree"
	"vantaloom.dev/plugins/files/workspace/watcher"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
)

// TopicWorkspaceRootsChanged notifies the workbench when a conversation's visible roots change asynchronously
// (e.g. an ACP agent creates or reports its native scratchpad / brain / generated_images directory mid-session).
const TopicWorkspaceRootsChanged = "workspace-files.roots"

type persistedAgentRootSpec struct {
	Path     string `json:"path"`
	Label    string `json:"label"`
	ReadOnly bool   `json:"readOnly,omitempty"`
}

// TopicPublisher broadcasts a topic payload through the kernel event bus.
type TopicPublisher func(ctx context.Context, topic string, payload any) error

// SetTopicPublisher wires the kernel topic publisher (`main.go`).
func (h *Handler) SetTopicPublisher(pub TopicPublisher) {
	h.mu.Lock()
	h.topicPub = pub
	h.mu.Unlock()
}

func makeAgentRootID(absPath, label string, readOnly bool) string {
	key := strings.ToLower(filepath.Clean(absPath)) + "|" + label + "|" + strconv.FormatBool(readOnly)
	sum := sha1.Sum([]byte(key))
	base := sanitizeRootSlug(filepath.Base(absPath))
	return "ag-" + base + "-" + hex.EncodeToString(sum[:5])
}

func sanitizeRootSlug(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "native"
	}
	out := b.String()
	if len(out) > 20 {
		return out[:20]
	}
	return out
}

func normalizeAgentSpecs(in []*wfv1.AgentNativeRootSpec) []persistedAgentRootSpec {
	if len(in) == 0 {
		return nil
	}
	out := make([]persistedAgentRootSpec, 0, len(in))
	seen := make(map[string]int, len(in))
	for _, item := range in {
		if item == nil {
			continue
		}
		rawPath := strings.TrimSpace(item.GetPath())
		if rawPath == "" {
			continue
		}
		abs, err := filepath.Abs(rawPath)
		if err != nil {
			continue
		}
		abs = filepath.Clean(abs)
		label := strings.TrimSpace(item.GetLabel())
		if label == "" {
			label = filepath.Base(abs)
		}
		key := canonicalPathKey(abs)
		spec := persistedAgentRootSpec{
			Path:     abs,
			Label:    label,
			ReadOnly: item.GetReadOnly(),
		}
		if idx, exists := seen[key]; exists {
			out[idx] = spec
			continue
		}
		seen[key] = len(out)
		out = append(out, spec)
	}
	return out
}

func (h *Handler) ensureAgentDiskRoot(spec persistedAgentRootSpec) (*managedRoot, error) {
	st, err := os.Stat(spec.Path)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("agent native root is not a directory: %s", spec.Path)
	}
	id := makeAgentRootID(spec.Path, spec.Label, spec.ReadOnly)

	h.mu.RLock()
	if existing, ok := h.rootsByID[id]; ok && existing != nil {
		h.mu.RUnlock()
		return existing, nil
	}
	h.mu.RUnlock()

	wCtx, wCancel := context.WithCancel(h.rootCtx)
	initIgnore := tree.NewDefaultIgnoreMatcher(spec.Path)
	mr := &managedRoot{
		id:          id,
		name:        spec.Label,
		absPath:     spec.Path,
		agentNative: true,
		readOnly:    spec.ReadOnly,
		watchCancel: wCancel,
		subs:        make(map[chan *wfv1.WatchWorkspaceResponse]struct{}),
	}
	mr.ignorePtr.Store(initIgnore)
	mr.treePtr.Store(tree.BuildFromDisk(spec.Path, initIgnore))
	mr.revision.Store(1)
	mr.coalescer = watcher.NewCoalescer(wCtx, 65*time.Millisecond, 220*time.Millisecond, func(b watcher.Batch) {
		mr.broadcast(&wfv1.WatchWorkspaceResponse{
			RootId: mr.id, TreeRevision: mr.rebuildFromDisk(),
			FullRescan: b.FullRescan, ChangedDirs: b.ChangedDirs, GitDirty: b.GitDirty,
		})
	})
	if err := watcher.StartRecursiveWatch(wCtx, spec.Path, initIgnore, mr.coalescer); err != nil {
		wCancel()
		return nil, fmt.Errorf("start recursive watcher for agent root %s: %w", spec.Path, err)
	}

	h.mu.Lock()
	if raced, exists := h.rootsByID[id]; exists && raced != nil {
		wCancel()
		h.mu.Unlock()
		return raced, nil
	}
	h.rootsByID[id] = mr
	h.mu.Unlock()
	return mr, nil
}

// agentNativeRoots materializes any declared agent native folders for `convID` that currently exist on disk.
func (h *Handler) agentNativeRoots(convID string) []*wfv1.WorkspaceRootItem {
	conv := strings.TrimSpace(convID)
	if conv == "" {
		return nil
	}
	h.mu.RLock()
	specs := slices.Clone(h.agentSpecs[conv])
	h.mu.RUnlock()
	if len(specs) == 0 {
		return nil
	}

	out := make([]*wfv1.WorkspaceRootItem, 0, len(specs))
	activeIDs := make([]string, 0, len(specs))
	for _, spec := range specs {
		mr, err := h.ensureAgentDiskRoot(spec)
		if err != nil {
			// Lazy directory not yet created by the agent (or already cleaned up): skip without failing the conversation.
			continue
		}
		if !slices.Contains(activeIDs, mr.id) {
			activeIDs = append(activeIDs, mr.id)
			out = append(out, mr.toProto())
		}
	}

	h.mu.Lock()
	prev := h.agentRootIDs[conv]
	h.agentRootIDs[conv] = activeIDs
	for _, oldID := range prev {
		if !slices.Contains(activeIDs, oldID) {
			h.gcUnreferencedAgentRootLocked(oldID)
		}
	}
	h.mu.Unlock()
	return out
}

func (h *Handler) gcUnreferencedAgentRootLocked(rootID string) {
	mr := h.rootsByID[rootID]
	if mr == nil || !mr.agentNative {
		return
	}
	for _, ids := range h.agentRootIDs {
		if slices.Contains(ids, rootID) {
			return
		}
	}
	if mr.watchCancel != nil {
		mr.watchCancel()
	}
	delete(h.rootsByID, rootID)
	h.rootOrder = slices.DeleteFunc(h.rootOrder, func(id string) bool { return id == rootID })
}

// SetConversationAgentRoots records the conversation's own ACP agent native directories, mounts any that exist on
// disk, persists the declaration across restarts, and notifies the workbench when visible roots change.
func (h *Handler) SetConversationAgentRoots(
	ctx context.Context,
	req *connect.Request[wfv1.SetConversationAgentRootsRequest],
) (*connect.Response[wfv1.SetConversationAgentRootsResponse], error) {
	convID := strings.TrimSpace(req.Msg.GetConversationId())
	if convID == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("conversation_id is required"))
	}
	specs := normalizeAgentSpecs(req.Msg.GetRoots())

	isRemoteOrigin := h.isRemotePeerOrigin(ctx, req.Header())
	remoteBoundChanged := false
	h.mu.Lock()
	prevSpecs := slices.Clone(h.agentSpecs[convID])
	prevActive := slices.Clone(h.agentRootIDs[convID])
	if len(specs) == 0 {
		delete(h.agentSpecs, convID)
		if len(h.convRoots[convID]) == 0 && h.remoteBoundConvs[convID] {
			delete(h.remoteBoundConvs, convID)
			remoteBoundChanged = true
		}
	} else {
		h.agentSpecs[convID] = specs
		if isRemoteOrigin && !h.remoteBoundConvs[convID] {
			h.remoteBoundConvs[convID] = true
			remoteBoundChanged = true
		}
	}
	pub := h.topicPub
	h.mu.Unlock()

	if !slices.Equal(prevSpecs, specs) || remoteBoundChanged {
		h.saveRootsState()
	}

	origin := h.requestOriginNode(ctx, req.Header())
	out := h.listRootsLocked(convID)
	out = h.withScratchpad(ctx, origin, convID, out)
	agentItems := h.agentNativeRoots(convID)
	out = append(out, agentItems...)

	h.mu.RLock()
	nowActive := slices.Clone(h.agentRootIDs[convID])
	h.mu.RUnlock()

	if pub != nil && (!slices.Equal(prevActive, nowActive) || !slices.Equal(prevSpecs, specs)) {
		_ = pub(ctx, TopicWorkspaceRootsChanged, map[string]any{
			"conversationId": convID,
		})
	}
	return connect.NewResponse(&wfv1.SetConversationAgentRootsResponse{Roots: out}), nil
}
