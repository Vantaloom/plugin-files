package service

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/internal/filemedia"
	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/arena"
	"vantaloom.dev/sdk/go/fsutil"
)

const maxInlineFileBytes = fsutil.MaxInlineFileBytes

func ValidateLeafName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if err := fsutil.ValidateLeafName(trimmed); err != nil {
		return "", ErrUnsafeLeafName
	}
	return trimmed, nil
}

// ResolveSafeWithinRoot strictly confines `relPath` inside `rootAbs`, rejecting NUL bytes,
// `..` traversal, volume switches, and symlinks pointing outside `rootAbs`.
func ResolveSafeWithinRoot(rootAbs string, relPath string) (cleanRel string, fullAbs string, err error) {
	if strings.IndexByte(relPath, 0) >= 0 {
		return "", "", ErrPathEscape
	}
	slash := strings.Trim(strings.ReplaceAll(relPath, `\`, "/"), "/")
	if slash == "" {
		return "", rootAbs, nil
	}
	for _, seg := range strings.Split(slash, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", "", ErrPathEscape
		}
	}
	candAbs := filepath.Clean(filepath.Join(rootAbs, filepath.FromSlash(slash)))
	relCheck, rErr := filepath.Rel(rootAbs, candAbs)
	if rErr != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) || filepath.IsAbs(relCheck) {
		return "", "", ErrPathEscape
	}

	// Walk up to the deepest existing ancestor on disk so multi-segment paths beneath a symlink
	// (`<root>/symlink_outside/new1/new2/file.txt`) cannot bypass symlink confinement!
	if realRoot, e1 := filepath.EvalSymlinks(rootAbs); e1 == nil {
		realTarget, ok := evalDeepestExistingAncestor(candAbs)
		if !ok {
			return "", "", ErrPathEscape
		}
		relReal, e3 := filepath.Rel(realRoot, realTarget)
		if e3 != nil || relReal == ".." || strings.HasPrefix(relReal, ".."+string(filepath.Separator)) || filepath.IsAbs(relReal) {
			return "", "", ErrPathEscape
		}
	}
	return slash, candAbs, nil
}

func evalDeepestExistingAncestor(cleanTarget string) (string, bool) {
	cur := cleanTarget
	var tail []string
	for {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			out := resolved
			for i := len(tail) - 1; i >= 0; i-- {
				out = filepath.Join(out, tail[i])
			}
			return filepath.Clean(out), true
		}
		if info, lErr := os.Lstat(cur); lErr == nil && info.Mode()&os.ModeSymlink != 0 {
			// Broken/dangling symlink encountered along path — reject rather than trusting lexical path!
			return "", false
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return cleanTarget, true
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

func paginateSlice[T any](items []T, page *commonv1.PageRequest) ([]T, *commonv1.PageMeta) {
	total := uint64(len(items))
	start := 0
	limit := len(items)
	if page != nil && page.Limit > 0 {
		limit = int(page.Limit)
		if page.Cursor != "" {
			if parsed, err := strconv.Atoi(page.Cursor); err == nil && parsed >= 0 {
				start = parsed
			}
		}
	}
	if start > len(items) {
		start = len(items)
	}
	end := start + limit
	hasMore := false
	nextCursor := ""
	if end < len(items) {
		hasMore = true
		nextCursor = strconv.Itoa(end)
	} else {
		end = len(items)
	}
	return items[start:end], &commonv1.PageMeta{
		NextCursor: nextCursor,
		HasMore:    hasMore,
		HasEarlier: start > 0,
		TotalCount: total,
	}
}

func ioErrToConnectCode(err error) connect.Code {
	if errors.Is(err, os.ErrPermission) || os.IsPermission(err) {
		return connect.CodePermissionDenied
	}
	if errors.Is(err, os.ErrNotExist) || os.IsNotExist(err) {
		return connect.CodeNotFound
	}
	if errors.Is(err, os.ErrExist) || os.IsExist(err) {
		return connect.CodeAlreadyExists
	}
	return connect.CodeInternal
}

func (h *Handler) ListWorkspaceDirectory(_ context.Context, req *connect.Request[wfv1.ListWorkspaceDirectoryRequest]) (*connect.Response[wfv1.ListWorkspaceDirectoryResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	t := mr.treePtr.Load()
	rev := mr.revision.Load()
	entries, exists, err := t.ListDir(req.Msg.Dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	if !exists {
		return connect.NewResponse(&wfv1.ListWorkspaceDirectoryResponse{
			Exists:       false,
			TreeRevision: rev,
			PageMeta:     &commonv1.PageMeta{TotalCount: 0},
		}), nil
	}
	sliced, meta := paginateSlice(entries, req.Msg.Page)
	return connect.NewResponse(&wfv1.ListWorkspaceDirectoryResponse{
		Exists:       true,
		TreeRevision: rev,
		PageMeta:     meta,
		Entries:      sliced,
	}), nil
}

// SearchWorkspacePaths finds files and folders by name in the root's tree index (at most 100).
func (h *Handler) SearchWorkspacePaths(_ context.Context, req *connect.Request[wfv1.SearchWorkspacePathsRequest]) (*connect.Response[wfv1.SearchWorkspacePathsResponse], error) {
	mr, err := h.getRoot(req.Msg.GetRootId())
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	limit := int(req.Msg.GetLimit())
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	return connect.NewResponse(&wfv1.SearchWorkspacePathsResponse{
		Entries: mr.treePtr.Load().Search(req.Msg.GetQuery(), limit),
	}), nil
}

func (h *Handler) ReadWorkspaceFile(ctx context.Context, req *connect.Request[wfv1.ReadWorkspaceFileRequest]) (*connect.Response[wfv1.ReadWorkspaceFileResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{Exists: false}), nil
	}
	cleanRel, fullAbs, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.Path)
	if err != nil || cleanRel == "" {
		return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
	}

	verID := strings.TrimSpace(req.Msg.VersionId)
	if verID == "" {
		verID = "working"
	}

	var data []byte
	var totalSize uint64
	if verID == "working" {
		st, sErr := os.Stat(fullAbs)
		if sErr != nil {
			if errors.Is(sErr, os.ErrNotExist) {
				return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{Exists: false, Path: cleanRel, VersionId: verID}), nil
			}
			return nil, connect.NewError(ioErrToConnectCode(sErr), sErr)
		}
		if st.IsDir() {
			return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace-files: %s is a directory", cleanRel))
		}
		totalSize = uint64(st.Size())
		if totalSize > maxInlineFileBytes {
			return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{
				Exists:    true,
				Path:      cleanRel,
				VersionId: verID,
				Kind:      wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_BINARY,
				Mime:      filemedia.VideoMIME(cleanRel),
				ByteSize:  totalSize,
			}), nil
		}
		raw, rErr := os.ReadFile(fullAbs)
		if rErr != nil {
			if errors.Is(rErr, os.ErrNotExist) {
				return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{Exists: false, Path: cleanRel, VersionId: verID}), nil
			}
			return nil, connect.NewError(ioErrToConnectCode(rErr), rErr)
		}
		data = raw
	} else {
		blob, exists, gErr := readGitBlob(ctx, mr.absPath, cleanRel, verID)
		if gErr != nil {
			return nil, connect.NewError(gitErrToConnectCode(gErr), gErr)
		}
		if !exists {
			return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{Exists: false, Path: cleanRel, VersionId: verID}), nil
		}
		totalSize = uint64(len(blob))
		if totalSize > maxInlineFileBytes {
			return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{
				Exists:    true,
				Path:      cleanRel,
				VersionId: verID,
				Kind:      wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_BINARY,
				Mime:      filemedia.VideoMIME(cleanRel),
				ByteSize:  totalSize,
			}), nil
		}
		data = blob
	}

	ext := strings.ToLower(filepath.Ext(cleanRel))
	if mime, isImg := fsutil.ImageMime(cleanRel); isImg {
		var dims *commonv1.ImageDimensions
		if meta, ok := arena.SniffImageDimensions(data); ok {
			dims = &commonv1.ImageDimensions{Width: meta.Width, Height: meta.Height}
		}
		dataURL := "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
		var svgText string
		if ext == ".svg" && !fsutil.LikelyBinary(data) {
			svgText, _ = arena.NormalizeLF(string(data))
		}
		return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{
			Exists:          true,
			Path:            cleanRel,
			VersionId:       verID,
			Kind:            wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_IMAGE,
			Text:            svgText,
			DataUrl:         dataURL,
			ByteSize:        totalSize,
			Mime:            mime,
			ImageDimensions: dims,
		}), nil
	}

	if video := filemedia.VideoMIME(cleanRel); video != "" || fsutil.LikelyBinary(data) {
		mediaType := video
		if mediaType == "" {
			mediaType = "application/octet-stream"
		}
		return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{
			Exists:    true,
			Path:      cleanRel,
			VersionId: verID,
			Kind:      wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_BINARY,
			Mime:      video,
			DataUrl:   "data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(data),
			ByteSize:  totalSize,
		}), nil
	}

	normText, _ := arena.NormalizeLF(string(data))
	return connect.NewResponse(&wfv1.ReadWorkspaceFileResponse{
		Exists:    true,
		Path:      cleanRel,
		VersionId: verID,
		Kind:      wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_TEXT,
		Text:      normText,
		ByteSize:  totalSize,
		Mime:      "text/plain; charset=utf-8",
	}), nil
}

func (h *Handler) ListWorkspaceVersions(ctx context.Context, req *connect.Request[wfv1.ListWorkspaceVersionsRequest]) (*connect.Response[wfv1.ListWorkspaceVersionsResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return connect.NewResponse(&wfv1.ListWorkspaceVersionsResponse{PageMeta: &commonv1.PageMeta{}}), nil
	}
	cleanRel, _, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.Path)
	if err != nil || cleanRel == "" {
		return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
	}
	all, gErr := listGitFileVersions(ctx, mr.absPath, cleanRel)
	if gErr != nil {
		return nil, connect.NewError(gitErrToConnectCode(gErr), gErr)
	}
	sliced, meta := paginateSlice(all, req.Msg.Page)
	return connect.NewResponse(&wfv1.ListWorkspaceVersionsResponse{
		PageMeta: meta,
		Versions: sliced,
	}), nil
}

func (h *Handler) ListWorkspaceGitChanges(ctx context.Context, req *connect.Request[wfv1.ListWorkspaceGitChangesRequest]) (*connect.Response[wfv1.ListWorkspaceGitChangesResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return connect.NewResponse(&wfv1.ListWorkspaceGitChangesResponse{PageMeta: &commonv1.PageMeta{}}), nil
	}
	scope := req.Msg.Scope
	if scope == wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNSPECIFIED {
		scope = wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNCOMMITTED
	}
	all, gErr := collectGitChanges(ctx, mr.absPath, scope)
	if gErr != nil {
		return nil, connect.NewError(gitErrToConnectCode(gErr), gErr)
	}
	sliced, meta := paginateSlice(all, req.Msg.Page)
	return connect.NewResponse(&wfv1.ListWorkspaceGitChangesResponse{
		PageMeta: meta,
		Changes:  sliced,
	}), nil
}

func (h *Handler) GetWorkspaceFileDiff(ctx context.Context, req *connect.Request[wfv1.GetWorkspaceFileDiffRequest]) (*connect.Response[wfv1.GetWorkspaceFileDiffResponse], error) {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if mr.synthetic {
		return connect.NewResponse(&wfv1.GetWorkspaceFileDiffResponse{}), nil
	}
	cleanRel, _, err := ResolveSafeWithinRoot(mr.absPath, req.Msg.Path)
	if err != nil || cleanRel == "" {
		return nil, connect.NewError(connect.CodePermissionDenied, ErrPathEscape)
	}
	scope := req.Msg.Scope
	if scope == wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNSPECIFIED {
		scope = wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNCOMMITTED
	}
	exists, binary, diff, gErr := computeGitFileDiff(ctx, mr.absPath, cleanRel, scope, req.Msg.IgnoreWhitespace)
	if gErr != nil {
		return nil, connect.NewError(gitErrToConnectCode(gErr), gErr)
	}
	return connect.NewResponse(&wfv1.GetWorkspaceFileDiffResponse{
		Exists: exists,
		Binary: binary,
		Diff:   diff,
	}), nil
}

func (h *Handler) WatchWorkspace(ctx context.Context, req *connect.Request[wfv1.WatchWorkspaceRequest], stream *connect.ServerStream[wfv1.WatchWorkspaceResponse]) error {
	mr, err := h.getRoot(req.Msg.RootId)
	if err != nil {
		return connect.NewError(connect.CodeNotFound, err)
	}
	ch := make(chan *wfv1.WatchWorkspaceResponse, 16)
	mr.subMu.Lock()
	mr.subs[ch] = struct{}{}
	mr.subMu.Unlock()
	defer func() {
		mr.subMu.Lock()
		delete(mr.subs, ch)
		mr.subMu.Unlock()
	}()

	if curRev := mr.revision.Load(); req.Msg.SinceRevision < curRev {
		if err := stream.Send(&wfv1.WatchWorkspaceResponse{
			RootId: mr.id, TreeRevision: curRev, FullRescan: true, GitDirty: true,
		}); err != nil {
			return err
		}
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-h.rootCtx.Done():
			return nil
		case ev := <-ch:
			if err := stream.Send(ev); err != nil {
				return err
			}
		}
	}
}
