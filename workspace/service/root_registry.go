package service

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/tree"
	"vantaloom.dev/plugins/files/workspace/watcher"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1/workspace_filesv1connect"
	"vantaloom.dev/sdk/go/config"
	"vantaloom.dev/sdk/go/harness"
)

const MaxSeenCommandIDs = 4096

var (
	ErrRootNotFound   = errors.New("workspace-files: workspace root not found")
	ErrPathEscape     = errors.New("workspace-files: path escapes workspace root")
	ErrUnsafeLeafName = errors.New("workspace-files: unsafe leaf file/folder name")
)

type managedRoot struct {
	id          string
	name        string
	absPath     string
	synthetic   bool
	scratchpad  bool // a conversation's scratchpad (scratchpad_root.go)
	agentNative bool // an ACP agent's own per-session folder (agent_native_roots.go)
	readOnly    bool // forbids workspace-files mutations (official-track agent folders)
	ignorePtr   atomic.Pointer[tree.IgnoreMatcher]
	coalescer   *watcher.Coalescer
	watchCancel context.CancelFunc

	treePtr  atomic.Pointer[tree.ArenaTree]
	revision atomic.Uint64

	subMu sync.Mutex
	subs  map[chan *wfv1.WatchWorkspaceResponse]struct{}
}

func (mr *managedRoot) toProto() *wfv1.WorkspaceRootItem {
	var files, folders uint64
	if t := mr.treePtr.Load(); t != nil {
		files, folders = t.TotalFiles(), t.TotalFolders()
	}
	return &wfv1.WorkspaceRootItem{
		Id: mr.id, Name: mr.name, DisplayPath: mr.absPath, NodeId: "local",
		TreeRevision: mr.revision.Load(), TotalFiles: files, TotalFolders: folders,
		Scratchpad: mr.scratchpad, AgentNative: mr.agentNative, ReadOnly: mr.readOnly,
	}
}

func (mr *managedRoot) rebuildFromDisk() uint64 {
	if mr.synthetic {
		return mr.revision.Load()
	}
	ig := tree.NewDefaultIgnoreMatcher(mr.absPath)
	mr.ignorePtr.Store(ig)
	built := tree.BuildFromDisk(mr.absPath, ig)
	mr.treePtr.Store(built)
	return mr.revision.Add(1)
}

func (mr *managedRoot) broadcast(ev *wfv1.WatchWorkspaceResponse) {
	mr.subMu.Lock()
	for ch := range mr.subs {
		select {
		case ch <- ev:
		default:
			// Drop stale frame on slow consumer; next frame carries latest monotonic `tree_revision`
		}
	}
	mr.subMu.Unlock()
}

type persistedRootsState struct {
	RootPaths        []string                            `json:"rootPaths"`
	ConvPaths        map[string][]string                 `json:"convPaths"`
	AgentRoots       map[string][]persistedAgentRootSpec `json:"agentRoots,omitempty"`
	RemoteBoundConvs []string                            `json:"remoteBoundConvs,omitempty"`
}

// Handler serves `workspace_filesv1connect.WorkspaceFilesServiceHandler`.
type Handler struct {
	workspace_filesv1connect.UnimplementedWorkspaceFilesServiceHandler

	rootCtx    context.Context
	rootCancel context.CancelFunc

	mu               sync.RWMutex
	rootsByID        map[string]*managedRoot
	rootOrder        []string
	convRoots        map[string][]string
	remoteBoundConvs map[string]bool
	scratchpads      ScratchpadResolver // nil = conversations have no scratchpad (tests)
	scratchIDs       map[string]string  // conversationID -> scratchpad root id
	agentSpecs       map[string][]persistedAgentRootSpec
	agentRootIDs     map[string][]string
	topicPub         TopicPublisher
	seenCmdIDs       map[string]struct{}
	seenCmdRing      []string
	seenCmdWrite     int
	stateStore       *config.Store[persistedRootsState]

	editGuard               *harness.EditGuard
	uploads                 *uploadManager
	history                 FileHistoryRecorder
	selfNodeID              string
	convExists              func(ctx context.Context, convID string) bool
	requireTrustedRawCaller bool
}

func NewHandler(parentCtx context.Context, defaultDiskPath string) *Handler {
	ctx, cancel := context.WithCancel(parentCtx)
	h := &Handler{
		rootCtx:          ctx,
		rootCancel:       cancel,
		rootsByID:        make(map[string]*managedRoot),
		convRoots:        make(map[string][]string),
		remoteBoundConvs: make(map[string]bool),
		scratchIDs:       make(map[string]string),
		agentSpecs:       make(map[string][]persistedAgentRootSpec),
		agentRootIDs:     make(map[string][]string),
		seenCmdIDs:       make(map[string]struct{}),
		editGuard:        harness.NewEditGuard(),
		uploads:          newUploadManager(ctx),
	}
	if trimmed := strings.TrimSpace(defaultDiskPath); trimmed != "" {
		if st, err := os.Stat(trimmed); err == nil && st.IsDir() {
			_, _ = h.ensureDiskRoot(trimmed, "")
		}
	}
	return h
}

