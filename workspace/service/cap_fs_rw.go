package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"connectrpc.com/connect"

	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
	"vantaloom.dev/proto/gen/vantaloom/harness/v1/harnessv1connect"
	"vantaloom.dev/sdk/go/harness"
	"vantaloom.dev/sdk/go/node"
)

const (
	defaultReadMaxLines = 800
	defaultReadMaxBytes = 64 * 1024
)

// CapabilityHandler implements `harnessv1connect.HarnessCapabilityServiceHandler` for `builtin.workspace-files`,
// providing the 5 canonical Devin-grade file/edit/search tools (`vantaloom_read_file`, `vantaloom_write_file`,
// `vantaloom_edit_file`, `vantaloom_glob`, `vantaloom_grep`) on an equal-rights footing with `.vtlx` market plugins.
type CapabilityHandler struct {
	harnessv1connect.UnimplementedHarnessCapabilityServiceHandler
	ws        *Handler
	editGuard *harness.EditGuard
	history   FileHistoryRecorder
}

func NewCapabilityHandler(ws *Handler) *CapabilityHandler {
	eg := harness.NewEditGuard()
	if ws != nil && ws.editGuard != nil {
		eg = ws.editGuard
	}
	return &CapabilityHandler{
		ws:        ws,
		editGuard: eg,
	}
}

func (c *CapabilityHandler) resolveRoots(ctx context.Context, originNode, convID, explicitRoot string, explicitRoots []string) (string, []string, error) {
	return resolveWorkspaceRoots(ctx, c.ws, originNode, convID, explicitRoot, explicitRoots)
}

