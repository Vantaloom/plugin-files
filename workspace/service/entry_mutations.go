package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"connectrpc.com/connect"

	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/config"
	"vantaloom.dev/sdk/go/fsutil"
)

func (h *Handler) hasSeenCmd(meta *commonv1.CommandMeta) bool {
	if meta == nil || meta.CommandId == "" {
		return false
	}
	h.mu.RLock()
	_, seen := h.seenCmdIDs[meta.CommandId]
	h.mu.RUnlock()
	return seen
}

func (h *Handler) recordSeenCmd(meta *commonv1.CommandMeta) {
	if meta == nil || meta.CommandId == "" {
		return
	}
	cmdID := meta.CommandId
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, seen := h.seenCmdIDs[cmdID]; seen {
		return
	}
	if len(h.seenCmdRing) < MaxSeenCommandIDs {
		h.seenCmdRing = append(h.seenCmdRing, cmdID)
	} else {
		evict := h.seenCmdRing[h.seenCmdWrite]
		delete(h.seenCmdIDs, evict)
		h.seenCmdRing[h.seenCmdWrite] = cmdID
		h.seenCmdWrite = (h.seenCmdWrite + 1) % MaxSeenCommandIDs
	}
	h.seenCmdIDs[cmdID] = struct{}{}
}

// SeenCommandCount returns the current number of retained deduplication command IDs (bounded by MaxSeenCommandIDs).
func (h *Handler) SeenCommandCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.seenCmdIDs)
}

func relPathsOverlapOrEqual(targetDirRel, srcRel string) bool {
	tCmp, sCmp := targetDirRel, srcRel
	if runtime.GOOS == "windows" {
		tCmp = strings.ToLower(tCmp)
		sCmp = strings.ToLower(sCmp)
	}
	return tCmp == sCmp || strings.HasPrefix(tCmp, sCmp+"/")
}

func samePathOnPlatform(a, b string) bool {
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

func canonicalPathKey(abs string) string {
	clean := filepath.Clean(abs)
	if runtime.GOOS == "windows" {
		return strings.ToLower(clean)
	}
	return clean
}

func (h *Handler) CreateWorkspaceEntry(_ context.Context, req *connect.Request[wfv1.CreateWorkspaceEntryRequest]) (*connect.Response[wfv1.CreateWorkspaceEntryResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("synthetic workspace is read-only"))
	}
	if mr.readOnly {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace root is read-only"))
	}
	leaf, err := ValidateLeafName(req.Msg.Name)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	cleanDir, dirAbs, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.Dir)
	if err != nil {
		return nil, connect.NewError(connect.CodePermissionDenied, err)
	}
	relPath := leaf
	if cleanDir != "" {
		relPath = cleanDir + "/" + leaf
	}
	targetAbs := filepath.Join(dirAbs, leaf)

	if !h.hasSeenCmd(req.Msg.Meta) {
		if mkParentErr := os.MkdirAll(dirAbs, 0o755); mkParentErr != nil {
			return nil, connect.NewError(ioErrToConnectCode(mkParentErr), mkParentErr)
		}
		if req.Msg.Kind == wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER {
			if mkErr := os.Mkdir(targetAbs, 0o755); mkErr != nil {
				if errors.Is(mkErr, os.ErrExist) {
					return nil, connect.NewError(connect.CodeAlreadyExists, mkErr)
				}
				return nil, connect.NewError(ioErrToConnectCode(mkErr), mkErr)
			}
		} else {
			f, cErr := os.OpenFile(targetAbs, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
			if cErr != nil {
				if errors.Is(cErr, os.ErrExist) {
					return nil, connect.NewError(connect.CodeAlreadyExists, cErr)
				}
				return nil, connect.NewError(ioErrToConnectCode(cErr), cErr)
			}
			_ = f.Close()
		}
		h.recordSeenCmd(req.Msg.Meta)
	}

	rev := mr.rebuildFromDisk()
	mr.broadcast(&wfv1.WatchWorkspaceResponse{
		RootId:       mr.id,
		TreeRevision: rev,
		ChangedDirs:  []string{cleanDir},
		GitDirty:     true,
	})
	return connect.NewResponse(&wfv1.CreateWorkspaceEntryResponse{
		Entry: &wfv1.WorkspaceEntry{
			Name: leaf,
			Path: relPath,
			Kind: req.Msg.Kind,
		},
		TreeRevision: rev,
	}), nil
}

