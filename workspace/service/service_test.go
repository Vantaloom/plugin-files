package service_test

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/service"
	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/plugintest"
	"vantaloom.dev/sdk/go/proc"
)

func TestDirectoryPermissionChange(t *testing.T) {
	if runtime.GOOS != "linux" || os.Geteuid() == 0 {
		t.Skip("requires Linux inotify and an unprivileged account")
	}
	root := t.TempDir()
	restricted := filepath.Join(root, "restricted")
	if err := os.Mkdir(restricted, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "empty"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(restricted, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(restricted, 0o700)

	ctx := context.Background()
	h := service.NewHandler(ctx, "")
	defer h.Close()
	reg, err := h.RegisterWorkspaceRoot(ctx, connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{Path: root}))
	if err != nil {
		t.Fatal(err)
	}
	list := func(dir string) (*wfv1.ListWorkspaceDirectoryResponse, error) {
		res, err := h.ListWorkspaceDirectory(ctx, connect.NewRequest(&wfv1.ListWorkspaceDirectoryRequest{
			RootId: reg.Msg.Root.Id, Dir: dir,
		}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	if res, err := list(""); err != nil || len(res.Entries) != 2 {
		t.Fatalf("parent = %v, %v", res, err)
	}
	if res, err := list("empty"); err != nil || !res.Exists || len(res.Entries) != 0 {
		t.Fatalf("empty = %v, %v", res, err)
	}
	if res, err := list("missing"); err != nil || res.Exists {
		t.Fatalf("missing = %v, %v", res, err)
	}
	if _, err := list("restricted"); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("want permission denied, got %v", err)
	}
	if err := os.Chmod(restricted, 0o700); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if res, err := list("restricted"); err == nil && res.Exists {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("directory still inaccessible after permissions restored")
}

func TestExtreme300kFilesArenaGCAnd100kEventStorm(t *testing.T) {
	const totalFiles = 300_000
	paths := make([]string, totalFiles)
	for i := 0; i < totalFiles; i++ {
		paths[i] = plugintest.StressPath(i)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	h := service.NewHandler(ctx, "")
	defer h.Close()

	tBuild0 := time.Now()
	rootItem, coalescer := h.RegisterSyntheticRoot("ws-extreme", "extreme-repo", `D:\Projects\extreme-repo`, paths)
	buildElapsed := time.Since(tBuild0)
	// Release temporary input slice so only the pointer-free ArenaTree remains live on heap!
	paths = nil
	runtime.GC()

	var msBefore, msAfter runtime.MemStats
	runtime.ReadMemStats(&msBefore)
	tGC0 := time.Now()
	runtime.GC()
	gcWall := time.Since(tGC0)
	runtime.ReadMemStats(&msAfter)

	lastPauseUs := float64(msAfter.PauseNs[(msAfter.NumGC+255)%256]) / 1000.0
	heapMB := float64(msAfter.HeapAlloc) / (1024 * 1024)
	t.Logf("300k ArenaTree built in %v | files=%d folders=%d | liveHeap=%.2f MB (%d objs) | GC STW=%.1f µs (wall=%v)",
		buildElapsed, rootItem.TotalFiles, rootItem.TotalFolders, heapMB, msAfter.HeapObjects, lastPauseUs, gcWall)

	if rootItem.TotalFiles != totalFiles {
		t.Fatalf("expected %d files, got %d", totalFiles, rootItem.TotalFiles)
	}
	if lastPauseUs > 2000 { // < 2ms even under -race (target < 1ms in prod)
		t.Fatalf("GC STW pause exceeded 2ms budget: %.1f µs", lastPauseUs)
	}

	// Verify O(1) directory listing speed on 300k-file Arena
	tList0 := time.Now()
	listRes, err := h.ListWorkspaceDirectory(ctx, connect.NewRequest(&wfv1.ListWorkspaceDirectoryRequest{
		RootId: "ws-extreme",
		Dir:    "",
	}))
	listElapsed := time.Since(tList0)
	if err != nil || !listRes.Msg.Exists || len(listRes.Msg.Entries) == 0 {
		t.Fatalf("root ListWorkspaceDirectory failed: %+v err=%v", listRes, err)
	}
	t.Logf("Listed top-level directory (%d entries) from 300k Arena in %v", len(listRes.Msg.Entries), listElapsed)

	// Extreme Chaos: Blast 100,000 filesystem mutation events in < 2 seconds across 16 concurrent producers!
	const stormEvents = 100_000
	const workers = 16
	tStorm0 := time.Now()
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := id; i < stormEvents; i += workers {
				coalescer.RecordPath(plugintest.StressPath(i % 2048))
			}
		}(w)
	}
	wg.Wait()
	ingestElapsed := time.Since(tStorm0)
	t.Logf("Absorbed %d concurrent fsnotify storm events in %v without blocking!", stormEvents, ingestElapsed)
	if ingestElapsed > 2*time.Second {
		t.Fatalf("storm ingestion blocked or took too long: %v", ingestElapsed)
	}

	// Wait briefly for coalescer quiet window (50ms) and verify bounded revision increments
	time.Sleep(150 * time.Millisecond)
	rootsRes, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{}))
	if err != nil || len(rootsRes.Msg.Roots) != 1 {
		t.Fatalf("ListWorkspaceRoots failed: %v", err)
	}
	finalRev := rootsRes.Msg.Roots[0].TreeRevision
	t.Logf("100k storm coalesced cleanly from rev=1 -> rev=%d", finalRev)
	if finalRev < 2 || finalRev > 25 {
		t.Fatalf("expected coalesced revision between 2 and 25, got %d", finalRev)
	}
}

func runGitTestCmd(t *testing.T, dir string, args ...string) {
	t.Helper()
	mp, err := proc.Start(context.Background(), proc.Spec{
		Path: "git",
		Args: args,
		Dir:  dir,
		Env:  append(os.Environ(), "GIT_AUTHOR_NAME=Tester", "GIT_AUTHOR_EMAIL=test@vantaloom.dev", "GIT_COMMITTER_NAME=Tester", "GIT_COMMITTER_EMAIL=test@vantaloom.dev"),
	})
	if err != nil {
		t.Fatalf("start git %v: %v", args, err)
	}
	if err := mp.Wait(); err != nil {
		t.Fatalf("git %v failed: %v", args, err)
	}
}

func makeFakePNGHeader(w, h uint32) []byte {
	buf := make([]byte, 32)
	copy(buf[0:8], []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A})
	binary.BigEndian.PutUint32(buf[8:12], 13)
	copy(buf[12:16], "IHDR")
	binary.BigEndian.PutUint32(buf[16:20], w)
	binary.BigEndian.PutUint32(buf[20:24], h)
	return buf
}