func isLexicalPathWithinRoot(absPath, rootAbs string) bool {
	cleanTarget := filepath.Clean(absPath)
	cleanRoot := filepath.Clean(rootAbs)
	if runtime.GOOS == "windows" {
		cleanTarget = strings.ToLower(cleanTarget)
		cleanRoot = strings.ToLower(cleanRoot)
	}
	if cleanTarget == cleanRoot {
		return true
	}
	prefix := strings.TrimRight(cleanRoot, `/\`) + string(filepath.Separator)
	return strings.HasPrefix(cleanTarget, prefix)
}

func evalExistingAncestorPath(p string) string {
	cur := filepath.Clean(p)
	var tail []string
	for {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			out := resolved
			for i := len(tail) - 1; i >= 0; i-- {
				out = filepath.Join(out, tail[i])
			}
			return filepath.Clean(out)
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return filepath.Clean(p)
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

// IsPathWithinRoot strictly checks directory boundary separators (including drive roots like `C:\`, `/`,
// and macOS canonical `/var` -> `/private/var` / `/tmp` -> `/private/tmp` symlinks),
// ensuring `/workspace/foo-bar` NEVER falsely matches `/workspace/foo`.
func IsPathWithinRoot(absPath, rootAbs string) bool {
	if strings.TrimSpace(absPath) == "" || strings.TrimSpace(rootAbs) == "" {
		return false
	}
	if isLexicalPathWithinRoot(absPath, rootAbs) {
		return true
	}
	canonRoot, rErr := filepath.EvalSymlinks(filepath.Clean(rootAbs))
	if rErr != nil {
		return false
	}
	return isLexicalPathWithinRoot(evalExistingAncestorPath(absPath), canonRoot)
}

func (c *CapabilityHandler) notifyRootDirty(absPath string) {
	if c.ws != nil {
		c.ws.notifyPathDirty(absPath)
	}
}

func (c *CapabilityHandler) DescribeCapabilities(
	_ context.Context,
	_ *connect.Request[harnessv1.DescribeCapabilitiesRequest],
) (*connect.Response[harnessv1.DescribeCapabilitiesResponse], error) {
	const owner = "builtin.workspace-files"
	ro := harnessv1.CapabilityRiskLevel_CAPABILITY_RISK_LEVEL_READ_ONLY
	rw := harnessv1.CapabilityRiskLevel_CAPABILITY_RISK_LEVEL_WORKSPACE_WRITE
	return connect.NewResponse(&harnessv1.DescribeCapabilitiesResponse{
		PluginId:      owner,
		PluginVersion: "3.2.0",
		Tools: append([]*harnessv1.CapabilityToolDescriptor{
			{
				Name: "vantaloom_read_file", Title: "Read Workspace File", RiskLevel: ro, ReadOnly: true, ParallelSafe: true, OwnerPluginId: owner,
				Description:     "Read UTF-8 text from a file in the workspace (records read-before-edit stamp; defaults to 800 lines per read). Pass optional `machine` to target an authorized remote machine. Do NOT use shell `cat`/`head`/`tail`.",
				InputSchemaJson: `{"type":"object","properties":{"path":{"type":"string","description":"File path (absolute or workspace-relative)"},"line":{"type":"integer","description":"Optional 1-based start line"},"limit":{"type":"integer","description":"Optional max line count (default 800)"},"machine":{"type":"string","description":"Optional authorized remote machine ID (omit for this session's machine)"}},"required":["path"]}`,
			},
			{
				Name: "vantaloom_write_file", Title: "Write Workspace File", RiskLevel: rw, OwnerPluginId: owner,
				Description:     "Create a new file or overwrite an already-read file atomically. Existing files must be read first via `vantaloom_read_file`. Pass optional `machine` to target an authorized remote machine.",
				InputSchemaJson: `{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"},"machine":{"type":"string","description":"Optional authorized remote machine ID"}},"required":["path","content"]}`,
			},
			{
				Name: "vantaloom_edit_file", Title: "Edit Workspace File", RiskLevel: rw, OwnerPluginId: owner,
				Description:     "Apply single or atomic multi-edit replacements to a previously read file (with 5-tier whitespace/Unicode/escape tolerance). Fails safely with `stale_read` if modified externally. Pass optional `machine` to target an authorized remote machine.",
				InputSchemaJson: `{"type":"object","properties":{"path":{"type":"string"},"old_string":{"type":"string"},"new_string":{"type":"string"},"replace_all":{"type":"boolean"},"edits":{"type":"array","items":{"type":"object","properties":{"old_string":{"type":"string"},"new_string":{"type":"string"},"replace_all":{"type":"boolean"}},"required":["old_string","new_string"]}},"machine":{"type":"string","description":"Optional authorized remote machine ID"}},"required":["path"]}`,
			},
			{
				Name: "vantaloom_glob", Title: "Find Files by Pattern", RiskLevel: ro, ReadOnly: true, ParallelSafe: true, OwnerPluginId: owner,
				Description:     "Fast `.gitignore`-aware workspace file path matcher supporting `**` and `{a,b}` patterns, sorted by most recent modification time. Pass optional `machine` to target an authorized remote machine.",
				InputSchemaJson: `{"type":"object","properties":{"pattern":{"type":"string","description":"Glob pattern (e.g. '**/*.go', 'src/**/*.{ts,tsx}', 'handler*.ts')"},"dir":{"type":"string","description":"Optional subdirectory"},"machine":{"type":"string","description":"Optional authorized remote machine ID"}},"required":["pattern"]}`,
			},
			{
				Name: "vantaloom_grep", Title: "Search Text in Workspace", RiskLevel: ro, ReadOnly: true, ParallelSafe: true, OwnerPluginId: owner,
				Description:     "`.gitignore`-aware regex or literal content search across workspace text files with 1-based line numbers, optional file glob `include`, `case_insensitive`, and `context_lines`. Pass optional `machine` to target an authorized remote machine. Do NOT shell out to `grep`/`rg`.",
				InputSchemaJson: `{"type":"object","properties":{"pattern":{"type":"string"},"path":{"type":"string"},"include":{"type":"string","description":"Optional filename glob filter, e.g. '*.go' or '*.{ts,tsx}'"},"case_insensitive":{"type":"boolean"},"context_lines":{"type":"integer","description":"Optional surrounding lines of context (0-5)"},"max_results":{"type":"integer"},"machine":{"type":"string","description":"Optional authorized remote machine ID"}},"required":["pattern"]}`,
			},
		}, remoteToolDescriptors(owner)...),
	}), nil
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func countEffectiveLines(lf string) int {
	if lf == "" {
		return 0
	}
	n := strings.Count(lf, "\n") + 1
	if strings.HasSuffix(lf, "\n") && n > 0 {
		n--
	}
	return n
}

func capErrResponse(err error) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: err.Error(),
		IsError:     true,
	}), nil
}