func (h *Handler) RenameWorkspaceEntry(_ context.Context, req *connect.Request[wfv1.RenameWorkspaceEntryRequest]) (*connect.Response[wfv1.RenameWorkspaceEntryResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("synthetic workspace is read-only"))
	}
	if mr.readOnly {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace root is read-only"))
	}
	leaf, err := ValidateLeafName(req.Msg.NewName)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	cleanOld, oldAbs, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.Path)
	if err != nil || cleanOld == "" {
		return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
	}
	parentRel := ""
	if slash := strings.LastIndexByte(cleanOld, '/'); slash >= 0 {
		parentRel = cleanOld[:slash]
	}
	nextRel := leaf
	if parentRel != "" {
		nextRel = parentRel + "/" + leaf
	}
	nextAbs := filepath.Join(filepath.Dir(oldAbs), leaf)

	if !h.hasSeenCmd(req.Msg.Meta) {
		if !samePathOnPlatform(oldAbs, nextAbs) {
			if _, exErr := os.Lstat(nextAbs); exErr == nil {
				return connect.NewResponse(&wfv1.RenameWorkspaceEntryResponse{
					Conflict:     true,
					TreeRevision: mr.revision.Load(),
				}), nil
			}
		}
		if rErr := os.Rename(oldAbs, nextAbs); rErr != nil {
			return nil, connect.NewError(connect.CodeFailedPrecondition, rErr)
		}
		h.recordSeenCmd(req.Msg.Meta)
	}

	kind := wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE
	if st, sErr := os.Lstat(nextAbs); sErr == nil && st.IsDir() {
		kind = wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER
	}
	rev := mr.rebuildFromDisk()
	mr.broadcast(&wfv1.WatchWorkspaceResponse{
		RootId:       mr.id,
		TreeRevision: rev,
		ChangedDirs:  []string{parentRel},
		GitDirty:     true,
	})
	return connect.NewResponse(&wfv1.RenameWorkspaceEntryResponse{
		Conflict: false,
		Entry: &wfv1.WorkspaceEntry{
			Name: leaf,
			Path: nextRel,
			Kind: kind,
		},
		TreeRevision: rev,
	}), nil
}

func (h *Handler) RemoveWorkspaceEntries(_ context.Context, req *connect.Request[wfv1.RemoveWorkspaceEntriesRequest]) (*connect.Response[wfv1.RemoveWorkspaceEntriesResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("synthetic workspace is read-only"))
	}
	if mr.readOnly {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace root is read-only"))
	}
	var removed uint32
	if !h.hasSeenCmd(req.Msg.Meta) {
		for _, rawP := range req.Msg.Paths {
			cleanRel, targetAbs, rErr := ResolveSafeWithinRoot(mr.absPath, rawP)
			if rErr != nil || cleanRel == "" {
				return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
			}
			if rmErr := os.RemoveAll(targetAbs); rmErr != nil {
				return nil, connect.NewError(connect.CodeFailedPrecondition, rmErr)
			}
			removed++
		}
		h.recordSeenCmd(req.Msg.Meta)
	}
	rev := mr.rebuildFromDisk()
	mr.broadcast(&wfv1.WatchWorkspaceResponse{
		RootId:       mr.id,
		TreeRevision: rev,
		FullRescan:   true,
		GitDirty:     true,
	})
	return connect.NewResponse(&wfv1.RemoveWorkspaceEntriesResponse{
		RemovedCount: removed,
		TreeRevision: rev,
	}), nil
}

