package service_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/service"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1/workspace_filesv1connect"
	"vantaloom.dev/sdk/go/node"
	"vantaloom.dev/sdk/go/transport"
)

type countingScratchpadResolver struct {
	baseDir string
	calls   atomic.Int32
}

func (r *countingScratchpadResolver) ResolveScratchpad(_ context.Context, convID string) (string, error) {
	r.calls.Add(1)
	dir := filepath.Join(r.baseDir, convID, "scratchpad")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

func TestHostedWorkspaceAuxiliaryRootsFromBothEnds(t *testing.T) {
	ctx := context.Background()
	h := service.NewHandler(ctx, "")
	defer h.Close()
	scratch := &countingScratchpadResolver{baseDir: t.TempDir()}
	h.SetScratchpadResolver(scratch)
	peer := node.WithOriginNode(ctx, "peer")
	list := func(ctx context.Context, id string) []*wfv1.WorkspaceRootItem {
		t.Helper()
		res, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: id}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.Roots
	}
	if len(list(peer, "hosted")) != 0 {
		t.Fatal("remote caller without ownership checker received a scratchpad")
	}
	h.SetLocalConversationChecker("host", func(_ context.Context, id string) bool { return id == "hosted" })
	if len(list(peer, "elsewhere")) != 0 || len(list(ctx, "elsewhere")) != 0 || scratch.calls.Load() != 0 {
		t.Fatal("created scratchpad on a non-host")
	}
	dir := t.TempDir()
	req := connect.NewRequest(&wfv1.SyncWorkspaceRootsRequest{ConversationId: "hosted", Paths: []string{dir}})
	req.Header().Set(node.HeaderOriginNode, "peer")
	synced, err := h.SyncWorkspaceRoots(ctx, req)
	if err != nil || len(synced.Msg.Roots) != 2 || !synced.Msg.Roots[1].Scratchpad {
		t.Fatalf("remote sync missing host scratchpad: %v %v", synced, err)
	}
	native := t.TempDir()
	_, err = h.SetConversationAgentRoots(ctx, connect.NewRequest(&wfv1.SetConversationAgentRootsRequest{
		ConversationId: "hosted",
		Roots: []*wfv1.AgentNativeRootSpec{{Path: native, Label: "Codex · generated_images", ReadOnly: true}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	for _, origin := range []context.Context{ctx, peer} {
		roots := list(origin, "hosted")
		if len(roots) != 3 || roots[0].DisplayPath != dir || roots[1].Id != synced.Msg.Roots[1].Id ||
			!roots[2].AgentNative || !roots[2].ReadOnly || roots[2].DisplayPath != native {
			t.Fatalf("unexpected roots: %v", roots)
		}
	}
	if scratch.calls.Load() != 1 {
		t.Fatal("expected one shared scratchpad")
	}
}

func TestL96R2RawCallerAuthOwnershipHardeningReadOnlyOverwriteAndNoScratchpadLeak(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rootDir := t.TempDir()
	scratchBase := t.TempDir()
	h := service.NewHandler(ctx, "")
	defer h.Close()

	h.SetRequireTrustedRawCaller(true)
	scratchProbe := &countingScratchpadResolver{baseDir: scratchBase}
	h.SetScratchpadResolver(scratchProbe)
	h.SetLocalConversationChecker("node-self", func(_ context.Context, convID string) bool {
		return convID == "conv-local-live"
	})

	if err := os.WriteFile(filepath.Join(rootDir, "hello.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	p, httpH := workspace_filesv1connect.NewWorkspaceFilesServiceHandler(h)
	mux.Handle(p, httpH)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	cli := workspace_filesv1connect.NewWorkspaceFilesServiceClient(srv.Client(), srv.URL)

	// 1. [CRITICAL-1] Unauthenticated external HTTP caller -> PermissionDenied.
	_, err := cli.StatWorkspacePath(ctx, connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		Path:          "hello.txt",
		WorkspaceRoot: rootDir,
	}))
	if connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected unauthenticated StatWorkspacePath to return PermissionDenied, got %v", err)
	}

	// Untrusted local market plugin caller -> PermissionDenied.
	untrustedReq := connect.NewRequest(&wfv1.ListWorkspaceRawDirRequest{
		Path:          ".",
		WorkspaceRoot: rootDir,
	})
	untrustedReq.Header().Set(transport.CallerPluginHeader, "market.untrusted-vtlx")
	if _, err := cli.ListWorkspaceRawDir(ctx, untrustedReq); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected untrusted plugin ListWorkspaceRawDir to return PermissionDenied, got %v", err)
	}

	// Cross-machine peer call WITHOUT Stage-2 header -> PermissionDenied.
	peerNoStage2 := connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		Path:          "hello.txt",
		WorkspaceRoot: rootDir,
	})
	peerNoStage2.Header().Set(node.HeaderOriginNode, "node-peer-a")
	peerNoStage2.Header().Set(node.HeaderOriginPlugin, "core.harness")
	if _, err := cli.StatWorkspacePath(ctx, peerNoStage2); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected peer call without Stage-2 header to return PermissionDenied, got %v", err)
	}

	// Cross-machine peer call WITH Stage-2 header from untrusted origin plugin -> PermissionDenied.
	peerBadPlugin := connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		Path:          "hello.txt",
		WorkspaceRoot: rootDir,
	})
	peerBadPlugin.Header().Set(node.HeaderOriginNode, "node-peer-a")
	peerBadPlugin.Header().Set(node.HeaderOriginPlugin, "builtin.loomnet")
	peerBadPlugin.Header().Set(node.HeaderHarnessStage2, "1")
	if _, err := cli.StatWorkspacePath(ctx, peerBadPlugin); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected peer call from non-harness origin plugin to return PermissionDenied, got %v", err)
	}

	// Trusted peer Stage-2 call from core.harness -> Allowed!
	peerGood := connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		Path:          "hello.txt",
		WorkspaceRoot: rootDir,
	})
	peerGood.Header().Set(node.HeaderOriginNode, "node-peer-a")
	peerGood.Header().Set(node.HeaderOriginPlugin, "core.harness")
	peerGood.Header().Set(node.HeaderHarnessStage2, "1")
	if st, err := cli.StatWorkspacePath(ctx, peerGood); err != nil || !st.Msg.GetExists() {
		t.Fatalf("expected trusted Stage-2 peer StatWorkspacePath to succeed, got err=%v", err)
	}

	// 2. [HIGH-4] Cross-machine & unknown local conversation calls with empty WorkspaceRoots MUST NOT leak scratchpads!
	peerNoRoots := connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		ConversationId: "conv-remote-only",
		Path:           "hello.txt",
	})
	peerNoRoots.Header().Set(node.HeaderOriginNode, "node-peer-a")
	peerNoRoots.Header().Set(node.HeaderOriginPlugin, "core.harness")
	peerNoRoots.Header().Set(node.HeaderHarnessStage2, "1")
	if _, err := cli.StatWorkspacePath(ctx, peerNoRoots); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("expected FailedPrecondition when remote request has no bound workspace roots, got %v", err)
	}
	localUnknownConv := connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		ConversationId: "conv-does-not-exist",
		Path:           "hello.txt",
	})
	localUnknownConv.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.StatWorkspacePath(ctx, localUnknownConv); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("expected FailedPrecondition for non-existent local conversation, got %v", err)
	}
	if got := scratchProbe.calls.Load(); got != 0 {
		t.Fatalf("LEAK: scratchpad resolver was called %d time(s) for remote/non-existent conversations!", got)
	}

	// 3. [LOW-1] + [HIGH-2] + [HIGH-3] Upload session ownership, size/offset bounds, and overwriting 0444 read-only file!
	roTarget := filepath.Join(rootDir, "readonly.bin")
	if err := os.WriteFile(roTarget, []byte("old-readonly"), 0o444); err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(roTarget, 0o444)
	defer func() { _ = os.Chmod(roTarget, 0o644) }()

	// Size > 2 GiB rejected immediately.
	tooBigReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId:    "conv-local-live",
		Path:              "huge.bin",
		WorkspaceRoot:     rootDir,
		ExpectedSizeBytes: (uint64(2) << 30) + 1,
	})
	tooBigReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.BeginWorkspaceBinaryUpload(ctx, tooBigReq); connect.CodeOf(err) != connect.CodeResourceExhausted {
		t.Fatalf("expected >2GiB upload to be rejected with ResourceExhausted, got %v", err)
	}

	newPayload := []byte("overwritten-readonly-content\r\n\x00\xff")
	sum := sha256.Sum256(newPayload)
	wantSha := hex.EncodeToString(sum[:])

	beginReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId:    "conv-local-live",
		Path:              "readonly.bin",
		WorkspaceRoot:     rootDir,
		ExpectedSizeBytes: uint64(len(newPayload)),
		Mode:              0o644,
	})
	beginReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	beginRes, err := cli.BeginWorkspaceBinaryUpload(ctx, beginReq)
	if err != nil {
		t.Fatalf("BeginWorkspaceBinaryUpload: %v", err)
	}
	upID := beginRes.Msg.GetUploadId()

	// [LOW-1] Another trusted caller (`builtin.acp` or remote `node-peer-b`) cannot hijack, commit, or abort `upID`!
	hijackChunk := connect.NewRequest(&wfv1.UploadWorkspaceBinaryChunkRequest{
		UploadId: upID,
		Offset:   0,
		Data:     []byte("evil"),
	})
	hijackChunk.Header().Set(transport.CallerPluginHeader, "builtin.acp")
	if _, err := cli.UploadWorkspaceBinaryChunk(ctx, hijackChunk); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected cross-plugin chunk hijack to fail with PermissionDenied, got %v", err)
	}
	hijackAbort := connect.NewRequest(&wfv1.AbortWorkspaceBinaryUploadRequest{UploadId: upID})
	hijackAbort.Header().Set(node.HeaderOriginNode, "node-peer-b")
	hijackAbort.Header().Set(node.HeaderOriginPlugin, "core.harness")
	hijackAbort.Header().Set(node.HeaderHarnessStage2, "1")
	if _, err := cli.AbortWorkspaceBinaryUpload(ctx, hijackAbort); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("expected cross-node abort hijack to fail with PermissionDenied, got %v", err)
	}

	// [HIGH-2] Out-of-order offset rejected without breaking sequential upload.
	badOffsetReq := connect.NewRequest(&wfv1.UploadWorkspaceBinaryChunkRequest{
		UploadId: upID,
		Offset:   10,
		Data:     []byte("hole"),
	})
	badOffsetReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.UploadWorkspaceBinaryChunk(ctx, badOffsetReq); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("expected non-sequential offset to fail with InvalidArgument, got %v", err)
	}

	// Legitimate owner uploads and commits over existing 0444 read-only file ([HIGH-3])!
	chunkReq := connect.NewRequest(&wfv1.UploadWorkspaceBinaryChunkRequest{
		UploadId: upID,
		Offset:   0,
		Data:     newPayload,
	})
	chunkReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.UploadWorkspaceBinaryChunk(ctx, chunkReq); err != nil {
		t.Fatalf("legitimate UploadWorkspaceBinaryChunk failed after blocked hijack: %v", err)
	}
	commitReq := connect.NewRequest(&wfv1.CommitWorkspaceBinaryUploadRequest{
		UploadId:          upID,
		ExpectedSha256Hex: wantSha,
	})
	commitReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.CommitWorkspaceBinaryUpload(ctx, commitReq); err != nil {
		t.Fatalf("CommitWorkspaceBinaryUpload overwriting 0444 file failed: %v", err)
	}
	gotDisk, err := os.ReadFile(roTarget)
	if err != nil || string(gotDisk) != string(newPayload) {
		t.Fatalf("0444 target not overwritten cleanly: err=%v got=%q", err, string(gotDisk))
	}

	// 4. [HIGH-2] Active session cap (64) and ForgetConversation upload cleanup!
	for i := range 64 {
		bReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
			ConversationId: "conv-to-forget",
			Path:           fmt.Sprintf("batch/f-%d.bin", i),
			WorkspaceRoot:  rootDir,
		})
		bReq.Header().Set(transport.CallerPluginHeader, "core.harness")
		if _, err := cli.BeginWorkspaceBinaryUpload(ctx, bReq); err != nil {
			t.Fatalf("session %d BeginWorkspaceBinaryUpload failed: %v", i, err)
		}
	}
	capExceededReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId: "conv-to-forget",
		Path:           "batch/f-65.bin",
		WorkspaceRoot:  rootDir,
	})
	capExceededReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	if _, err := cli.BeginWorkspaceBinaryUpload(ctx, capExceededReq); connect.CodeOf(err) != connect.CodeResourceExhausted {
		t.Fatalf("expected 65th concurrent upload session to return ResourceExhausted, got %v", err)
	}

	// Forgetting `conv-to-forget` aborts all 64 open sessions and removes every `.vtl-part-*` temp file!
	h.ForgetConversation(ctx, "conv-to-forget")
	batchEntries, _ := os.ReadDir(filepath.Join(rootDir, "batch"))
	for _, de := range batchEntries {
		if strings.HasPrefix(de.Name(), ".vtl-part-") {
			t.Fatalf("ForgetConversation left orphan upload temp file: %s", de.Name())
		}
	}
	afterForgetReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId: "conv-local-live",
		Path:           "batch/after-forget.bin",
		WorkspaceRoot:  rootDir,
	})
	afterForgetReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	afterRes, err := cli.BeginWorkspaceBinaryUpload(ctx, afterForgetReq)
	if err != nil {
		t.Fatalf("expected upload slot freed after ForgetConversation, got %v", err)
	}
	abortAfter := connect.NewRequest(&wfv1.AbortWorkspaceBinaryUploadRequest{UploadId: afterRes.Msg.GetUploadId()})
	abortAfter.Header().Set(transport.CallerPluginHeader, "core.harness")
	_, _ = cli.AbortWorkspaceBinaryUpload(ctx, abortAfter)

	// 5. [MEDIUM-4] Broken symlink in ListWorkspaceRawDir (when OS grants symlink privilege).
	brokenLink := filepath.Join(rootDir, "dangling.lnk")
	if sErr := os.Symlink(filepath.Join(rootDir, "missing-target.txt"), brokenLink); sErr == nil || !errors.Is(sErr, os.ErrPermission) {
		if sErr == nil {
			lsReq := connect.NewRequest(&wfv1.ListWorkspaceRawDirRequest{
				Path:          ".",
				WorkspaceRoot: rootDir,
				Recursive:     true,
			})
			lsReq.Header().Set(transport.CallerPluginHeader, "core.harness")
			lsRes, lErr := cli.ListWorkspaceRawDir(ctx, lsReq)
			if lErr != nil {
				t.Fatalf("ListWorkspaceRawDir failed on directory containing broken symlink: %v", lErr)
			}
			foundDangling := false
			for _, e := range lsRes.Msg.GetEntries() {
				if e.GetName() == "dangling.lnk" {
					foundDangling = true
					if !e.GetIsSymlink() || e.GetKind() != wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_UNSPECIFIED {
						t.Fatalf("expected broken symlink IsSymlink=true Kind=UNSPECIFIED, got %+v", e)
					}
				}
			}
			if !foundDangling {
				t.Fatal("expected dangling.lnk in ListWorkspaceRawDir entries")
			}
		}
	}

	// 6. [HIGH-3] Remote SyncWorkspaceRoots neither leaks a local scratchpad nor gets wiped by DropDeletedConversations,
	// and [MEDIUM-3] BeginWorkspaceBinaryUpload with os.ModeDir materializes empty directories without leaking upload sessions!
	beforeScratch := scratchProbe.calls.Load()
	syncRemReq := connect.NewRequest(&wfv1.SyncWorkspaceRootsRequest{
		ConversationId: "conv-hosted-on-peer-a",
		Paths:          []string{rootDir},
	})
	syncRemReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	syncRemRes, err := cli.SyncWorkspaceRoots(ctx, syncRemReq)
	if err != nil {
		t.Fatalf("remote SyncWorkspaceRoots failed: %v", err)
	}
	if scratchProbe.calls.Load() != beforeScratch {
		t.Fatalf("LEAK [HIGH-3]: remote SyncWorkspaceRoots triggered local scratchpad creation!")
	}
	for _, rItem := range syncRemRes.Msg.GetRoots() {
		if rItem.GetScratchpad() {
			t.Fatalf("remote SyncWorkspaceRoots returned phantom local scratchpad root: %+v", rItem)
		}
	}
	// Local conversation reaper runs with only local conversations (`conv-local-live`): remote binding MUST survive!
	h.DropDeletedConversations(ctx, map[string]bool{"conv-local-live": true})
	listRemReq := connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: "conv-hosted-on-peer-a"})
	listRemReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	listRemRes, err := cli.ListWorkspaceRoots(ctx, listRemReq)
	if err != nil || len(listRemRes.Msg.GetRoots()) != 1 {
		t.Fatalf("[HIGH-3] DropDeletedConversations wiped remote-bound conversation roots: err=%v roots=%+v", err, listRemRes.Msg.GetRoots())
	}

	// [MEDIUM-3] Directory upload mode (`os.ModeDir | 0755`) creates nested empty directory with UploadId == "".
	dirUpReq := connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId: "conv-local-live",
		Path:           "empty-tree/nested-empty",
		WorkspaceRoot:  rootDir,
		Mode:           uint32(os.ModeDir) | 0o755,
	})
	dirUpReq.Header().Set(transport.CallerPluginHeader, "core.harness")
	dirUpRes, err := cli.BeginWorkspaceBinaryUpload(ctx, dirUpReq)
	if err != nil {
		t.Fatalf("directory BeginWorkspaceBinaryUpload failed: %v", err)
	}
	if dirUpRes.Msg.GetUploadId() != "" {
		t.Fatalf("expected empty UploadId for os.ModeDir directory creation, got %q", dirUpRes.Msg.GetUploadId())
	}
	if st, sErr := os.Stat(filepath.Join(rootDir, "empty-tree", "nested-empty")); sErr != nil || !st.IsDir() {
		t.Fatalf("expected nested empty directory materialized on disk, got err=%v st=%v", sErr, st)
	}

	// 7. [R4 MEDIUM-1] `RemoteBoundConvs` persists across `EnablePersistence` restarts so idle plugin sleep / Kernel
	// restart + `DropDeletedConversations` NEVER wipes remote-bound conversation roots!
	persistDir := t.TempDir()
	hPersist1 := service.NewHandler(ctx, "")
	if err := hPersist1.EnablePersistence(persistDir); err != nil {
		t.Fatalf("EnablePersistence #1: %v", err)
	}
	syncPReq := connect.NewRequest(&wfv1.SyncWorkspaceRootsRequest{
		ConversationId: "conv-remote-persisted",
		Paths:          []string{rootDir},
	})
	syncPReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	if _, err := hPersist1.SyncWorkspaceRoots(ctx, syncPReq); err != nil {
		t.Fatalf("SyncWorkspaceRoots on hPersist1: %v", err)
	}
	hPersist1.Close()

	hPersist2 := service.NewHandler(ctx, "")
	defer hPersist2.Close()
	if err := hPersist2.EnablePersistence(persistDir); err != nil {
		t.Fatalf("EnablePersistence #2 (restart): %v", err)
	}
	hPersist2.DropDeletedConversations(ctx, map[string]bool{"conv-local-live": true})
	listPReq := connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: "conv-remote-persisted"})
	listPReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	listPRes, err := hPersist2.ListWorkspaceRoots(ctx, listPReq)
	if err != nil || len(listPRes.Msg.GetRoots()) != 1 {
		t.Fatalf("[R4 MEDIUM-1] RemoteBoundConvs lost across restart + DropDeletedConversations: err=%v roots=%+v", err, listPRes.Msg.GetRoots())
	}

	// 8. [R5 MEDIUM-1] Remote `RegisterWorkspaceRoot` AND same-spec remote `SetConversationAgentRoots` BOTH persist `RemoteBoundConvs`!
	regRemReq := connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{
		ConversationId: "conv-remote-registered",
		Path:           rootDir,
	})
	regRemReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	if _, err := hPersist2.RegisterWorkspaceRoot(ctx, regRemReq); err != nil {
		t.Fatalf("remote RegisterWorkspaceRoot: %v", err)
	}

	agentDir := filepath.Join(rootDir, "agent-brain")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	agentSpec := []*wfv1.AgentNativeRootSpec{{Path: agentDir, Label: "brain"}}
	// First call without remote origin, followed by same-spec call WITH remote origin (`!slices.Equal` is false, `remoteBoundChanged` is true!).
	if _, err := hPersist2.SetConversationAgentRoots(ctx, connect.NewRequest(&wfv1.SetConversationAgentRootsRequest{
		ConversationId: "conv-remote-agentspec",
		Roots:          agentSpec,
	})); err != nil {
		t.Fatal(err)
	}
	remAgReq := connect.NewRequest(&wfv1.SetConversationAgentRootsRequest{
		ConversationId: "conv-remote-agentspec",
		Roots:          agentSpec,
	})
	remAgReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	if _, err := hPersist2.SetConversationAgentRoots(ctx, remAgReq); err != nil {
		t.Fatal(err)
	}
	hPersist2.Close()

	hPersist3 := service.NewHandler(ctx, "")
	defer hPersist3.Close()
	if err := hPersist3.EnablePersistence(persistDir); err != nil {
		t.Fatalf("EnablePersistence #3: %v", err)
	}
	hPersist3.DropDeletedConversations(ctx, map[string]bool{"conv-local-live": true})
	for _, cid := range []string{"conv-remote-registered", "conv-remote-agentspec"} {
		lReq := connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: cid})
		lReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
		lRes, lErr := hPersist3.ListWorkspaceRoots(ctx, lReq)
		if lErr != nil || len(lRes.Msg.GetRoots()) != 1 {
			t.Fatalf("[R5 MEDIUM-1] %s RemoteBoundConvs lost after restart + DropDeletedConversations: err=%v roots=%+v", cid, lErr, lRes.Msg.GetRoots())
		}
	}

	// 9. [R6 LOW-1] `SyncWorkspaceRoots(Paths: [])` clearing user folders on a remote conversation that STILL has
	// `agentSpecs` registered MUST NOT delete `remoteBoundConvs[convID]`!
	clearFoldersReq := connect.NewRequest(&wfv1.SyncWorkspaceRootsRequest{
		ConversationId: "conv-remote-agentspec",
		Paths:          nil,
	})
	clearFoldersReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	if _, err := hPersist3.SyncWorkspaceRoots(ctx, clearFoldersReq); err != nil {
		t.Fatalf("SyncWorkspaceRoots(empty) on conv-remote-agentspec: %v", err)
	}
	hPersist3.DropDeletedConversations(ctx, map[string]bool{"conv-local-live": true})
	afterClearReq := connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: "conv-remote-agentspec"})
	afterClearReq.Header().Set(node.HeaderOriginNode, "node-peer-a")
	afterClearRes, err := hPersist3.ListWorkspaceRoots(ctx, afterClearReq)
	if err != nil || len(afterClearRes.Msg.GetRoots()) != 1 {
		t.Fatalf("[R6 LOW-1] SyncWorkspaceRoots(empty) prematurely unmarked remoteBoundConvs while agentSpecs remained: err=%v roots=%+v", err, afterClearRes.Msg.GetRoots())
	}
}