func (c *CapabilityHandler) InvokeCapabilityTool(
	ctx context.Context,
	req *connect.Request[harnessv1.InvokeCapabilityToolRequest],
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	msg := req.Msg
	toolName := msg.GetToolName()
	switch toolName {
	case "vantaloom_read_file", "vantaloom_write_file", "vantaloom_edit_file", "vantaloom_glob", "vantaloom_grep",
		"vantaloom_remote_read", "vantaloom_remote_search", "vantaloom_remote_write", "vantaloom_remote_edit":
	default:
		return capErrResponse(fmt.Errorf("workspace-files: unknown tool %s", toolName))
	}

	originNode := strings.TrimSpace(req.Header().Get(node.HeaderOriginNode))
	if originNode == "" {
		originNode = strings.TrimSpace(msg.GetCallerNodeId())
	}
	root, roots, err := c.resolveRoots(ctx, originNode, msg.GetConversationId(), msg.GetWorkspaceRoot(), msg.GetWorkspaceRoots())
	if err != nil {
		return capErrResponse(err)
	}
	rawArgs := []byte(msg.GetArgumentsJson())
	if len(bytes.TrimSpace(rawArgs)) == 0 {
		rawArgs = []byte(`{}`)
	}

	switch toolName {
	case "vantaloom_read_file":
		return c.execReadFile(msg, rawArgs, root, roots)
	case "vantaloom_write_file":
		return c.execWriteFile(msg, rawArgs, root, roots)
	case "vantaloom_edit_file":
		return c.execEditFile(msg, rawArgs, root, roots)
	case "vantaloom_glob":
		return c.execGlob(msg, rawArgs, root, roots)
	case "vantaloom_grep":
		return c.execGrep(msg, rawArgs, root, roots)
	case "vantaloom_remote_read":
		return c.execRemoteRead(msg, rawArgs, root, roots)
	case "vantaloom_remote_search":
		return c.execRemoteSearch(msg, rawArgs, root, roots)
	case "vantaloom_remote_write":
		return c.execRemoteWrite(msg, rawArgs, root, roots)
	case "vantaloom_remote_edit":
		return c.execRemoteEdit(msg, rawArgs, root, roots)
	default:
		return capErrResponse(fmt.Errorf("workspace-files: unknown tool %s", toolName))
	}
}

