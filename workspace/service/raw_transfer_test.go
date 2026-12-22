package service_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/service"
	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1/workspace_filesv1connect"
)

func TestL96R1RawStatDirStreamBinaryUploadAndCRLFPreservation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rootDir := t.TempDir()
	h := service.NewHandler(ctx, "")
	defer h.Close()

	mux := http.NewServeMux()
	p, httpH := workspace_filesv1connect.NewWorkspaceFilesServiceHandler(h)
	mux.Handle(p, httpH)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	cli := workspace_filesv1connect.NewWorkspaceFilesServiceClient(srv.Client(), srv.URL)

	// 1. Create a >130 KiB binary file containing NUL bytes, PNG header, and CRLF sequences, plus dotfiles & gitignored files.
	binPayload := append([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"), bytes.Repeat([]byte{0x00, 0x11, 0xff, 0x0d, 0x0a}, 28000)...)
	wantSum := sha256.Sum256(binPayload)
	wantHex := hex.EncodeToString(wantSum[:])

	if err := os.WriteFile(filepath.Join(rootDir, ".gitignore"), []byte("ignored.bin\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, ".env.local"), []byte("SECRET=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "ignored.bin"), binPayload, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(rootDir, "sub", "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "sub", "nested", "run.sh"), []byte("#!/bin/sh\necho ok\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	// 2. StatWorkspacePath: exact size + streaming SHA-256 without loading whole file into text pipeline.
	stRes, err := cli.StatWorkspacePath(ctx, connect.NewRequest(&wfv1.StatWorkspacePathRequest{
		Path:           "ignored.bin",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		ComputeSha256:  true,
	}))
	if err != nil {
		t.Fatalf("StatWorkspacePath: %v", err)
	}
	if !stRes.Msg.GetExists() || stRes.Msg.GetEntry().GetSizeBytes() != uint64(len(binPayload)) || stRes.Msg.GetSha256Hex() != wantHex {
		t.Fatalf("unexpected StatWorkspacePath: %+v", stRes.Msg)
	}

	// 3. ListWorkspaceRawDir: returns directories, dotfiles, AND .gitignore'd files (both non-recursive and recursive).
	lsRes, err := cli.ListWorkspaceRawDir(ctx, connect.NewRequest(&wfv1.ListWorkspaceRawDirRequest{
		Path:           ".",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		Recursive:      false,
	}))
	if err != nil {
		t.Fatalf("ListWorkspaceRawDir: %v", err)
	}
	var names []string
	for _, e := range lsRes.Msg.GetEntries() {
		names = append(names, e.GetName())
	}
	for _, wantName := range []string{".env.local", ".gitignore", "ignored.bin", "sub"} {
		if !slices.Contains(names, wantName) {
			t.Fatalf("ListWorkspaceRawDir missing %q in %v", wantName, names)
		}
	}
	recRes, err := cli.ListWorkspaceRawDir(ctx, connect.NewRequest(&wfv1.ListWorkspaceRawDirRequest{
		Path:           ".",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		Recursive:      true,
	}))
	if err != nil {
		t.Fatalf("ListWorkspaceRawDir(recursive): %v", err)
	}
	var rels []string
	for _, e := range recRes.Msg.GetEntries() {
		rels = append(rels, e.GetRelPath())
	}
	if !slices.Contains(rels, "sub/nested/run.sh") {
		t.Fatalf("recursive ListWorkspaceRawDir missing sub/nested/run.sh in %v", rels)
	}

	// 4. ReadWorkspaceBinaryStream: streams unmodified 64 KiB chunks with running SHA-256 on EOF.
	stream, err := cli.ReadWorkspaceBinaryStream(ctx, connect.NewRequest(&wfv1.ReadWorkspaceBinaryStreamRequest{
		Path:           "ignored.bin",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
	}))
	if err != nil {
		t.Fatalf("ReadWorkspaceBinaryStream: %v", err)
	}
	var gotBuf bytes.Buffer
	var gotEOFSha string
	chunks := 0
	for stream.Receive() {
		chunks++
		gotBuf.Write(stream.Msg().GetData())
		if stream.Msg().GetEof() {
			gotEOFSha = stream.Msg().GetSha256Hex()
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatalf("stream error: %v", err)
	}
	_ = stream.Close()
	if chunks < 2 || !bytes.Equal(gotBuf.Bytes(), binPayload) || gotEOFSha != wantHex {
		t.Fatalf("binary stream mismatch: chunks=%d len=%d want=%d sha=%s wantSha=%s", chunks, gotBuf.Len(), len(binPayload), gotEOFSha, wantHex)
	}

	// 5. Begin -> UploadChunk -> Commit SHA-256 mismatch cleans up .vtl-part-*, and valid Commit preserves bytes & 0755 mode!
	badBegin, err := cli.BeginWorkspaceBinaryUpload(ctx, connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId: "conv-up-1",
		Path:           "out/bad.bin",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
	}))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = cli.UploadWorkspaceBinaryChunk(ctx, connect.NewRequest(&wfv1.UploadWorkspaceBinaryChunkRequest{
		UploadId: badBegin.Msg.GetUploadId(),
		Offset:   0,
		Data:     []byte("corrupted"),
	}))
	if _, cErr := cli.CommitWorkspaceBinaryUpload(ctx, connect.NewRequest(&wfv1.CommitWorkspaceBinaryUploadRequest{
		UploadId:          badBegin.Msg.GetUploadId(),
		ExpectedSha256Hex: strings.Repeat("a", 64),
	})); cErr == nil {
		t.Fatal("expected SHA-256 mismatch error on CommitWorkspaceBinaryUpload")
	}
	outEntries, _ := os.ReadDir(filepath.Join(rootDir, "out"))
	for _, e := range outEntries {
		if strings.HasPrefix(e.Name(), ".vtl-part-") {
			t.Fatalf("orphan temp upload file left behind after SHA-256 mismatch: %s", e.Name())
		}
	}

	okBegin, err := cli.BeginWorkspaceBinaryUpload(ctx, connect.NewRequest(&wfv1.BeginWorkspaceBinaryUploadRequest{
		ConversationId: "conv-up-1",
		Path:           "out/copied.bin",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		Mode:           0o755,
	}))
	if err != nil {
		t.Fatal(err)
	}
	for off := 0; off < len(binPayload); off += 40000 {
		end := min(off+40000, len(binPayload))
		if _, uErr := cli.UploadWorkspaceBinaryChunk(ctx, connect.NewRequest(&wfv1.UploadWorkspaceBinaryChunkRequest{
			UploadId: okBegin.Msg.GetUploadId(),
			Offset:   uint64(off),
			Data:     binPayload[off:end],
		})); uErr != nil {
			t.Fatal(uErr)
		}
	}
	commitRes, err := cli.CommitWorkspaceBinaryUpload(ctx, connect.NewRequest(&wfv1.CommitWorkspaceBinaryUploadRequest{
		UploadId:          okBegin.Msg.GetUploadId(),
		ExpectedSha256Hex: wantHex,
	}))
	if err != nil {
		t.Fatalf("CommitWorkspaceBinaryUpload: %v", err)
	}
	onDisk, err := os.ReadFile(commitRes.Msg.GetAbsPath())
	if err != nil || !bytes.Equal(onDisk, binPayload) {
		t.Fatalf("uploaded binary mismatch on disk")
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(commitRes.Msg.GetAbsPath())
		if st.Mode().Perm() != 0o755 {
			t.Fatalf("expected 0755 executable perm, got %o", st.Mode().Perm())
		}
	}

	// 6. Reading an existing PNG/binary stamps shared EditGuard so overwriting it succeeds, and WriteWorkspaceFile preserves CRLF!
	capSvc := service.NewCapabilityHandler(h)
	pngPath := filepath.Join(rootDir, "icon.png")
	if err := os.WriteFile(pngPath, []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	readPngRes, err := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
		ConversationId: "conv-img",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		ToolName:       "vantaloom_read_file",
		ArgumentsJson:  `{"path":"icon.png"}`,
	}))
	if err != nil || readPngRes.Msg.GetIsError() {
		t.Fatalf("read png failed: err=%v msg=%+v", err, readPngRes.Msg)
	}
	writeAfterPngRead, err := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
		ConversationId: "conv-img",
		WorkspaceRoot:  rootDir,
		WorkspaceRoots: []string{rootDir},
		ToolName:       "vantaloom_write_file",
		ArgumentsJson:  `{"path":"icon.png","content":"replaced after reading image\n"}`,
	}))
	if err != nil || writeAfterPngRead.Msg.GetIsError() {
		t.Fatalf("EditGuard rejected write after reading existing PNG: err=%v msg=%+v", err, writeAfterPngRead.Msg)
	}

	// CRLF preservation in WriteWorkspaceFile (`entry_mutations.go`):
	crlfFile := filepath.Join(rootDir, "win.txt")
	if err := os.WriteFile(crlfFile, []byte("line1\r\nline2\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	regRoot, err := cli.RegisterWorkspaceRoot(ctx, connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{
		Meta: &commonv1.CommandMeta{TargetNodeId: "local"},
		Path: rootDir,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cli.WriteWorkspaceFile(ctx, connect.NewRequest(&wfv1.WriteWorkspaceFileRequest{
		Meta:   &commonv1.CommandMeta{TargetNodeId: "local"},
		RootId: regRoot.Msg.GetRoot().GetId(),
		Path:   "win.txt",
		Text:   "line1\nline2-updated\n",
	})); err != nil {
		t.Fatal(err)
	}
	rawCRLF, _ := os.ReadFile(crlfFile)
	if string(rawCRLF) != "line1\r\nline2-updated\r\n" {
		t.Fatalf("WriteWorkspaceFile stripped CRLF: got %q", string(rawCRLF))
	}
}
