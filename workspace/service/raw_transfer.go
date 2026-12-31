package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"connectrpc.com/connect"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/harness"
)

const (
	rawStreamChunkBytes   = 64 * 1024
	defaultRawDirMaxItems = 10_000
	hardCapRawDirMaxItems = 100_000
	uploadTempPrefix      = ".vtl-part-"
)

func resolveWorkspaceRoots(ctx context.Context, ws *Handler, originNode, convID, explicitRoot string, explicitRoots []string) (string, []string, error) {
	var roots []string
	for _, r := range explicitRoots {
		if trimmed := strings.TrimSpace(r); trimmed != "" {
			roots = append(roots, trimmed)
		}
	}
	trimmedConv := strings.TrimSpace(convID)
	if len(roots) == 0 && ws != nil && trimmedConv != "" {
		ws.mu.RLock()
		for _, id := range ws.convRoots[trimmedConv] {
			if mr := ws.rootsByID[id]; mr != nil && !mr.synthetic && mr.absPath != "" {
				roots = append(roots, mr.absPath)
			}
		}
		ws.mu.RUnlock()
	}
	if len(roots) == 0 && ws != nil && trimmedConv != "" && ws.allowScratchpad(ctx, originNode, trimmedConv, true) {
		if mr, err := ws.scratchpadRoot(ctx, trimmedConv); err == nil {
			roots = append(roots, mr.absPath)
		}
	}
	primary := strings.TrimSpace(explicitRoot)
	if primary == "" && len(roots) > 0 {
		primary = roots[0]
	}
	if primary != "" && !slices.Contains(roots, primary) {
		roots = append([]string{primary}, roots...)
	}
	if primary == "" && len(roots) == 0 {
		if trimmedConv != "" {
			return "", nil, fmt.Errorf("workspace-files: conversation %q has no bound workspace roots", trimmedConv)
		}
		return "", nil, errors.New("workspace-files: no workspace root bound")
	}
	return primary, roots, nil
}

func (h *Handler) notifyPathDirty(absPath string) {
	if h == nil {
		return
	}
	h.mu.RLock()
	var matched []*managedRoot
	for _, id := range h.rootOrder {
		if mr := h.rootsByID[id]; mr != nil && !mr.synthetic && IsPathWithinRoot(absPath, mr.absPath) {
			matched = append(matched, mr)
		}
	}
	h.mu.RUnlock()
	for _, mr := range matched {
		rev := mr.rebuildFromDisk()
		mr.broadcast(&wfv1.WatchWorkspaceResponse{
			RootId:       mr.id,
			TreeRevision: rev,
			ChangedDirs:  []string{""},
			GitDirty:     true,
		})
	}
}

func (h *Handler) isReadOnlyManagedPath(absPath string) bool {
	if h == nil {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, mr := range h.rootsByID {
		if mr != nil && mr.readOnly && IsPathWithinRoot(absPath, mr.absPath) {
			return true
		}
	}
	return false
}

func lexicalCandidatePath(rawPath, root string, roots []string) string {
	p := harness.SanitizeIncomingAgentPath(rawPath, root, roots)
	if p == "" {
		return ""
	}
	if !filepath.IsAbs(p) {
		if strings.TrimSpace(root) == "" {
			return ""
		}
		p = filepath.Join(root, p)
	}
	return filepath.Clean(p)
}

func relToBestRoot(absPath, primaryRoot string, roots []string) string {
	bestRoot := ""
	all := roots
	if primaryRoot != "" && !slices.Contains(all, primaryRoot) {
		all = append([]string{primaryRoot}, all...)
	}
	for _, r := range all {
		if IsPathWithinRoot(absPath, r) && len(r) > len(bestRoot) {
			bestRoot = r
		}
	}
	if bestRoot != "" {
		if rel, err := filepath.Rel(bestRoot, absPath); err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
			return filepath.ToSlash(rel)
		}
		if canonRoot, cErr := filepath.EvalSymlinks(filepath.Clean(bestRoot)); cErr == nil {
			canonTarget := evalExistingAncestorPath(absPath)
			if rel, err := filepath.Rel(canonRoot, canonTarget); err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
				return filepath.ToSlash(rel)
			}
		}
		return ""
	}
	return filepath.Base(absPath)
}

