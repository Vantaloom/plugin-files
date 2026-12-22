package workspace

import (
	"context"

	"connectrpc.com/connect"

	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	sessionfilesv1 "vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1/session_filesv1connect"
)

// scratchpadResolver asks builtin.session-files for a conversation's scratchpad folder.
type scratchpadResolver struct {
	client session_filesv1connect.SessionFilesServiceClient
}

func (r scratchpadResolver) ResolveScratchpad(ctx context.Context, conversationID string) (string, error) {
	res, err := r.client.ResolveSession(ctx, connect.NewRequest(&sessionfilesv1.ResolveSessionRequest{
		Meta:           &commonv1.CommandMeta{TargetNodeId: "local"},
		ConversationId: conversationID,
	}))
	if err != nil {
		return "", err
	}
	return res.Msg.GetPaths().GetScratchpad(), nil
}