func (c *CapabilityHandler) execReadFile(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	var p struct {
		Path      string `json:"path"`
		FilePath  string `json:"file_path"`
		Line      *int   `json:"line,omitempty"`
		StartLine *int   `json:"start_line,omitempty"`
		Offset    *int   `json:"offset,omitempty"`
		Limit     *int   `json:"limit,omitempty"`
		EndLine   *int   `json:"end_line,omitempty"`
		Raw       bool   `json:"raw,omitempty"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	targetPath := firstNonEmptyStr(p.Path, p.FilePath)
	abs, err := resolveReadablePath(targetPath, root, roots, msg.GetReadableDirs())
	if err != nil {
		return capErrResponse(err)
	}
	rawBytes, err := os.ReadFile(abs)
	if err != nil {
		return capErrResponse(err)
	}
	// Always stamp full disk bytes BEFORE image/binary early returns so reading an existing image/binary or bounded window satisfies EditGuard!
	c.editGuard.RecordStamp(msg.GetConversationId(), abs, rawBytes)
	if mt, ok := sniffReadableImage(rawBytes); ok {
		res, err := readImageResult(abs, mt, rawBytes)
		if err != nil {
			return capErrResponse(err)
		}
		return connect.NewResponse(res), nil
	}
	probeLen := min(len(rawBytes), 8192)
	if bytes.IndexByte(rawBytes[:probeLen], 0) >= 0 {
		return capErrResponse(fmt.Errorf("%s appears to be a binary file (%d bytes); cannot read as UTF-8 text", filepath.Base(abs), len(rawBytes)))
	}
	fullLF := harness.NormalizeLF(rawBytes)
	if p.Raw {
		return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
			ContentText: fullLF,
			Locations:   []*harnessv1.CapabilityToolLocation{{Path: abs, Line: 1}},
		}), nil
	}

	linePtr := p.Line
	if linePtr == nil {
		linePtr = p.StartLine
	}
	if linePtr == nil {
		linePtr = p.Offset
	}
	limitPtr := p.Limit
	if limitPtr == nil && p.EndLine != nil {
		start := 1
		if linePtr != nil && *linePtr > 0 {
			start = *linePtr
		}
		if *p.EndLine >= start {
			computed := *p.EndLine - start + 1
			limitPtr = &computed
		}
	}

	totalLines := countEffectiveLines(fullLF)
	startL := 1
	if linePtr != nil && *linePtr > 0 {
		startL = *linePtr
	}
	partialWindow := false
	if limitPtr == nil && (totalLines > defaultReadMaxLines || len(fullLF) > defaultReadMaxBytes) {
		defLim := defaultReadMaxLines
		limitPtr = &defLim
		partialWindow = true
	} else if linePtr != nil || limitPtr != nil {
		partialWindow = true
	}

	sliced := harness.SliceLines(fullLF, linePtr, limitPtr)
	if len(sliced) > defaultReadMaxBytes {
		sliced = sliced[:defaultReadMaxBytes] + "\n... [truncated at 64 KiB; pass smaller `limit` to inspect specific line ranges]"
		partialWindow = true
	}
	shownLines := countEffectiveLines(sliced)
	endL := startL
	if shownLines > 0 {
		endL = min(totalLines, startL+shownLines-1)
	}
	if partialWindow && totalLines > shownLines {
		sliced = fmt.Sprintf("[Showing lines %d-%d of %d — call vantaloom_read_file with line & limit to read more]\n%s", startL, endL, totalLines, sliced)
	}

	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: sliced,
		Locations:   []*harnessv1.CapabilityToolLocation{{Path: abs, Line: int32(startL)}},
	}), nil
}

func (c *CapabilityHandler) execWriteFile(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	if msg.GetReadOnlyMount() {
		return capErrResponse(errors.New("workspace-files: target workspace mount is read-only"))
	}
	var p struct {
		Path     string `json:"path"`
		FilePath string `json:"file_path"`
		Content  string `json:"content"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	abs, err := harness.ResolveSafePath(firstNonEmptyStr(p.Path, p.FilePath), root, roots)
	if err != nil {
		return capErrResponse(err)
	}
	prior, err := readPriorState(abs)
	if err != nil {
		return capErrResponse(err)
	}
	diff, line, err := c.editGuard.WriteFile(msg.GetConversationId(), abs, p.Content, true)
	if err != nil {
		return capErrResponse(err)
	}
	c.notifyRootDirty(abs)
	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: fmt.Sprintf("wrote %d bytes to %s", len(diff.NewText), abs),
		Diff:        &harnessv1.CapabilityToolDiff{Path: diff.Path, OldText: diff.OldText, NewText: diff.NewText},
		Locations:   []*harnessv1.CapabilityToolLocation{{Path: abs, Line: int32(line)}},
		Changes:     c.recordWrite(msg, abs, prior),
	}), nil
}

func (c *CapabilityHandler) execEditFile(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	if msg.GetReadOnlyMount() {
		return capErrResponse(errors.New("workspace-files: target workspace mount is read-only"))
	}
	var p struct {
		Path       string                  `json:"path"`
		FilePath   string                  `json:"file_path"`
		OldString  string                  `json:"old_string"`
		OldStr     string                  `json:"old_str"`
		NewString  string                  `json:"new_string"`
		NewStr     string                  `json:"new_str"`
		ReplaceAll bool                    `json:"replace_all"`
		Edits      []harness.EditOperation `json:"edits"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	ops := p.Edits
	if len(ops) == 0 {
		oldS := p.OldString
		if oldS == "" {
			oldS = p.OldStr
		}
		newS := p.NewString
		if newS == "" && p.NewStr != "" {
			newS = p.NewStr
		}
		ops = []harness.EditOperation{{OldString: oldS, NewString: newS, ReplaceAll: p.ReplaceAll}}
	}
	abs, err := harness.ResolveSafePath(firstNonEmptyStr(p.Path, p.FilePath), root, roots)
	if err != nil {
		return capErrResponse(err)
	}
	prior, err := readPriorState(abs)
	if err != nil {
		return capErrResponse(err)
	}
	diff, line, err := c.editGuard.ApplyEdits(msg.GetConversationId(), abs, ops)
	if err != nil {
		return capErrResponse(err)
	}
	c.notifyRootDirty(abs)
	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: fmt.Sprintf("applied %d edit(s) to %s (first change at line %d)", len(ops), abs, line),
		Diff:        &harnessv1.CapabilityToolDiff{Path: diff.Path, OldText: diff.OldText, NewText: diff.NewText},
		Locations:   []*harnessv1.CapabilityToolLocation{{Path: abs, Line: int32(line)}},
		Changes:     c.recordWrite(msg, abs, prior),
	}), nil
}
