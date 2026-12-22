package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect"

	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	sessionfilesv1 "vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/harness"
	"vantaloom.dev/sdk/go/node"
)

const (
	uploadSessionIdleTTL  = 15 * time.Minute
	uploadSweepInterval   = 1 * time.Minute
	maxInlineHistoryBytes = 8 << 20 // 8 MiB bound for in-memory EditGuard stamp & file-history diff blobs
)

type uploadSession struct {
	mu             sync.Mutex
	id             string
	conversationID string
	originNode     string
	callerPlugin   string
	absPath        string
	tmpPath        string
	file           *os.File
	expectedSize   uint64
	writtenBytes   uint64
	mode           uint32
	mtimeUnixMs    int64
	lastActive     time.Time
	closed         bool
}

func (s *uploadSession) cleanupLocked() {
	if !s.closed && s.file != nil {
		_ = s.file.Close()
		s.file = nil
		s.closed = true
	}
	if s.tmpPath != "" {
		_ = os.Remove(s.tmpPath)
	}
}

type uploadManager struct {
	mu       sync.Mutex
	sessions map[string]*uploadSession
}

func newUploadManager(ctx context.Context) *uploadManager {
	m := &uploadManager{
		sessions: make(map[string]*uploadSession),
	}
	go func() {
		ticker := time.NewTicker(uploadSweepInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.sweepExpired(time.Now())
			}
		}
	}()
	return m
}

func (m *uploadManager) sweepExpired(now time.Time) {
	m.mu.Lock()
	var expired []*uploadSession
	for id, s := range m.sessions {
		s.mu.Lock()
		idle := now.Sub(s.lastActive) > uploadSessionIdleTTL
		s.mu.Unlock()
		if idle {
			expired = append(expired, s)
			delete(m.sessions, id)
		}
	}
	m.mu.Unlock()
	for _, s := range expired {
		s.mu.Lock()
		s.cleanupLocked()
		s.mu.Unlock()
	}
}

