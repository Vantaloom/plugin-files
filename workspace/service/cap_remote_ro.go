package service

import (
	"encoding/json"
	"errors"
	"strings"

	"connectrpc.com/connect"

	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
)

func remoteToolDescriptors(owner string) []*harnessv1.CapabilityToolDescriptor {
	ro := harnessv1.CapabilityRiskLevel_CAPABILITY_RISK_LEVEL_READ_ONLY
	rw := harnessv1.CapabilityRiskLevel_CAPABILITY_RISK_LEVEL_WORKSPACE_WRITE
	return []*harnessv1.CapabilityToolDescriptor{
		{
			Name:               "vantaloom_remote_read",
			Title:              "Read File on Authorized Remote Machine",
			Description:        "Read UTF-8 text (or inspect an image) from a file on an authorized remote machine (`machine`). Exposed on native-tool tracks when this conversation is granted access to remote machines; continue using your native Read tool for local files.",
			InputSchemaJson:    `{"type":"object","properties":{"machine":{"type":"string","description":"Authorized remote machine ID"},"path":{"type":"string","description":"File path on the remote machine (absolute or relative to its mounted workspace)"},"line":{"type":"integer","description":"Optional 1-based start line"},"limit":{"type":"integer","description":"Optional max line count (default 800)"}},"required":["machine","path"]}`,
			RiskLevel:          ro,
			ReadOnly:           true,
			ParallelSafe:       true,
			OwnerPluginId:      owner,
			CrossAgent:         true,
			AlwaysLoad:         true,
			RemoteMachinesOnly: true,
		},
		{
			Name:               "vantaloom_remote_search",
			Title:              "Search Files or Text on Authorized Remote Machine",
			Description:        "Search filenames (`mode: \"glob\"`) or file contents (`mode: \"grep\"`) inside an authorized remote machine's mounted workspace (`machine`). Safe in read-only / plan modes.",
			InputSchemaJson:    `{"type":"object","properties":{"machine":{"type":"string","description":"Authorized remote machine ID"},"mode":{"type":"string","enum":["glob","grep"],"description":"glob for filename matching or grep for regex/literal text search"},"pattern":{"type":"string","description":"Glob pattern (mode=glob) or regex/text pattern (mode=grep)"},"path":{"type":"string","description":"Optional subdirectory or file path"},"include":{"type":"string","description":"Optional filename glob filter when mode=grep"},"case_insensitive":{"type":"boolean"},"context_lines":{"type":"integer"},"max_results":{"type":"integer"}},"required":["machine","pattern"]}`,
			RiskLevel:          ro,
			ReadOnly:           true,
			ParallelSafe:       true,
			OwnerPluginId:      owner,
			CrossAgent:         true,
			AlwaysLoad:         true,
			RemoteMachinesOnly: true,
		},
		{
			Name:               "vantaloom_remote_write",
			Title:              "Write File on Authorized Remote Machine",
			Description:        "Create a new UTF-8 file or atomically overwrite an already-read file on an authorized remote machine (`machine`). Existing files must be read first via `vantaloom_remote_read`. Use your native Write tool for local files, or `vantaloom_transfer_file` for binary/large file copies.",
			InputSchemaJson:    `{"type":"object","properties":{"machine":{"type":"string","description":"Authorized remote machine ID"},"path":{"type":"string","description":"File path on the remote machine"},"content":{"type":"string","description":"Full file text content"}},"required":["machine","path","content"]}`,
			RiskLevel:          rw,
			OwnerPluginId:      owner,
			CrossAgent:         true,
			AlwaysLoad:         true,
			RemoteMachinesOnly: true,
		},
		{
			Name:               "vantaloom_remote_edit",
			Title:              "Edit File on Authorized Remote Machine",
			Description:        "Apply single or atomic multi-edit replacements to a previously read file (`vantaloom_remote_read`) on an authorized remote machine (`machine`). Use your native Edit tool for local files.",
			InputSchemaJson:    `{"type":"object","properties":{"machine":{"type":"string","description":"Authorized remote machine ID"},"path":{"type":"string","description":"File path on the remote machine"},"old_string":{"type":"string"},"new_string":{"type":"string"},"replace_all":{"type":"boolean"},"edits":{"type":"array","items":{"type":"object","properties":{"old_string":{"type":"string"},"new_string":{"type":"string"},"replace_all":{"type":"boolean"}},"required":["old_string","new_string"]}}},"required":["machine","path"]}`,
			RiskLevel:          rw,
			OwnerPluginId:      owner,
			CrossAgent:         true,
			AlwaysLoad:         true,
			RemoteMachinesOnly: true,
		},
	}
}

func requireRemoteMachineArg(msg *harnessv1.InvokeCapabilityToolRequest, rawArgs []byte, toolName, localHint string) error {
	var p struct {
		Machine string `json:"machine"`
	}
	_ = json.Unmarshal(rawArgs, &p)
	if strings.TrimSpace(msg.GetCallerNodeId()) == "" && (strings.TrimSpace(p.Machine) == "" || strings.EqualFold(strings.TrimSpace(p.Machine), "local")) {
		return errors.New(toolName + " requires an authorized remote machine ID (`machine`); " + localHint)
	}
	return nil
}

func (c *CapabilityHandler) execRemoteRead(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	if err := requireRemoteMachineArg(msg, rawArgs, "vantaloom_remote_read", "use your native file read tool for local files"); err != nil {
		return capErrResponse(err)
	}
	return c.execReadFile(msg, rawArgs, root, roots)
}

func (c *CapabilityHandler) execRemoteSearch(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	var p struct {
		Machine string `json:"machine"`
		Mode    string `json:"mode"`
		Pattern string `json:"pattern"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	if err := requireRemoteMachineArg(msg, rawArgs, "vantaloom_remote_search", "use your native search tool for local files"); err != nil {
		return capErrResponse(err)
	}
	mode := strings.ToLower(strings.TrimSpace(p.Mode))
	if mode == "" {
		if strings.ContainsAny(p.Pattern, "*?{") && !strings.Contains(p.Pattern, `\`) {
			mode = "glob"
		} else {
			mode = "grep"
		}
	}
	if mode == "glob" {
		return c.execGlob(msg, rawArgs, root, roots)
	}
	return c.execGrep(msg, rawArgs, root, roots)
}

func (c *CapabilityHandler) execRemoteWrite(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	if err := requireRemoteMachineArg(msg, rawArgs, "vantaloom_remote_write", "use your native file write tool for local files"); err != nil {
		return capErrResponse(err)
	}
	return c.execWriteFile(msg, rawArgs, root, roots)
}

func (c *CapabilityHandler) execRemoteEdit(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	if err := requireRemoteMachineArg(msg, rawArgs, "vantaloom_remote_edit", "use your native file edit tool for local files"); err != nil {
		return capErrResponse(err)
	}
	return c.execEditFile(msg, rawArgs, root, roots)
}