func (h *Handler) Close() {
	if h.uploads != nil {
		h.uploads.closeAll()
	}
	h.rootCancel()
}

// EnablePersistence restores and persists registered workspace roots & conversation bindings across idle sleep/restart.
func (h *Handler) EnablePersistence(dataDir string) error {
	stStore, err := config.OpenStore(filepath.Join(dataDir, "workspace-files", "roots.json"), persistedRootsState{
		ConvPaths: make(map[string][]string),
	})
	if err != nil {
		return err
	}
	h.mu.Lock()
	h.stateStore = stStore
	h.mu.Unlock()

	saved, _ := stStore.Get()
	dropped := false
	for _, p := range saved.RootPaths {
		// A conversation's scratchpad is re-registered when the conversation asks for its roots, never restored as one
		// of the user's folders; older roots.json files stored them (and kept deleted ones). A folder that is gone is
		// not restored either.
		if isConversationScratchpadPath(p) || !isExistingDir(p) {
			dropped = true
			continue
		}
		_, _ = h.ensureDiskRoot(p, "")
	}
	for convID, paths := range saved.ConvPaths {
		for _, p := range paths {
			_, _ = h.ensureDiskRoot(p, convID)
		}
	}
	if len(saved.AgentRoots) > 0 {
		h.mu.Lock()
		for convID, specs := range saved.AgentRoots {
			if trimmed := strings.TrimSpace(convID); trimmed != "" && len(specs) > 0 {
				h.agentSpecs[trimmed] = slices.Clone(specs)
			}
		}
		h.mu.Unlock()
	}
	if len(saved.RemoteBoundConvs) > 0 {
		h.mu.Lock()
		for _, convID := range saved.RemoteBoundConvs {
			if trimmed := strings.TrimSpace(convID); trimmed != "" {
				h.remoteBoundConvs[trimmed] = true
			}
		}
		h.mu.Unlock()
	}
	if dropped {
		h.saveRootsState()
	}
	return nil
}

func (h *Handler) saveRootsState() {
	h.mu.RLock()
	stStore := h.stateStore
	if stStore == nil {
		h.mu.RUnlock()
		return
	}
	var rootPaths []string
	for _, id := range h.rootOrder {
		// Scratchpads and agent native dirs belong to conversations, not the user's global workspace folders.
		if mr := h.rootsByID[id]; mr != nil && !mr.synthetic && !mr.scratchpad && !mr.agentNative && mr.absPath != "" {
			rootPaths = append(rootPaths, mr.absPath)
		}
	}
	convPaths := make(map[string][]string, len(h.convRoots))
	for convID, ids := range h.convRoots {
		for _, id := range ids {
			if mr := h.rootsByID[id]; mr != nil && !mr.synthetic && !mr.scratchpad && !mr.agentNative && mr.absPath != "" {
				convPaths[convID] = append(convPaths[convID], mr.absPath)
			}
		}
	}
	var agentRoots map[string][]persistedAgentRootSpec
	if len(h.agentSpecs) > 0 {
		agentRoots = make(map[string][]persistedAgentRootSpec, len(h.agentSpecs))
		for convID, specs := range h.agentSpecs {
			if len(specs) > 0 {
				agentRoots[convID] = slices.Clone(specs)
			}
		}
	}
	var remoteBoundConvs []string
	for convID, bound := range h.remoteBoundConvs {
		if bound && (len(convPaths[convID]) > 0 || len(agentRoots[convID]) > 0 || len(h.convRoots[convID]) > 0) {
			remoteBoundConvs = append(remoteBoundConvs, convID)
		}
	}
	slices.Sort(remoteBoundConvs)
	h.mu.RUnlock()

	_, _, _ = stStore.Update(0, func(_ persistedRootsState) (persistedRootsState, error) {
		return persistedRootsState{
			RootPaths:        rootPaths,
			ConvPaths:        convPaths,
			AgentRoots:       agentRoots,
			RemoteBoundConvs: remoteBoundConvs,
		}, nil
	})
}