func (m *uploadManager) closeAll() {
	m.mu.Lock()
	all := make([]*uploadSession, 0, len(m.sessions))
	for id, s := range m.sessions {
		all = append(all, s)
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	for _, s := range all {
		s.mu.Lock()
		s.cleanupLocked()
		s.mu.Unlock()
	}
}

func randomUploadID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// SetFileHistory wires the conversation file-history recorder onto `Handler` for local binary upload commits.
func (h *Handler) SetFileHistory(r FileHistoryRecorder) {
	h.mu.Lock()
	h.history = r
	h.mu.Unlock()
}

// SetLocalConversationChecker wires the local node identity and local conversation existence probe so binary upload
// commits never write orphan local `session-files` mutations when servicing cross-machine requests.
func (h *Handler) SetLocalConversationChecker(selfNodeID string, fn func(ctx context.Context, convID string) bool) {
	h.mu.Lock()
	h.selfNodeID = strings.TrimSpace(selfNodeID)
	h.convExists = fn
	h.mu.Unlock()
}

func (h *Handler) shouldRecordLocalHistory(ctx context.Context, convID string) bool {
	convID = strings.TrimSpace(convID)
	if convID == "" {
		return false
	}
	h.mu.RLock()
	hist := h.history
	selfID := h.selfNodeID
	checker := h.convExists
	h.mu.RUnlock()
	if hist == nil {
		return false
	}
	if origin := strings.TrimSpace(node.OriginNodeFrom(ctx)); origin != "" && !node.IsLocal(origin, selfID) {
		return false
	}
	if checker != nil && !checker(ctx, convID) {
		return false
	}
	return true
}

func (h *Handler) recordLocalBinaryWrite(
	convID, roundID, toolCallID, toolName, abs string,
	prior priorState,
	after []byte,
) string {
	h.mu.RLock()
	hist := h.history
	selfID := h.selfNodeID
	h.mu.RUnlock()
	if hist == nil || convID == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	res, err := hist.RecordFileWrite(ctx, &sessionfilesv1.RecordFileWriteRequest{
		Meta:             &commonv1.CommandMeta{TargetNodeId: "local"},
		ConversationId:   convID,
		ToolCallId:       toolCallID,
		ToolName:         toolName,
		Path:             abs,
		BeforeExists:     prior.existed,
		Before:           prior.data,
		AfterExists:      true,
		After:            after,
		RoundId:          roundID,
		TargetFileNodeId: selfID,
	})
	if err != nil {
		log.Printf("[workspace-files] binary upload file history: record %s: %v", abs, err)
		return ""
	}
	return res.GetMutationId()
}

func (h *Handler) BeginWorkspaceBinaryUpload(
	ctx context.Context,
	req *connect.Request[wfv1.BeginWorkspaceBinaryUploadRequest],
) (*connect.Response[wfv1.BeginWorkspaceBinaryUploadResponse], error) {
	originNode, callerPlugin, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	msg := req.Msg
	if msg.GetReadOnlyMount() {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace-files: target workspace mount is read-only"))
	}
	if msg.GetExpectedSizeBytes() > maxBinaryUploadBytes {
		return nil, connect.NewError(connect.CodeResourceExhausted, fmt.Errorf("workspace-files: upload size %d exceeds maximum %d bytes", msg.GetExpectedSizeBytes(), maxBinaryUploadBytes))
	}
	root, roots, err := resolveWorkspaceRoots(ctx, h, originNode, msg.GetConversationId(), msg.GetWorkspaceRoot(), msg.GetWorkspaceRoots())
	if err != nil {
		return nil, connect.NewError(connect.CodeFailedPrecondition, err)
	}
	abs, err := harness.ResolveSafePath(msg.GetPath(), root, roots)
	if err != nil {
		return nil, connect.NewError(connect.CodePermissionDenied, err)
	}
	if h.isReadOnlyManagedPath(abs) {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace-files: workspace root is read-only"))
	}
	if msg.GetMode()&uint32(os.ModeDir) != 0 {
		return h.createUploadedDirectory(abs, msg.GetMode())
	}
	if st, sErr := os.Stat(abs); sErr == nil && st.IsDir() {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace-files: cannot overwrite directory %s with a file", abs))
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}

	h.uploads.sweepExpired(time.Now())
	h.uploads.mu.Lock()
	if len(h.uploads.sessions) >= maxActiveBinaryUploads {
		h.uploads.mu.Unlock()
		return nil, connect.NewError(connect.CodeResourceExhausted, fmt.Errorf("workspace-files: too many active binary upload sessions (limit %d)", maxActiveBinaryUploads))
	}
	uploadID := randomUploadID()
	tmpPath := filepath.Join(filepath.Dir(abs), uploadTempPrefix+uploadID)
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		h.uploads.mu.Unlock()
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}

	sess := &uploadSession{
		id:             uploadID,
		conversationID: strings.TrimSpace(msg.GetConversationId()),
		originNode:     originNode,
		callerPlugin:   callerPlugin,
		absPath:        abs,
		tmpPath:        tmpPath,
		file:           f,
		expectedSize:   msg.GetExpectedSizeBytes(),
		mode:           msg.GetMode(),
		mtimeUnixMs:    msg.GetMtimeUnixMs(),
		lastActive:     time.Now(),
	}
	h.uploads.sessions[uploadID] = sess
	h.uploads.mu.Unlock()

	return connect.NewResponse(&wfv1.BeginWorkspaceBinaryUploadResponse{
		UploadId: uploadID,
		AbsPath:  abs,
	}), nil
}

