package service

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
)

func TestAgentNativeRootsLifecycleReadOnlyPersistenceAndSafeForget(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	userWorkDir := filepath.Join(t.TempDir(), "my-repo")
	if err := os.MkdirAll(userWorkDir, 0o755); err != nil {
		t.Fatal(err)
	}
	officialBrainParent := filepath.Join(t.TempDir(), ".gemini", "antigravity-cli", "brain")
	officialBrainDir := filepath.Join(officialBrainParent, "agy-sess-1")

	h := NewHandler(ctx, "")
	defer h.Close()
	if err := h.EnablePersistence(dataDir); err != nil {
		t.Fatal(err)
	}

	var publishedTopics []string
	h.SetTopicPublisher(func(_ context.Context, topic string, _ any) error {
		publishedTopics = append(publishedTopics, topic)
		return nil
	})

	if _, err := h.SyncWorkspaceRoots(ctx, connect.NewRequest(&wfv1.SyncWorkspaceRootsRequest{
		ConversationId: "conv-a",
		Paths:          []string{userWorkDir},
	})); err != nil {
		t.Fatal(err)
	}

	// 1. Lazy directory not yet created by agent: recorded without failing, omitted from visible roots.
	setRes, err := h.SetConversationAgentRoots(ctx, connect.NewRequest(&wfv1.SetConversationAgentRootsRequest{
		ConversationId: "conv-a",
		Roots: []*wfv1.AgentNativeRootSpec{{
			Path:     officialBrainDir,
			Label:    "Antigravity · brain",
			ReadOnly: true,
		}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(setRes.Msg.GetRoots()) != 1 {
		t.Fatalf("expected only user root before brain dir exists, got %d", len(setRes.Msg.GetRoots()))
	}

	// 2. Agent writes task.md inside brain/<id> -> root becomes visible, scoped strictly to conv-a.
	if err := os.MkdirAll(officialBrainDir, 0o700); err != nil {
		t.Fatal(err)
	}
	taskPath := filepath.Join(officialBrainDir, "task.md")
	if err := os.WriteFile(taskPath, []byte("# Task\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	setRes2, err := h.SetConversationAgentRoots(ctx, connect.NewRequest(&wfv1.SetConversationAgentRootsRequest{
		ConversationId: "conv-a",
		Roots: []*wfv1.AgentNativeRootSpec{{
			Path:     officialBrainDir,
			Label:    "Antigravity · brain",
			ReadOnly: true,
		}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(setRes2.Msg.GetRoots()) != 2 {
		t.Fatalf("expected 2 roots (user + agent), got %d", len(setRes2.Msg.GetRoots()))
	}
	agRoot := setRes2.Msg.GetRoots()[1]
	if !agRoot.GetAgentNative() || !agRoot.GetReadOnly() || agRoot.GetName() != "Antigravity · brain" {
		t.Fatalf("unexpected agent root proto: %+v", agRoot)
	}
	if len(publishedTopics) == 0 || publishedTopics[len(publishedTopics)-1] != TopicWorkspaceRootsChanged {
		t.Fatalf("expected %s topic publish, got %v", TopicWorkspaceRootsChanged, publishedTopics)
	}

	// Other conversations must never see conv-a's agent native directory.
	otherRes, err := h.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{
		ConversationId: "conv-b",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(otherRes.Msg.GetRoots()) != 0 {
		t.Fatalf("expected 0 roots for conv-b, got %+v", otherRes.Msg.GetRoots())
	}

	// 3. Read-only agent root rejects mutations.
	_, wErr := h.WriteWorkspaceFile(ctx, connect.NewRequest(&wfv1.WriteWorkspaceFileRequest{
		RootId: agRoot.GetId(),
		Path:   "task.md",
		Text:   "mutated",
	}))
	if connect.CodeOf(wErr) != connect.CodePermissionDenied {
		t.Fatalf("expected CodePermissionDenied writing read-only agent root, got %v", wErr)
	}
	_, rmErr := h.RemoveWorkspaceEntries(ctx, connect.NewRequest(&wfv1.RemoveWorkspaceEntriesRequest{
		RootId: agRoot.GetId(),
		Paths:  []string{"task.md"},
	}))
	if connect.CodeOf(rmErr) != connect.CodePermissionDenied {
		t.Fatalf("expected CodePermissionDenied deleting in read-only agent root, got %v", rmErr)
	}

	// 4. Persistence across Handler restart without polluting global RootPaths.
	h2 := NewHandler(ctx, "")
	defer h2.Close()
	if err := h2.EnablePersistence(dataDir); err != nil {
		t.Fatal(err)
	}
	globalRes, err := h2.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range globalRes.Msg.GetRoots() {
		if r.GetAgentNative() {
			t.Fatalf("agent native root leaked into global roots list: %+v", r)
		}
	}
	convARes, err := h2.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{
		ConversationId: "conv-a",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(convARes.Msg.GetRoots()) != 2 || !convARes.Msg.GetRoots()[1].GetAgentNative() {
		t.Fatalf("expected persisted agent native root on conv-a after restart, got %+v", convARes.Msg.GetRoots())
	}

	// 5. Deleting the conversation drops the root binding and NEVER deletes official-track native files on disk.
	h2.ForgetConversation(ctx, "conv-a")
	afterForget, err := h2.ListWorkspaceRoots(ctx, connect.NewRequest(&wfv1.ListWorkspaceRootsRequest{
		ConversationId: "conv-a",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if len(afterForget.Msg.GetRoots()) != 0 {
		t.Fatalf("expected 0 roots after ForgetConversation, got %+v", afterForget.Msg.GetRoots())
	}
	if data, err := os.ReadFile(taskPath); err != nil || string(data) != "# Task\n" {
		t.Fatalf("official-track native file was damaged or deleted: err=%v data=%q", err, string(data))
	}
}