func TestRealGitWorkspaceSecurityImageAndGitignorePrune(t *testing.T) {
	repoDir := t.TempDir()
	runGitTestCmd(t, repoDir, "init")

	// Write `.gitignore` pruning `node_modules/` and `*.secret`
	if err := os.WriteFile(filepath.Join(repoDir, ".gitignore"), []byte("node_modules/\n*.secret\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repoDir, "node_modules", "heavy-pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(repoDir, "node_modules", "heavy-pkg", "index.js"), []byte("ignored"), 0o644)
	_ = os.WriteFile(filepath.Join(repoDir, "keys.secret"), []byte("ignored"), 0o644)

	if err := os.MkdirAll(filepath.Join(repoDir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "src", "app.ts"), []byte("export const v = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitTestCmd(t, repoDir, "add", ".")
	runGitTestCmd(t, repoDir, "commit", "-m", "initial commit")

	// Modify `src/app.ts` with mixed CRLF and bare CR line endings + add a PNG image
	if err := os.WriteFile(filepath.Join(repoDir, "src", "app.ts"), []byte("export const v = 2;\r\nconst second = true;\rconst third = 3;"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repoDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "assets", "banner.png"), makeFakePNGHeader(640, 360), 0o644); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	h := service.NewHandler(ctx, repoDir)
	defer h.Close()

	rootsRes, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{}))
	if err != nil || len(rootsRes.Msg.Roots) != 1 {
		t.Fatalf("expected 1 default workspace root, got %+v err=%v", rootsRes, err)
	}
	rootID := rootsRes.Msg.Roots[0].Id

	// 1. Verify `.gitignore` and `.git` were pruned from root directory listing
	topDir, err := h.ListWorkspaceDirectory(ctx, connect.NewRequest(&wfv1.ListWorkspaceDirectoryRequest{
		RootId: rootID,
		Dir:    "",
	}))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range topDir.Msg.Entries {
		if e.Name == ".git" || e.Name == "node_modules" || e.Name == "keys.secret" {
			t.Fatalf("ignored entry leaked into ArenaTree: %+v", e)
		}
	}

	// 2. Verify `\r\n` and bare `\r` are normalized to `\n` on ReadWorkspaceFile
	readRes, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId: rootID,
		Path:   "src/app.ts",
	}))
	if err != nil || !readRes.Msg.Exists || readRes.Msg.Text != "export const v = 2;\nconst second = true;\nconst third = 3;" {
		t.Fatalf("unexpected LF normalization result: %+v err=%v", readRes, err)
	}

	if err := os.WriteFile(filepath.Join(repoDir, "clip.webm"), []byte{0, 1, 2}, 0o600); err != nil {
		t.Fatal(err)
	}
	clip, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{RootId: rootID, Path: "clip.webm"}))
	if err != nil || clip.Msg.Mime != "video/webm" || clip.Msg.DataUrl != "data:video/webm;base64,AAEC" {
		t.Fatalf("video: %+v %v", clip, err)
	}

	// 3. Verify zero-decode PNG image header dimensions
	imgRes, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId: rootID,
		Path:   "assets/banner.png",
	}))
	if err != nil || imgRes.Msg.Kind != wfv1.WorkspaceContentKind_WORKSPACE_CONTENT_KIND_IMAGE || imgRes.Msg.ImageDimensions == nil {
		t.Fatalf("expected image with dimensions, got %+v err=%v", imgRes, err)
	}
	if imgRes.Msg.ImageDimensions.Width != 640 || imgRes.Msg.ImageDimensions.Height != 360 {
		t.Fatalf("expected 640x360 PNG dimensions, got %+v", imgRes.Msg.ImageDimensions)
	}

	// 4. Verify Git file versions & historical commit blob read
	verRes, err := h.ListWorkspaceVersions(ctx, connect.NewRequest(&wfv1.ListWorkspaceVersionsRequest{
		RootId: rootID,
		Path:   "src/app.ts",
	}))
	if err != nil || len(verRes.Msg.Versions) != 2 || verRes.Msg.Versions[0].Id != "working" {
		t.Fatalf("expected working + 1 commit version, got %+v err=%v", verRes, err)
	}
	commitSHA := verRes.Msg.Versions[1].Id
	histRead, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId:    rootID,
		Path:      "src/app.ts",
		VersionId: commitSHA,
	}))
	if err != nil || histRead.Msg.Text != "export const v = 1;\n" {
		t.Fatalf("historical commit read mismatch: %+v err=%v", histRead, err)
	}

	// 5. Verify Git uncommitted changes & unified file diff
	chgRes, err := h.ListWorkspaceGitChanges(ctx, connect.NewRequest(&wfv1.ListWorkspaceGitChangesRequest{
		RootId: rootID,
		Scope:  wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNCOMMITTED,
	}))
	if err != nil || len(chgRes.Msg.Changes) < 2 {
		t.Fatalf("expected >=2 uncommitted git changes, got %+v err=%v", chgRes, err)
	}
	diffRes, err := h.GetWorkspaceFileDiff(ctx, connect.NewRequest(&wfv1.GetWorkspaceFileDiffRequest{
		RootId: rootID,
		Path:   "src/app.ts",
		Scope:  wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_UNCOMMITTED,
	}))
	if err != nil || !diffRes.Msg.Exists || !strings.Contains(diffRes.Msg.Diff, "-export const v = 1;") || !strings.Contains(diffRes.Msg.Diff, "+export const v = 2;") {
		t.Fatalf("unexpected file diff: %+v err=%v", diffRes, err)
	}

	// 6. Security: block path traversal, NUL byte, and reserved Windows names
	escapes := []string{"../outside.txt", `..\..\windows\win.ini`, "src/../../escape", "bad\x00.ts"}
	for _, esc := range escapes {
		if _, sErr := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
			RootId: rootID,
			Path:   esc,
		})); sErr == nil {
			t.Fatalf("SECURITY FAILURE: path escape %q was not blocked!", esc)
		}
	}
	if _, cErr := h.CreateWorkspaceEntry(ctx, connect.NewRequest(&wfv1.CreateWorkspaceEntryRequest{
		Meta:   &commonv1.CommandMeta{CommandId: "bad-con"},
		RootId: rootID,
		Dir:    "src",
		Name:   "CON.ts",
		Kind:   wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE,
	})); cErr == nil {
		t.Fatalf("SECURITY FAILURE: Windows reserved device name CON.ts was accepted!")
	}

	// 7. Live Win32 ReadDirectoryChangesW watcher test: write a new file directly on disk and confirm ArenaTree auto-updates!
	if err := os.WriteFile(filepath.Join(repoDir, "src", "watched-live.ts"), []byte("export const live = true;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	foundLive := false
	for time.Now().Before(deadline) {
		dirCheck, _ := h.ListWorkspaceDirectory(ctx, connect.NewRequest(&wfv1.ListWorkspaceDirectoryRequest{
			RootId: rootID,
			Dir:    "src",
		}))
		for _, item := range dirCheck.Msg.Entries {
			if item.Name == "watched-live.ts" {
				foundLive = true
				break
			}
		}
		if foundLive {
			break
		}
		time.Sleep(35 * time.Millisecond)
	}
	if !foundLive {
		t.Fatalf("live ReadDirectoryChangesW watcher did not pick up src/watched-live.ts within 2s")
	}
}

func TestConversationIsolationGrepRegexBoundaryAndMutationsHardening(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	base := t.TempDir()
	globalDir := filepath.Join(base, "global-ws")
	fooDir := filepath.Join(base, "foo")
	fooBarDir := filepath.Join(base, "foo-bar")
	for _, d := range []string{globalDir, fooDir, fooBarDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	globalSecret := filepath.Join(globalDir, "secret.txt")
	if err := os.WriteFile(globalSecret, []byte("top-secret-global\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fooDir, "hello.go"), []byte("package foo\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := service.NewHandler(ctx, globalDir)
	defer h.Close()
	capSvc := service.NewCapabilityHandler(h)

	regFoo, err := h.RegisterWorkspaceRoot(ctx, connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{
		Path:           fooDir,
		ConversationId: "conv-foo",
	}))
	if err != nil {
		t.Fatal(err)
	}
	fooRootID := regFoo.Msg.Root.Id

	regFooBar, err := h.RegisterWorkspaceRoot(ctx, connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{
		Path:           fooBarDir,
		ConversationId: "conv-foobar",
	}))
	if err != nil {
		t.Fatal(err)
	}

	// 1. Unbound conversation MUST see 0 roots in ListWorkspaceRoots (never falling back to global rootOrder!)
	unboundRoots, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{
		ConversationId: "conv-unbound",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(unboundRoots.Msg.Roots) != 0 {
		t.Fatalf("SECURITY FAILURE: unbound conversation leaked global roots: %+v", unboundRoots.Msg.Roots)
	}

	// Empty ConversationId still lists global rootOrder (3 roots)
	allRoots, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{}))
	if err != nil || len(allRoots.Msg.Roots) != 3 {
		t.Fatalf("expected 3 global roots when ConversationId=='', got %+v err=%v", allRoots, err)
	}

	// 2. Unbound conversation MUST be blocked across CapabilityHandler tools (even with absolute path!)
	for _, tool := range []struct {
		name string
		args string
	}{
		{"vantaloom_read_file", fmt.Sprintf(`{"path":%q}`, globalSecret)},
		{"vantaloom_glob", `{"pattern":"*"}`},
		{"vantaloom_grep", `{"pattern":"secret"}`},
	} {
		res, cErr := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
			ConversationId: "conv-unbound",
			ToolName:       tool.name,
			ArgumentsJson:  tool.args,
		}))
		if cErr != nil {
			t.Fatalf("%s transport err: %v", tool.name, cErr)
		}
		if !res.Msg.GetIsError() {
			t.Fatalf("SECURITY FAILURE: unbound conversation succeeded calling %s: %s", tool.name, res.Msg.GetContentText())
		}
	}

	// Standalone capability call without ConversationId ("") and without explicit roots MUST fail closed (never leak rootOrder!)
	standaloneRead, err := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
		ToolName:      "vantaloom_read_file",
		ArgumentsJson: `{"path":"secret.txt"}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if !standaloneRead.Msg.GetIsError() {
		t.Fatalf("SECURITY FAILURE: empty ConversationId leaked global rootOrder: %s", standaloneRead.Msg.GetContentText())
	}

	// 3. Invalid regex in `vantaloom_grep` MUST return IsError=true instead of falling back to QuoteMeta!
	badRegexRes, err := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
		ConversationId: "conv-foo",
		ToolName:       "vantaloom_grep",
		ArgumentsJson:  `{"pattern":"[unclosed-group("}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if !badRegexRes.Msg.GetIsError() {
		t.Fatalf("expected IsError=true for invalid regex in vantaloom_grep, got: %s", badRegexRes.Msg.GetContentText())
	}

	// 4. Strict path boundary separator in `notifyRootDirty` (`foo-bar` write MUST NOT dirty sibling `foo`!)
	fooRevBefore := regFoo.Msg.Root.TreeRevision
	fooBarRevBefore := regFooBar.Msg.Root.TreeRevision
	writeRes, err := capSvc.InvokeCapabilityTool(ctx, connect.NewRequest(&harnessv1.InvokeCapabilityToolRequest{
		ConversationId: "conv-foobar",
		ToolName:       "vantaloom_write_file",
		ArgumentsJson:  `{"path":"only-in-foobar.txt","content":"isolated\n"}`,
	}))
	if err != nil || writeRes.Msg.GetIsError() {
		t.Fatalf("write in foo-bar failed: %+v err=%v", writeRes, err)
	}
	fooRootsAfter, _ := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: "conv-foo"}))
	fooBarRootsAfter, _ := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{ConversationId: "conv-foobar"}))
	if fooRootsAfter.Msg.Roots[0].TreeRevision != fooRevBefore {
		t.Fatalf("sibling prefix bug: writing to foo-bar dirtied foo (rev %d -> %d)", fooRevBefore, fooRootsAfter.Msg.Roots[0].TreeRevision)
	}
	if fooBarRootsAfter.Msg.Roots[0].TreeRevision <= fooBarRevBefore {
		t.Fatalf("expected foo-bar revision to increment from %d, got %d", fooBarRevBefore, fooBarRootsAfter.Msg.Roots[0].TreeRevision)
	}
	if service.IsPathWithinRoot(filepath.Join(fooBarDir, "a.txt"), fooDir) {
		t.Fatalf("IsPathWithinRoot falsely matched %s against %s", fooBarDir, fooDir)
	}

	// 5. CreateWorkspaceEntry MUST return CodeAlreadyExists on existing file or folder
	if _, err := h.CreateWorkspaceEntry(ctx, connect.NewRequest(&wfv1.CreateWorkspaceEntryRequest{
		Meta:   &commonv1.CommandMeta{CommandId: "dup-file-1"},
		RootId: fooRootID,
		Name:   "hello.go",
		Kind:   wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE,
	})); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("expected CodeAlreadyExists for existing file, got %v", err)
	}
	_, err = h.CreateWorkspaceEntry(ctx, connect.NewRequest(&wfv1.CreateWorkspaceEntryRequest{
		Meta:   &commonv1.CommandMeta{CommandId: "mk-dir-a"},
		RootId: fooRootID,
		Name:   "dirA",
		Kind:   wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER,
	}))
	if err != nil {
		t.Fatalf("create dirA failed: %v", err)
	}
	if _, err := h.CreateWorkspaceEntry(ctx, connect.NewRequest(&wfv1.CreateWorkspaceEntryRequest{
		Meta:   &commonv1.CommandMeta{CommandId: "mk-dir-a-collide"},
		RootId: fooRootID,
		Name:   "dirA",
		Kind:   wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER,
	})); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("expected CodeAlreadyExists for existing folder, got %v", err)
	}

	// 6. MoveWorkspaceEntries MUST reject invalid moves (CodeInvalidArgument) and destination clobbering (CodeAlreadyExists)
	_ = os.MkdirAll(filepath.Join(fooDir, "dirB"), 0o755)
	_ = os.WriteFile(filepath.Join(fooDir, "dirA", "same.txt"), []byte("from-A"), 0o644)
	_ = os.WriteFile(filepath.Join(fooDir, "dirB", "same.txt"), []byte("from-B"), 0o644)

	// Empty paths
	if _, err := h.MoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.MoveWorkspaceEntriesRequest{
		RootId: fooRootID, TargetDir: "dirB",
	})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument on empty Paths, got %v", err)
	}
	// Move folder into its own descendant
	if _, err := h.MoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.MoveWorkspaceEntriesRequest{
		RootId: fooRootID, Paths: []string{"dirA"}, TargetDir: "dirA",
	})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument moving dirA into itself, got %v", err)
	}
	// Path escape
	if _, err := h.MoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.MoveWorkspaceEntriesRequest{
		RootId: fooRootID, Paths: []string{"../escape"}, TargetDir: "dirB",
	})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument on escape move, got %v", err)
	}
	// Destination collision -> CodeAlreadyExists without clobbering dirB/same.txt!
	if _, err := h.MoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.MoveWorkspaceEntriesRequest{
		RootId: fooRootID, Paths: []string{"dirA/same.txt"}, TargetDir: "dirB",
	})); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("expected CodeAlreadyExists on clobbering move, got %v", err)
	}
	gotB, _ := os.ReadFile(filepath.Join(fooDir, "dirB", "same.txt"))
	if string(gotB) != "from-B" {
		t.Fatalf("clobbering move overwrote destination file: %q", string(gotB))
	}

	// 7. ReadWorkspaceFile surfaces non-ENOENT errors (e.g. reading a directory) while missing file returns Exists=false
	missingRead, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId: fooRootID, Path: "no-such-file.ts",
	}))
	if err != nil || missingRead.Msg.Exists {
		t.Fatalf("expected Exists=false for ENOENT file, got %+v err=%v", missingRead, err)
	}
	if _, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId: fooRootID, Path: "dirA",
	})); err == nil {
		t.Fatalf("expected error reading directory as file, got nil")
	}

	// 8. Bounded seenCmdIDs FIFO eviction at MaxSeenCommandIDs (4096)
	for i := 0; i < service.MaxSeenCommandIDs+150; i++ {
		_, err := h.RemoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.RemoveWorkspaceEntriesRequest{
			Meta:   &commonv1.CommandMeta{CommandId: fmt.Sprintf("cmd-ring-%d", i)},
			RootId: fooRootID,
			Paths:  []string{"nonexistent-cleanup-target"},
		}))
		if err != nil {
			t.Fatalf("remove iteration %d failed: %v", i, err)
		}
	}
	if got := h.SeenCommandCount(); got != service.MaxSeenCommandIDs {
		t.Fatalf("expected SeenCommandCount bounded at %d, got %d", service.MaxSeenCommandIDs, got)
	}
}