func (h *Handler) MoveWorkspaceEntries(_ context.Context, req *connect.Request[wfv1.MoveWorkspaceEntriesRequest]) (*connect.Response[wfv1.MoveWorkspaceEntriesResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("synthetic workspace is read-only"))
	}
	if mr.readOnly {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace root is read-only"))
	}
	if len(req.Msg.Paths) == 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("workspace-files: at least one source path is required"))
	}
	cleanTargetDir, targetDirAbs, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.TargetDir)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	targetSt, tErr := os.Stat(targetDirAbs)
	if tErr != nil {
		if errors.Is(tErr, os.ErrNotExist) {
			return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("target directory does not exist: %s", cleanTargetDir))
		}
		return nil, connect.NewError(ioErrToConnectCode(tErr), tErr)
	}
	if !targetSt.IsDir() {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("target path is not a directory: %s", cleanTargetDir))
	}

	var moved uint32
	if !h.hasSeenCmd(req.Msg.Meta) {
		type plannedMove struct {
			srcAbs string
			dstAbs string
		}
		plans := make([]plannedMove, 0, len(req.Msg.Paths))
		seenDst := make(map[string]struct{}, len(req.Msg.Paths))

		for _, rawP := range req.Msg.Paths {
			if strings.TrimSpace(rawP) == "" {
				return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("workspace-files: empty move source path"))
			}
			cleanSrc, srcAbs, sErr := ResolveSafeWithinRoot(mr.absPath, rawP)
			if sErr != nil {
				return nil, connect.NewError(connect.CodeInvalidArgument, sErr)
			}
			if cleanSrc == "" {
				return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("workspace-files: cannot move workspace root"))
			}
			if relPathsOverlapOrEqual(cleanTargetDir, cleanSrc) {
				return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("workspace-files: cannot move %q into itself or its descendant %q", cleanSrc, cleanTargetDir))
			}

			leaf := filepath.Base(srcAbs)
			dstRel := leaf
			if cleanTargetDir != "" {
				dstRel = cleanTargetDir + "/" + leaf
			}
			_, dstAbs, dErr := ResolveSafeWithinRoot(mr.absPath, dstRel)
			if dErr != nil {
				return nil, connect.NewError(connect.CodeInvalidArgument, dErr)
			}
			if samePathOnPlatform(srcAbs, dstAbs) {
				return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("workspace-files: source and destination are identical: %s", cleanSrc))
			}
			if _, stErr := os.Lstat(srcAbs); stErr != nil {
				if errors.Is(stErr, os.ErrNotExist) {
					return nil, connect.NewError(connect.CodeNotFound, stErr)
				}
				return nil, connect.NewError(ioErrToConnectCode(stErr), stErr)
			}
			if _, exErr := os.Lstat(dstAbs); exErr == nil {
				return nil, connect.NewError(connect.CodeAlreadyExists, fmt.Errorf("workspace-files: destination already exists: %s", dstRel))
			} else if !errors.Is(exErr, os.ErrNotExist) {
				return nil, connect.NewError(ioErrToConnectCode(exErr), exErr)
			}

			dstKey := canonicalPathKey(dstAbs)
			if _, dup := seenDst[dstKey]; dup {
				return nil, connect.NewError(connect.CodeAlreadyExists, fmt.Errorf("workspace-files: colliding batch move destination: %s", dstRel))
			}
			seenDst[dstKey] = struct{}{}
			plans = append(plans, plannedMove{srcAbs: srcAbs, dstAbs: dstAbs})
		}

		for _, pm := range plans {
			if rErr := os.Rename(pm.srcAbs, pm.dstAbs); rErr != nil {
				return nil, connect.NewError(connect.CodeFailedPrecondition, rErr)
			}
			moved++
		}
		h.recordSeenCmd(req.Msg.Meta)
	}

	rev := mr.rebuildFromDisk()
	mr.broadcast(&wfv1.WatchWorkspaceResponse{
		RootId:       mr.id,
		TreeRevision: rev,
		FullRescan:   true,
		GitDirty:     true,
	})
	return connect.NewResponse(&wfv1.MoveWorkspaceEntriesResponse{
		MovedCount:   moved,
		TreeRevision: rev,
	}), nil
}

func (h *Handler) WriteWorkspaceFile(
	_ context.Context,
	req *connect.Request[wfv1.WriteWorkspaceFileRequest],
) (*connect.Response[wfv1.WriteWorkspaceFileResponse], error) {
	mr, err := h.getRoot(req.Msg.GetRootId())
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("synthetic workspace is read-only"))
	}
	if mr.readOnly {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace root is read-only"))
	}
	cleanRel, absPath, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.GetPath())
	if err != nil || cleanRel == "" {
		return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	usesCRLF := false
	perm := os.FileMode(0o644)
	if curRaw, rErr := os.ReadFile(absPath); rErr == nil {
		usesCRLF = bytes.Contains(curRaw, []byte("\r\n"))
		if st, sErr := os.Stat(absPath); sErr == nil && st.Mode().Perm() != 0 {
			perm = st.Mode().Perm()
		}
	} else {
		usesCRLF = strings.Contains(req.Msg.GetText(), "\r\n")
	}
	normalized := fsutil.NormalizeLF(req.Msg.GetText())
	if usesCRLF {
		normalized = strings.ReplaceAll(normalized, "\n", "\r\n")
	}
	data := []byte(normalized)
	if err := config.WriteFileAtomic(absPath, data, perm); err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	rev := mr.rebuildFromDisk()
	mr.broadcast(&wfv1.WatchWorkspaceResponse{
		RootId:       mr.id,
		TreeRevision: rev,
		ChangedDirs:  []string{filepath.ToSlash(filepath.Dir(cleanRel))},
		GitDirty:     true,
	})
	return connect.NewResponse(&wfv1.WriteWorkspaceFileResponse{
		ByteSize:     uint64(len(data)),
		TreeRevision: rev,
	}), nil
}