func (h *Handler) UploadWorkspaceBinaryChunk(
	ctx context.Context,
	req *connect.Request[wfv1.UploadWorkspaceBinaryChunkRequest],
) (*connect.Response[wfv1.UploadWorkspaceBinaryChunkResponse], error) {
	originNode, callerPlugin, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	msg := req.Msg
	uploadID := strings.TrimSpace(msg.GetUploadId())
	if uploadID == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("upload_id is required"))
	}
	h.uploads.mu.Lock()
	sess := h.uploads.sessions[uploadID]
	h.uploads.mu.Unlock()
	if sess == nil {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("upload session %q not found or expired", uploadID))
	}
	if sess.originNode != originNode || sess.callerPlugin != callerPlugin {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace-files: upload session belongs to a different caller"))
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.closed || sess.file == nil {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("upload session %q is already closed", uploadID))
	}
	data := msg.GetData()
	offset := msg.GetOffset()
	chunkLen := uint64(len(data))
	if offset != sess.writtenBytes {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("workspace-files: out-of-order upload chunk offset %d (expected %d)", offset, sess.writtenBytes))
	}
	if offset > maxBinaryUploadBytes || chunkLen > maxBinaryUploadBytes-offset {
		return nil, connect.NewError(connect.CodeResourceExhausted, fmt.Errorf("workspace-files: upload exceeds maximum %d bytes", maxBinaryUploadBytes))
	}
	if sess.expectedSize > 0 && offset+chunkLen > sess.expectedSize {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("workspace-files: upload chunk exceeds declared expected_size_bytes (%d)", sess.expectedSize))
	}
	if len(data) > 0 {
		n, err := sess.file.WriteAt(data, int64(offset))
		if err != nil {
			return nil, connect.NewError(ioErrToConnectCode(err), err)
		}
		sess.writtenBytes += uint64(n)
		sess.lastActive = time.Now()
		return connect.NewResponse(&wfv1.UploadWorkspaceBinaryChunkResponse{WrittenBytes: uint64(n)}), nil
	}
	sess.lastActive = time.Now()
	return connect.NewResponse(&wfv1.UploadWorkspaceBinaryChunkResponse{WrittenBytes: 0}), nil
}