// RegisterSyntheticRoot mounts an in-memory pointer-free `ArenaTree` (used for 300k-file `mulberry32` stress benchmarks).
func (h *Handler) RegisterSyntheticRoot(id string, name string, displayPath string, filePaths []string) (*wfv1.WorkspaceRootItem, *watcher.Coalescer) {
	wCtx, wCancel := context.WithCancel(h.rootCtx)
	built := tree.BuildFromRelativePaths(filePaths)
	mr := &managedRoot{
		id:          id,
		name:        name,
		absPath:     displayPath,
		synthetic:   true,
		watchCancel: wCancel,
		subs:        make(map[chan *wfv1.WatchWorkspaceResponse]struct{}),
	}
	mr.treePtr.Store(built)
	mr.revision.Store(1)
	mr.coalescer = watcher.NewCoalescer(wCtx, 50*time.Millisecond, 180*time.Millisecond, func(b watcher.Batch) {
		mr.broadcast(&wfv1.WatchWorkspaceResponse{
			RootId: mr.id, TreeRevision: mr.revision.Add(1),
			FullRescan: b.FullRescan, ChangedDirs: b.ChangedDirs, GitDirty: b.GitDirty,
		})
	})

	h.mu.Lock()
	if prev, exists := h.rootsByID[id]; exists && prev != nil && prev.watchCancel != nil {
		prev.watchCancel()
	} else if !exists {
		h.rootOrder = append(h.rootOrder, id)
	}
	h.rootsByID[id] = mr
	h.mu.Unlock()
	return mr.toProto(), mr.coalescer
}

func makeRootID(absPath string) string {
	sum := sha1.Sum([]byte(strings.ToLower(absPath)))
	base := filepath.Base(absPath)
	return "ws-" + strings.ToLower(base) + "-" + hex.EncodeToString(sum[:4])
}

func (h *Handler) ensureDiskRoot(diskPath string, conversationID string) (*managedRoot, error) {
	trimmedPath := strings.TrimSpace(diskPath)
	if trimmedPath == "" {
		return nil, errors.New("workspace path is required")
	}
	abs, err := filepath.Abs(trimmedPath)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("directory does not exist: %s: %w", abs, err)
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("path is not a directory: %s", abs)
	}
	convID := strings.TrimSpace(conversationID)
	id := makeRootID(abs)

	h.mu.Lock()
	existing, ok := h.rootsByID[id]
	if ok {
		if convID != "" && !slices.Contains(h.convRoots[convID], id) {
			h.convRoots[convID] = append(h.convRoots[convID], id)
		}
		h.mu.Unlock()
		h.saveRootsState()
		return existing, nil
	}
	h.mu.Unlock()

	wCtx, wCancel := context.WithCancel(h.rootCtx)
	initIgnore := tree.NewDefaultIgnoreMatcher(abs)
	mr := &managedRoot{
		id:          id,
		name:        filepath.Base(abs),
		absPath:     abs,
		watchCancel: wCancel,
		subs:        make(map[chan *wfv1.WatchWorkspaceResponse]struct{}),
	}
	mr.ignorePtr.Store(initIgnore)
	mr.treePtr.Store(tree.BuildFromDisk(abs, initIgnore))
	mr.revision.Store(1)

	mr.coalescer = watcher.NewCoalescer(wCtx, 65*time.Millisecond, 220*time.Millisecond, func(b watcher.Batch) {
		mr.broadcast(&wfv1.WatchWorkspaceResponse{
			RootId: mr.id, TreeRevision: mr.rebuildFromDisk(),
			FullRescan: b.FullRescan, ChangedDirs: b.ChangedDirs, GitDirty: b.GitDirty,
		})
	})
	if err := watcher.StartRecursiveWatch(wCtx, abs, initIgnore, mr.coalescer); err != nil {
		wCancel()
		return nil, fmt.Errorf("start recursive watcher for %s: %w", abs, err)
	}

	h.mu.Lock()
	if raced, exists := h.rootsByID[id]; exists {
		wCancel()
		addedConv := convID != "" && !slices.Contains(h.convRoots[convID], id)
		if addedConv {
			h.convRoots[convID] = append(h.convRoots[convID], id)
		}
		h.mu.Unlock()
		if addedConv {
			h.saveRootsState()
		}
		return raced, nil
	}
	h.rootsByID[id] = mr
	h.rootOrder = append(h.rootOrder, id)
	if convID != "" {
		h.convRoots[convID] = append(h.convRoots[convID], id)
	}
	h.mu.Unlock()
	h.saveRootsState()

	return mr, nil
}

func (h *Handler) getRoot(rootID string) (*managedRoot, error) {
	h.mu.RLock()
	mr, ok := h.rootsByID[rootID]
	h.mu.RUnlock()
	if !ok {
		return nil, ErrRootNotFound
	}
	return mr, nil
}

