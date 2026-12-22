package service

import (
	"context"
	"errors"
	"io/fs"
	"log"
	"os"
	"strings"
	"time"

	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
	sessionfilesv1 "vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1"
	"vantaloom.dev/sdk/go/node"
)

// FileHistoryRecorder records a tool's file write in the conversation's file history (builtin.session-files).
type FileHistoryRecorder interface {
	RecordFileWrite(ctx context.Context, req *sessionfilesv1.RecordFileWriteRequest) (*sessionfilesv1.RecordFileWriteResponse, error)
}

// SetFileHistory wires the recorder (nil when running without the kernel, e.g. in tests).
func (c *CapabilityHandler) SetFileHistory(r FileHistoryRecorder) {
	c.history = r
	if c.ws != nil {
		c.ws.SetFileHistory(r)
	}
}

// priorState is a file's raw bytes before a tool writes it (exact bytes, CRLF kept) and whether it existed.
type priorState struct {
	data    []byte
	existed bool
}

func readPriorState(abs string) (priorState, error) {
	data, err := os.ReadFile(abs)
	if errors.Is(err, fs.ErrNotExist) {
		return priorState{}, nil
	}
	if err != nil {
		return priorState{}, err
	}
	return priorState{data: data, existed: true}, nil
}

// recordWrite puts a finished write into the file history and returns the real change for the tool result. The
// write itself already happened: a history failure is logged and the result simply carries no change (the flow then
// shows the diff built from the tool's arguments), it does not turn a successful write into an error.
func (c *CapabilityHandler) recordWrite(msg *harnessv1.InvokeCapabilityToolRequest, abs string, prior priorState) []*harnessv1.CapabilityToolFileChange {
	if c.history == nil || msg.GetConversationId() == "" {
		return nil
	}
	after, err := os.ReadFile(abs)
	afterExists := err == nil
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("[workspace-files] file history: read %s after write: %v", abs, err)
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	historyNode := "local"
	if caller := strings.TrimSpace(msg.GetCallerNodeId()); caller != "" {
		historyNode = caller
		ctx = node.WithTargetNode(ctx, caller)
	}
	targetFileNode := strings.TrimSpace(msg.GetTargetNodeId())
	res, err := c.history.RecordFileWrite(ctx, &sessionfilesv1.RecordFileWriteRequest{
		Meta:             &commonv1.CommandMeta{TargetNodeId: historyNode},
		ConversationId:   msg.GetConversationId(),
		ToolCallId:       msg.GetToolCallId(),
		ToolName:         msg.GetToolName(),
		Path:             abs,
		BeforeExists:     prior.existed,
		Before:           prior.data,
		AfterExists:      afterExists,
		After:            after,
		RoundId:          msg.GetRoundId(),
		TargetFileNodeId: targetFileNode,
	})
	if err != nil {
		log.Printf("[workspace-files] file history: record %s: %v", abs, err)
		return nil
	}
	ch := res.GetChange()
	return []*harnessv1.CapabilityToolFileChange{{
		Path: ch.GetPath(), Kind: ch.GetKind(), UnifiedDiff: ch.GetUnifiedDiff(),
		Additions: ch.GetAdditions(), Deletions: ch.GetDeletions(), MutationId: res.GetMutationId(),
		NodeId: ch.GetNodeId(),
	}}
}
