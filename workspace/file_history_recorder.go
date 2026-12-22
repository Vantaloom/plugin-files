package workspace

import (
	"context"

	"connectrpc.com/connect"

	sessionfilesv1 "vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1/session_filesv1connect"
)

// fileHistoryRecorder records tool writes in builtin.session-files' file history.
type fileHistoryRecorder struct {
	client session_filesv1connect.FileHistoryServiceClient
}

func (r fileHistoryRecorder) RecordFileWrite(ctx context.Context, req *sessionfilesv1.RecordFileWriteRequest) (*sessionfilesv1.RecordFileWriteResponse, error) {
	res, err := r.client.RecordFileWrite(ctx, connect.NewRequest(req))
	if err != nil {
		return nil, err
	}
	return res.Msg, nil
}