func (h *Handler) ListWorkspaceRoots(ctx context.Context, req *connect.Request[wfv1.ListWorkspaceRootsRequest]) (*connect.Response[wfv1.ListWorkspaceRootsResponse], error) {
	out := h.listRootsLocked(req.Msg.GetConversationId())
	conv := strings.TrimSpace(req.Msg.GetConversationId())
	origin := h.requestOriginNode(ctx, req.Header())
	// The conversation's scratchpad and agent-native directories follow the user's folders.
	if conv != "" && h.scratchpads != nil && h.allowScratchpad(ctx, origin, conv, false) {
		mr, err := h.scratchpadRoot(ctx, conv)
		if err != nil {
			return nil, connect.NewError(connect.CodeUnavailable, err)
		}
		out = append(out, mr.toProto())
	}
	if conv != "" {
		out = append(out, h.agentNativeRoots(conv)...)
	}
	return connect.NewResponse(&wfv1.ListWorkspaceRootsResponse{Roots: out}), nil
}

func (h *Handler) listRootsLocked(rawConv string) []*wfv1.WorkspaceRootItem {
	h.mu.RLock()
	defer h.mu.RUnlock()

	trimmedConv := strings.TrimSpace(rawConv)
	var ids []string
	if rawConv != "" {
		// Strict per-conversation isolation: NEVER fall back to global h.rootOrder when ConversationId is provided!
		if trimmedConv != "" {
			ids = h.convRoots[trimmedConv]
		}
	} else {
		ids = h.rootOrder
	}

	out := make([]*wfv1.WorkspaceRootItem, 0, len(ids)+1)
	for _, id := range ids {
		if mr, ok := h.rootsByID[id]; ok {
			out = append(out, mr.toProto())
		}
	}
	return out
}

func (h *Handler) RegisterWorkspaceRoot(ctx context.Context, req *connect.Request[wfv1.RegisterWorkspaceRootRequest]) (*connect.Response[wfv1.RegisterWorkspaceRootResponse], error) {
	mr, err := h.ensureDiskRoot(req.Msg.Path, req.Msg.ConversationId)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	h.markRemoteBoundConv(req.Msg.ConversationId, h.isRemotePeerOrigin(ctx, req.Header()))
	return connect.NewResponse(&wfv1.RegisterWorkspaceRootResponse{Root: mr.toProto()}), nil
}

func (h *Handler) SyncWorkspaceRoots(ctx context.Context, req *connect.Request[wfv1.SyncWorkspaceRootsRequest]) (*connect.Response[wfv1.SyncWorkspaceRootsResponse], error) {
	convID := strings.TrimSpace(req.Msg.ConversationId)
	origin := h.requestOriginNode(ctx, req.Header())
	isRemoteOrigin := h.isRemotePeerOrigin(ctx, req.Header())
	if len(req.Msg.Paths) == 0 {
		if req.Msg.ConversationId != "" {
			if convID != "" {
				h.mu.Lock()
				h.convRoots[convID] = []string{}
				h.unmarkRemoteBoundConvIfEmptyLocked(convID)
				h.mu.Unlock()
				h.saveRootsState()
			}
			return connect.NewResponse(&wfv1.SyncWorkspaceRootsResponse{
				Roots: append(h.withScratchpad(ctx, origin, convID, []*wfv1.WorkspaceRootItem{}), h.agentNativeRoots(convID)...),
			}), nil
		}
		h.mu.RLock()
		out := make([]*wfv1.WorkspaceRootItem, 0, len(h.rootOrder))
		for _, id := range h.rootOrder {
			if mr, ok := h.rootsByID[id]; ok {
				out = append(out, mr.toProto())
			}
		}
		h.mu.RUnlock()
		return connect.NewResponse(&wfv1.SyncWorkspaceRootsResponse{Roots: out}), nil
	}

	syncedIDs := make([]string, 0, len(req.Msg.Paths))
	out := make([]*wfv1.WorkspaceRootItem, 0, len(req.Msg.Paths))
	for _, p := range req.Msg.Paths {
		if strings.TrimSpace(p) == "" {
			continue
		}
		mr, err := h.ensureDiskRoot(p, "")
		if err != nil {
			return nil, connect.NewError(connect.CodeInvalidArgument, err)
		}
		if !slices.Contains(syncedIDs, mr.id) {
			syncedIDs = append(syncedIDs, mr.id)
			out = append(out, mr.toProto())
		}
	}
	if convID != "" {
		h.mu.Lock()
		h.convRoots[convID] = syncedIDs
		if len(syncedIDs) == 0 {
			h.unmarkRemoteBoundConvIfEmptyLocked(convID)
		} else if isRemoteOrigin {
			h.remoteBoundConvs[convID] = true
		}
		h.mu.Unlock()
		h.saveRootsState()
	}
	return connect.NewResponse(&wfv1.SyncWorkspaceRootsResponse{
		Roots: append(h.withScratchpad(ctx, origin, convID, out), h.agentNativeRoots(convID)...),
	}), nil
}
