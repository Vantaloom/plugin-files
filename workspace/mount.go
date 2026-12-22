// Binary `vantaloom-plugin-workspace-files` serves both `WorkspaceFilesService` and `HarnessCapabilityService`
// (`vantaloom_read_file`, `vantaloom_write_file`, `vantaloom_edit_file`, `vantaloom_glob`, `vantaloom_grep`).
package workspace

import (
	"context"
	"net/http"
	"os"
	"strings"
	"time"

	"connectrpc.com/connect"

	"vantaloom.dev/plugins/files/workspace/service"
	commonv1 "vantaloom.dev/proto/gen/vantaloom/common/v1"
	"vantaloom.dev/proto/gen/vantaloom/harness/v1/harnessv1connect"
	conversationsv1 "vantaloom.dev/proto/gen/vantaloom/plugins/conversations/v1"
	"vantaloom.dev/proto/gen/vantaloom/plugins/conversations/v1/conversationsv1connect"
	"vantaloom.dev/proto/gen/vantaloom/plugins/session_files/v1/session_filesv1connect"
	"vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1/workspace_filesv1connect"
	"vantaloom.dev/sdk/go/convlife"
	"vantaloom.dev/sdk/go/plugin"
	"vantaloom.dev/sdk/go/transport"
)

func defaultWorkspacePath() string {
	return strings.TrimSpace(os.Getenv("VTL_DEFAULT_WORKSPACE"))
}

// Mount starts builtin.workspace-files.
func Mount(env plugin.RuntimeEnv, scope *plugin.Scope, mux *http.ServeMux) error {
	svc := service.NewHandler(scope.Context(), defaultWorkspacePath())
	if err := svc.EnablePersistence(env.DataDir); err != nil {
		return err
	}
	if env.KernelURL != "" {
		svc.SetRequireTrustedRawCaller(true)
		svc.SetTopicPublisher(env.PublishTopic)
		svc.SetScratchpadResolver(scratchpadResolver{
			client: session_filesv1connect.NewSessionFilesServiceClient(env.CapabilityClient("session.files"), env.KernelURL),
		})
		// A deleted conversation's folder bindings go with it (service/conversation_forget.go).
		convs := conversationsv1connect.NewConversationsServiceClient(env.CapabilityClient("conversations"), env.KernelURL)
		svc.SetLocalConversationChecker(env.EffectiveNodeID(), func(ctx context.Context, convID string) bool {
			cCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			res, err := convs.GetConversation(cCtx, connect.NewRequest(&conversationsv1.GetConversationRequest{
				Target:         &commonv1.NodeTarget{NodeId: "local"},
				ConversationId: convID,
			}))
			return err == nil && res.Msg.GetConversation() != nil
		})
		go convlife.Follow(scope.Context(), "workspace-files", convs, svc.DropDeletedConversations, svc.ForgetConversation)
	}
	scope.Effect("workspace-files.close", svc.Close)

	wsPath, wsHandler := workspace_filesv1connect.NewWorkspaceFilesServiceHandler(svc, transport.DefaultHandlerOptions()...)
	mux.Handle(wsPath, wsHandler)

	capSvc := service.NewCapabilityHandler(svc)
	if env.KernelURL != "" {
		fh := fileHistoryRecorder{
			client: session_filesv1connect.NewFileHistoryServiceClient(env.CapabilityClient("session.file-history"), env.KernelURL),
		}
		svc.SetFileHistory(fh)
		capSvc.SetFileHistory(fh)
	}
	capPath, capHandler := harnessv1connect.NewHarnessCapabilityServiceHandler(capSvc, transport.DefaultHandlerOptions()...)
	mux.Handle(capPath, capHandler)
	return nil
}