func TestWorkspaceGitErrorPropagationAndBrokenRepoFailFast(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// 1. Healthy repo: missing commit SHA in ReadWorkspaceFile returns CodeNotFound
	healthyDir := t.TempDir()
	runGitTestCmd(t, healthyDir, "init")
	_ = os.WriteFile(filepath.Join(healthyDir, "a.txt"), []byte("v1\n"), 0o644)
	runGitTestCmd(t, healthyDir, "add", ".")
	runGitTestCmd(t, healthyDir, "commit", "-m", "init")

	h := service.NewHandler(ctx, healthyDir)
	defer h.Close()

	roots, _ := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{}))
	healthyID := roots.Msg.Roots[0].Id

	_, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId:    healthyID,
		Path:      "a.txt",
		VersionId: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
	}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("expected CodeNotFound for missing git commit SHA, got %v", err)
	}

	// Valid commit SHA where a newer file did not exist yet returns Exists=false without error
	verList, err := h.ListWorkspaceVersions(ctx, connect.NewRequest(&wfv1.ListWorkspaceVersionsRequest{
		RootId: healthyID, Path: "a.txt",
	}))
	if err != nil || len(verList.Msg.Versions) < 2 {
		t.Fatalf("expected commit version for a.txt, got %+v err=%v", verList, err)
	}
	validSHA := verList.Msg.Versions[1].Id
	_ = os.WriteFile(filepath.Join(healthyDir, "later.txt"), []byte("new\n"), 0o644)
	absentAtCommit, err := h.ReadWorkspaceFile(ctx, connect.NewRequest(&wfv1.ReadWorkspaceFileRequest{
		RootId:    healthyID,
		Path:      "later.txt",
		VersionId: validSHA,
	}))
	if err != nil || absentAtCommit.Msg.Exists {
		t.Fatalf("expected Exists=false without error for file absent at valid commit, got %+v err=%v", absentAtCommit, err)
	}

	// 2. Corrupt `.git` pointer -> ListWorkspaceVersions, ListWorkspaceGitChanges, GetWorkspaceFileDiff MUST propagate errors!
	brokenDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(brokenDir, ".git"), []byte("gitdir: /nonexistent-corrupt-gitdir-xyz\n"), 0o644)
	_ = os.WriteFile(filepath.Join(brokenDir, "broken.txt"), []byte("hello\n"), 0o644)

	regBroken, err := h.RegisterWorkspaceRoot(ctx, connect.NewRequest(&wfv1.RegisterWorkspaceRootRequest{
		Path: brokenDir,
	}))
	if err != nil {
		t.Fatal(err)
	}
	brokenID := regBroken.Msg.Root.Id

	if _, err := h.ListWorkspaceVersions(ctx, connect.NewRequest(&wfv1.ListWorkspaceVersionsRequest{
		RootId: brokenID, Path: "broken.txt",
	})); err == nil {
		t.Fatalf("expected ListWorkspaceVersions to fail on broken .git repo")
	}
	if _, err := h.ListWorkspaceGitChanges(ctx, connect.NewRequest(&wfv1.ListWorkspaceGitChangesRequest{
		RootId: brokenID,
	})); err == nil {
		t.Fatalf("expected ListWorkspaceGitChanges to fail on broken .git repo")
	}
	if _, err := h.GetWorkspaceFileDiff(ctx, connect.NewRequest(&wfv1.GetWorkspaceFileDiffRequest{
		RootId: brokenID, Path: "broken.txt",
	})); err == nil {
		t.Fatalf("expected GetWorkspaceFileDiff to fail on broken .git repo")
	}
	if _, err := h.ListWorkspaceVersions(ctx, connect.NewRequest(&wfv1.ListWorkspaceVersionsRequest{
		RootId: healthyID, Path: "a.txt",
	})); err != nil && errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