func (h *Handler) CommitWorkspaceBinaryUpload(
	ctx context.Context,
	req *connect.Request[wfv1.CommitWorkspaceBinaryUploadRequest],
) (*connect.Response[wfv1.CommitWorkspaceBinaryUploadResponse], error) {
	originNode, callerPlugin, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	msg := req.Msg
	uploadID := strings.TrimSpace(msg.GetUploadId())
	if uploadID == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("upload_id is required"))
	}
	h.uploads.mu.Lock()
	sess := h.uploads.sessions[uploadID]
	if sess != nil && (sess.originNode != originNode || sess.callerPlugin != callerPlugin) {
		h.uploads.mu.Unlock()
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace-files: upload session belongs to a different caller"))
	}
	delete(h.uploads.sessions, uploadID)
	h.uploads.mu.Unlock()
	if sess == nil {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("upload session %q not found or expired", uploadID))
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()

	committed := false
	defer func() {
		if !committed {
			sess.cleanupLocked()
		}
	}()

	if !sess.closed && sess.file != nil {
		if err := sess.file.Close(); err != nil {
			sess.file = nil
			sess.closed = true
			return nil, connect.NewError(ioErrToConnectCode(err), err)
		}
		sess.file = nil
		sess.closed = true
	}

	rf, err := os.Open(sess.tmpPath)
	if err != nil {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	st, err := rf.Stat()
	if err != nil {
		_ = rf.Close()
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	sizeBytes := uint64(max(0, st.Size()))
	if sess.expectedSize > 0 && sizeBytes != sess.expectedSize {
		_ = rf.Close()
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("workspace-files: committed size %d does not match expected_size_bytes %d", sizeBytes, sess.expectedSize))
	}
	hasher := sha256.New()
	var smallBytes []byte
	if sizeBytes <= maxInlineHistoryBytes {
		smallBytes = make([]byte, 0, int(sizeBytes))
	}
	buf := make([]byte, rawStreamChunkBytes)
	for {
		if err := ctx.Err(); err != nil {
			_ = rf.Close()
			return nil, err
		}
		n, rErr := rf.Read(buf)
		if n > 0 {
			hasher.Write(buf[:n])
			if sizeBytes <= maxInlineHistoryBytes {
				smallBytes = append(smallBytes, buf[:n]...)
			}
		}
		if rErr != nil {
			if errors.Is(rErr, io.EOF) {
				break
			}
			_ = rf.Close()
			return nil, connect.NewError(ioErrToConnectCode(rErr), rErr)
		}
	}
	_ = rf.Close()

	actualSha := hex.EncodeToString(hasher.Sum(nil))
	if expected := strings.ToLower(strings.TrimSpace(msg.GetExpectedSha256Hex())); expected != "" && actualSha != expected {
		_ = os.Remove(sess.tmpPath)
		return nil, connect.NewError(connect.CodeDataLoss, fmt.Errorf("sha256 mismatch for %s: expected %s, got %s", filepath.Base(sess.absPath), expected, actualSha))
	}

	perm := os.FileMode(0o644)
	if sess.mode != 0 {
		perm = os.FileMode(sess.mode & 0o777)
	} else if prevSt, pErr := os.Stat(sess.absPath); pErr == nil && prevSt.Mode().Perm() != 0 {
		perm = prevSt.Mode().Perm()
	}

	shouldRecord := msg.GetRecordHistory() && h.shouldRecordLocalHistory(ctx, sess.conversationID)
	var prior priorState
	priorSmallOk := false
	if shouldRecord && sizeBytes <= maxInlineHistoryBytes {
		if prevSt, pErr := os.Stat(sess.absPath); pErr == nil && !prevSt.IsDir() && prevSt.Size() <= maxInlineHistoryBytes {
			if pData, rErr := os.ReadFile(sess.absPath); rErr == nil {
				prior = priorState{data: pData, existed: true}
				priorSmallOk = true
			}
		} else if errors.Is(pErr, fs.ErrNotExist) {
			priorSmallOk = true
		}
	}

	if err := atomicReplaceUploadedFile(sess.tmpPath, sess.absPath, perm); err != nil {
		return nil, connect.NewError(ioErrToConnectCode(err), err)
	}
	committed = true

	if sess.mtimeUnixMs > 0 {
		mt := time.UnixMilli(sess.mtimeUnixMs)
		_ = os.Chtimes(sess.absPath, mt, mt)
	}
	if sizeBytes <= maxInlineHistoryBytes && h.editGuard != nil {
		h.editGuard.RecordStamp(sess.conversationID, sess.absPath, smallBytes)
	}
	var mutationID string
	if shouldRecord && priorSmallOk {
		mutationID = h.recordLocalBinaryWrite(sess.conversationID, msg.GetRoundId(), msg.GetToolCallId(), "vantaloom_write_file", sess.absPath, prior, smallBytes)
	}
	h.notifyPathDirty(sess.absPath)

	return connect.NewResponse(&wfv1.CommitWorkspaceBinaryUploadResponse{
		AbsPath:    sess.absPath,
		SizeBytes:  sizeBytes,
		Sha256Hex:  actualSha,
		MutationId: mutationID,
	}), nil
}

func (h *Handler) AbortWorkspaceBinaryUpload(
	ctx context.Context,
	req *connect.Request[wfv1.AbortWorkspaceBinaryUploadRequest],
) (*connect.Response[wfv1.AbortWorkspaceBinaryUploadResponse], error) {
	originNode, callerPlugin, authErr := h.authorizeRawTransferCaller(ctx, req.Header())
	if authErr != nil {
		return nil, authErr
	}
	uploadID := strings.TrimSpace(req.Msg.GetUploadId())
	if uploadID == "" {
		return connect.NewResponse(&wfv1.AbortWorkspaceBinaryUploadResponse{Aborted: false}), nil
	}
	h.uploads.mu.Lock()
	sess := h.uploads.sessions[uploadID]
	if sess != nil && (sess.originNode != originNode || sess.callerPlugin != callerPlugin) {
		h.uploads.mu.Unlock()
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("workspace-files: upload session belongs to a different caller"))
	}
	delete(h.uploads.sessions, uploadID)
	h.uploads.mu.Unlock()
	if sess == nil {
		return connect.NewResponse(&wfv1.AbortWorkspaceBinaryUploadResponse{Aborted: false}), nil
	}
	sess.mu.Lock()
	sess.cleanupLocked()
	sess.mu.Unlock()
	return connect.NewResponse(&wfv1.AbortWorkspaceBinaryUploadResponse{Aborted: true}), nil
}