func buildRawEntry(entryAbs, relSlash string, linfo, targetInfo os.FileInfo, symlinkTarget string) *wfv1.WorkspaceRawEntry {
	isSymlink := linfo.Mode()&os.ModeSymlink != 0
	effInfo := linfo
	if targetInfo != nil {
		effInfo = targetInfo
	}
	kind := wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE
	size := uint64(0)
	if isSymlink && targetInfo == nil {
		// Broken symlink: mark kind unspecified so recursive transfers skip it cleanly instead of failing with ENOENT.
		kind = wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_UNSPECIFIED
	} else if effInfo.IsDir() {
		kind = wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER
	} else if effInfo.Size() > 0 {
		size = uint64(effInfo.Size())
	}
	return &wfv1.WorkspaceRawEntry{
		Name:          filepath.Base(entryAbs),
		RelPath:       relSlash,
		AbsPath:       entryAbs,
		Kind:          kind,
		SizeBytes:     size,
		Mode:          uint32(effInfo.Mode().Perm()),
		MtimeUnixMs:   effInfo.ModTime().UnixMilli(),
		IsSymlink:     isSymlink,
		SymlinkTarget: symlinkTarget,
	}
}

func computeFileSHA256Streaming(absPath string) (string, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	hasher := sha256.New()
	buf := make([]byte, rawStreamChunkBytes)
	if _, err := io.CopyBuffer(hasher, f, buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

func (h *Handler) StatWorkspacePath(
	ctx context.Context,
	req *connect.Request[wfv1.StatWorkspacePathRequest],
) (*connect.Response[wfv1.StatWorkspacePathResponse], error) {
	originNode, _, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	msg := req.Msg
	root, roots, rErr := resolveWorkspaceRoots(ctx, h, originNode, msg.GetConversationId(), msg.GetWorkspaceRoot(), msg.GetWorkspaceRoots())
	if rErr != nil && len(msg.GetReadableDirs()) == 0 {
		return nil, connect.NewError(connect.CodeFailedPrecondition, rErr)
	}
	resolvedAbs, err := resolveReadablePath(msg.GetPath(), root, roots, msg.GetReadableDirs())
	if err != nil {
		return nil, connect.NewError(connect.CodePermissionDenied, err)
	}

	lexAbs := lexicalCandidatePath(msg.GetPath(), root, roots)
	if lexAbs != "" {
		if linfo, lErr := os.Lstat(lexAbs); lErr == nil && linfo.Mode()&os.ModeSymlink != 0 {
			// Verify the symlink entry's own parent folder is also inside an authorized root/readable dir.
			if _, pErr := resolveReadablePath(filepath.Dir(lexAbs), root, roots, msg.GetReadableDirs()); pErr == nil {
				linkTarget, _ := os.Readlink(lexAbs)
				tinfo, _ := os.Stat(resolvedAbs)
				entry := buildRawEntry(lexAbs, relToBestRoot(lexAbs, root, roots), linfo, tinfo, linkTarget)
				var shaHex string
				if msg.GetComputeSha256() && entry.Kind == wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE {
					shaHex, err = computeFileSHA256Streaming(resolvedAbs)
					if err != nil {
						return nil, connect.NewError(ioErrToConnectCode(err), err)
					}
				}
				return connect.NewResponse(&wfv1.StatWorkspacePathResponse{
					Exists:    true,
					Entry:     entry,
					Sha256Hex: shaHex,
				}), nil
			}
		}
	}

	info, sErr := os.Lstat(resolvedAbs)
	if sErr != nil {
		if errors.Is(sErr, os.ErrNotExist) {
			return connect.NewResponse(&wfv1.StatWorkspacePathResponse{Exists: false}), nil
		}
		return nil, connect.NewError(ioErrToConnectCode(sErr), sErr)
	}
	entry := buildRawEntry(resolvedAbs, relToBestRoot(resolvedAbs, root, roots), info, info, "")
	var shaHex string
	if msg.GetComputeSha256() && !info.IsDir() {
		shaHex, err = computeFileSHA256Streaming(resolvedAbs)
		if err != nil {
			return nil, connect.NewError(ioErrToConnectCode(err), err)
		}
	}
	return connect.NewResponse(&wfv1.StatWorkspacePathResponse{
		Exists:    true,
		Entry:     entry,
		Sha256Hex: shaHex,
	}), nil
}

func (h *Handler) ListWorkspaceRawDir(
	ctx context.Context,
	req *connect.Request[wfv1.ListWorkspaceRawDirRequest],
) (*connect.Response[wfv1.ListWorkspaceRawDirResponse], error) {
	originNode, _, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	msg := req.Msg
	root, roots, rErr := resolveWorkspaceRoots(ctx, h, originNode, msg.GetConversationId(), msg.GetWorkspaceRoot(), msg.GetWorkspaceRoots())
	if rErr != nil && len(msg.GetReadableDirs()) == 0 {
		return nil, connect.NewError(connect.CodeFailedPrecondition, rErr)
	}
	rawPath := strings.TrimSpace(msg.GetPath())
	if rawPath == "" {
		rawPath = root
	}
	baseAbs, err := resolveReadablePath(rawPath, root, roots, msg.GetReadableDirs())
	if err != nil {
		return nil, connect.NewError(connect.CodePermissionDenied, err)
	}
	st, sErr := os.Stat(baseAbs)
	if sErr != nil {
		return nil, connect.NewError(ioErrToConnectCode(sErr), sErr)
	}
	if !st.IsDir() {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace-files: %s is not a directory", baseAbs))
	}

	limit := int(msg.GetMaxEntries())
	if limit <= 0 {
		limit = defaultRawDirMaxItems
	} else if limit > hardCapRawDirMaxItems {
		limit = hardCapRawDirMaxItems
	}

	var entries []*wfv1.WorkspaceRawEntry
	truncated := false

	var walkDir func(curAbs, relPrefix string) error
	walkDir = func(curAbs, relPrefix string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		dirEntries, dErr := os.ReadDir(curAbs)
		if dErr != nil {
			if relPrefix == "" {
				return dErr
			}
			return nil
		}
		for _, de := range dirEntries {
			name := de.Name()
			if strings.HasPrefix(name, uploadTempPrefix) {
				continue
			}
			childAbs := filepath.Join(curAbs, name)
			linfo, lErr := os.Lstat(childAbs)
			if lErr != nil {
				continue
			}
			var tinfo os.FileInfo
			var linkTarget string
			if linfo.Mode()&os.ModeSymlink != 0 {
				resolvedChild, cErr := resolveReadablePath(childAbs, root, roots, msg.GetReadableDirs())
				if cErr != nil {
					continue
				}
				linkTarget, _ = os.Readlink(childAbs)
				tinfo, _ = os.Stat(resolvedChild)
			}
			if len(entries) >= limit {
				truncated = true
				return nil
			}
			relSlash := name
			if relPrefix != "" {
				relSlash = relPrefix + "/" + name
			}
			entry := buildRawEntry(childAbs, relSlash, linfo, tinfo, linkTarget)
			entries = append(entries, entry)

			// Recurse only into real directories (never follow directory symlinks into cycles).
			if msg.GetRecursive() && linfo.IsDir() && linfo.Mode()&os.ModeSymlink == 0 {
				if err := walkDir(childAbs, relSlash); err != nil {
					return err
				}
				if truncated {
					return nil
				}
			}
		}
		return nil
	}

	if err := walkDir(baseAbs, ""); err != nil {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	return connect.NewResponse(&wfv1.ListWorkspaceRawDirResponse{
		AbsPath:   baseAbs,
		Truncated: truncated,
		Entries:   entries,
	}), nil
}

func (h *Handler) ReadWorkspaceBinaryStream(
	ctx context.Context,
	req *connect.Request[wfv1.ReadWorkspaceBinaryStreamRequest],
	stream *connect.ServerStream[wfv1.ReadWorkspaceBinaryStreamResponse],
) error {
	originNode, _, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return authErr
	}
	msg := req.Msg
	root, roots, rErr := resolveWorkspaceRoots(ctx, h, originNode, msg.GetConversationId(), msg.GetWorkspaceRoot(), msg.GetWorkspaceRoots())
	if rErr != nil && len(msg.GetReadableDirs()) == 0 {
		return connect.NewError(connect.CodeFailedPrecondition, rErr)
	}
	abs, err := resolveReadablePath(msg.GetPath(), root, roots, msg.GetReadableDirs())
	if err != nil {
		return connect.NewError(connect.CodePermissionDenied, err)
	}
	f, err := os.Open(abs)
	if err != nil {
		return connect.NewError(ioErrToConnectCode(err), err)
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return connect.NewError(ioErrToConnectCode(err), err)
	}
	if st.IsDir() {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace-files: %s is a directory", abs))
	}

	totalBytes := uint64(max(0, st.Size()))
	mode := uint32(st.Mode().Perm())
	mtimeMs := st.ModTime().UnixMilli()
	offset := min(msg.GetOffset(), totalBytes)
	rem := totalBytes - offset

	if maxB := msg.GetMaxBytes(); maxB > 0 && rem > maxB {
		if msg.GetFailIfLarger() {
			return connect.NewError(connect.CodeResourceExhausted, fmt.Errorf("file %s is %d bytes (exceeds limit of %d bytes)", filepath.Base(abs), rem, maxB))
		}
		rem = maxB
	}
	if offset > 0 {
		if _, err := f.Seek(int64(offset), io.SeekStart); err != nil {
			return connect.NewError(ioErrToConnectCode(err), err)
		}
	}

	hasher := sha256.New()
	if rem == 0 {
		return stream.Send(&wfv1.ReadWorkspaceBinaryStreamResponse{
			AbsPath:     abs,
			TotalBytes:  totalBytes,
			Mode:        mode,
			MtimeUnixMs: mtimeMs,
			Offset:      offset,
			Eof:         true,
			Sha256Hex:   hex.EncodeToString(hasher.Sum(nil)),
		})
	}

	buf := make([]byte, rawStreamChunkBytes)
	curOffset := offset
	for rem > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		want := int(min(uint64(len(buf)), rem))
		n, readErr := f.Read(buf[:want])
		if n > 0 {
			chunk := append([]byte(nil), buf[:n]...)
			hasher.Write(chunk)
			chunkOffset := curOffset
			curOffset += uint64(n)
			rem -= uint64(n)
			isEOF := rem == 0 || errors.Is(readErr, io.EOF)
			shaHex := ""
			if isEOF {
				shaHex = hex.EncodeToString(hasher.Sum(nil))
			}
			if sErr := stream.Send(&wfv1.ReadWorkspaceBinaryStreamResponse{
				AbsPath:     abs,
				TotalBytes:  totalBytes,
				Mode:        mode,
				MtimeUnixMs: mtimeMs,
				Offset:      chunkOffset,
				Data:        chunk,
				Eof:         isEOF,
				Sha256Hex:   shaHex,
			}); sErr != nil {
				return sErr
			}
			if isEOF {
				return nil
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return stream.Send(&wfv1.ReadWorkspaceBinaryStreamResponse{
					AbsPath:     abs,
					TotalBytes:  totalBytes,
					Mode:        mode,
					MtimeUnixMs: mtimeMs,
					Offset:      curOffset,
					Eof:         true,
					Sha256Hex:   hex.EncodeToString(hasher.Sum(nil)),
				})
			}
			return connect.NewError(ioErrToConnectCode(readErr), readErr)
		}
	}
	return nil
}
