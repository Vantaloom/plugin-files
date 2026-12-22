package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"

	"connectrpc.com/connect"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/node"
	"vantaloom.dev/sdk/go/transport"
)

const (
	maxBinaryUploadBytes   = uint64(2) << 30 // 2 GiB hard cap per binary upload session
	maxActiveBinaryUploads = 64              // max concurrent open upload sessions per node
)

// SetRequireTrustedRawCaller enables strict caller verification on raw WorkspaceFilesService transfer/upload RPCs.
// Enabled in production (`main.go`) when running behind the Kernel gateway so external HTTP callers and untrusted
// third-party plugins cannot invoke raw path/upload RPCs directly.
func (h *Handler) SetRequireTrustedRawCaller(enabled bool) {
	h.mu.Lock()
	h.requireTrustedRawCaller = enabled
	h.mu.Unlock()
}

func (h *Handler) isRequireTrustedRawCaller() bool {
	if h == nil {
		return false
	}
	h.mu.RLock()
	req := h.requireTrustedRawCaller
	h.mu.RUnlock()
	return req
}

func isTrustedRawCallerPlugin(pluginID string) bool {
	switch strings.TrimSpace(pluginID) {
	case "core.harness", "builtin.acp", "builtin.artifacts":
		return true
	default:
		return false
	}
}

// authorizeRawTransferCaller enforces zero-trust Stage-2 / trusted-plugin caller verification on raw stat, dir,
// binary read stream, and chunked binary upload RPCs, returning `(originNode, callerPlugin, nil)` on success.
func (h *Handler) authorizeRawTransferCaller(ctx context.Context, hdr http.Header) (string, string, error) {
	var originNode, originPlugin, localCaller string
	if hdr != nil {
		originNode = strings.TrimSpace(hdr.Get(node.HeaderOriginNode))
		originPlugin = strings.TrimSpace(hdr.Get(node.HeaderOriginPlugin))
		localCaller = strings.TrimSpace(hdr.Get(transport.CallerPluginHeader))
	}
	if originNode == "" {
		originNode = strings.TrimSpace(node.OriginNodeFrom(ctx))
	}
	if originPlugin == "" {
		originPlugin = strings.TrimSpace(node.OriginPluginFrom(ctx))
	}

	if originNode != "" {
		stage2 := hdr != nil && strings.TrimSpace(hdr.Get(node.HeaderHarnessStage2)) == "1"
		if !stage2 || !isTrustedRawCallerPlugin(originPlugin) {
			return "", "", connect.NewError(
				connect.CodePermissionDenied,
				errors.New("workspace-files: cross-machine raw workspace access requires Stage-2 harness authorization"),
			)
		}
		return originNode, originPlugin, nil
	}

	if h.isRequireTrustedRawCaller() && !isTrustedRawCallerPlugin(localCaller) {
		return "", "", connect.NewError(
			connect.CodePermissionDenied,
			errors.New("workspace-files: raw workspace RPCs are restricted to trusted internal harness callers"),
		)
	}
	return "", localCaller, nil
}

// allowLocalScratchpad prevents cross-machine or non-local conversation requests from leaking orphan local
// `session-files` scratchpad folders and `fsnotify` watchers on remote machines.
func (h *Handler) allowLocalScratchpad(ctx context.Context, originNode, convID string) bool {
	if h == nil || strings.TrimSpace(convID) == "" {
		return false
	}
	h.mu.RLock()
	selfID := h.selfNodeID
	checker := h.convExists
	h.mu.RUnlock()

	if trimmedOrigin := strings.TrimSpace(originNode); trimmedOrigin != "" && !node.IsLocal(trimmedOrigin, selfID) {
		return false
	}
	if ctxOrigin := strings.TrimSpace(node.OriginNodeFrom(ctx)); ctxOrigin != "" && !node.IsLocal(ctxOrigin, selfID) {
		return false
	}
	if checker != nil && !checker(ctx, convID) {
		return false
	}
	return true
}

func (m *uploadManager) abortConversation(convID string) int {
	trimmed := strings.TrimSpace(convID)
	if m == nil || trimmed == "" {
		return 0
	}
	m.mu.Lock()
	var matched []*uploadSession
	for id, s := range m.sessions {
		if s.conversationID == trimmed {
			matched = append(matched, s)
			delete(m.sessions, id)
		}
	}
	m.mu.Unlock()
	for _, s := range matched {
		s.mu.Lock()
		s.cleanupLocked()
		s.mu.Unlock()
	}
	return len(matched)
}

// atomicReplaceUploadedFile atomically renames `tmpPath` over `dstPath`, handling Windows read-only destination files
// (`FILE_ATTRIBUTE_READONLY` / `0444`) and retrying transient Windows sharing-violation rename races with backoff.
func atomicReplaceUploadedFile(tmpPath, dstPath string, perm os.FileMode) error {
	// Keep tmpPath owner-writable during MoveFileExW on Windows, then apply final perm (e.g. 0444) after rename.
	stagingPerm := perm
	if runtime.GOOS == "windows" && stagingPerm&0o200 == 0 {
		stagingPerm |= 0o200
	}
	if err := os.Chmod(tmpPath, stagingPerm); err != nil {
		return err
	}

	attempts := 1
	if runtime.GOOS == "windows" {
		attempts = 6
	}
	var renameErr error
	for i := range attempts {
		if dstSt, stErr := os.Lstat(dstPath); stErr == nil && !dstSt.IsDir() && dstSt.Mode().Perm()&0o200 == 0 {
			_ = os.Chmod(dstPath, dstSt.Mode().Perm()|0o200)
		}
		renameErr = os.Rename(tmpPath, dstPath)
		if renameErr == nil {
			break
		}
		if i+1 < attempts {
			time.Sleep(time.Duration(i+1) * 5 * time.Millisecond)
		}
	}
	if renameErr != nil {
		return renameErr
	}
	if stagingPerm != perm {
		_ = os.Chmod(dstPath, perm)
	}
	return nil
}

// createUploadedDirectory materializes a directory immediately when `BeginWorkspaceBinaryUpload` carries `os.ModeDir`,
// allowing recursive directory transfers (`vantaloom_transfer_file` / `vtl fs cp -r`) to preserve empty directories
// without opening a temporary upload file session.
func (h *Handler) createUploadedDirectory(abs string, rawMode uint32) (*connect.Response[wfv1.BeginWorkspaceBinaryUploadResponse], error) {
	if st, sErr := os.Lstat(abs); sErr == nil && !st.IsDir() {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace-files: cannot overwrite existing non-directory %s with a directory", abs))
	}
	perm := os.FileMode(rawMode & 0o777)
	if perm == 0 {
		perm = 0o755
	}
	if err := os.MkdirAll(abs, perm); err != nil {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	h.notifyPathDirty(abs)
	return connect.NewResponse(&wfv1.BeginWorkspaceBinaryUploadResponse{
		UploadId: "",
		AbsPath:  abs,
	}), nil
}
