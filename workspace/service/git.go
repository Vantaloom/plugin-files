// Package service implements `WorkspaceFilesService` with strict root-jail security,
// `\n` normalization, zero-decode image dimension header sniffing, Git versions/diffs, and streaming tree updates.
package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/arena"
	"vantaloom.dev/sdk/go/fsutil"
	"vantaloom.dev/sdk/go/proc"
)

var (
	ErrInvalidGitRef       = errors.New("workspace-files: invalid or unsafe git revision")
	ErrGitRevisionNotFound = errors.New("workspace-files: git commit revision not found")
)

type gitCommandError struct {
	args   []string
	stderr string
	cause  error
}

func (e *gitCommandError) Error() string {
	if e.stderr != "" {
		return fmt.Sprintf("git %v: %v (%s)", e.args, e.cause, e.stderr)
	}
	return fmt.Sprintf("git %v: %v", e.args, e.cause)
}

func (e *gitCommandError) Unwrap() error { return e.cause }

func gitErrToConnectCode(err error) connect.Code {
	switch {
	case err == nil:
		return connect.CodeInternal
	case errors.Is(err, ErrInvalidGitRef):
		return connect.CodeInvalidArgument
	case errors.Is(err, ErrGitRevisionNotFound):
		return connect.CodeNotFound
	case errors.Is(err, context.Canceled):
		return connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		return connect.CodeDeadlineExceeded
	case errors.Is(err, os.ErrPermission) || os.IsPermission(err):
		return connect.CodePermissionDenied
	}
	var gErr *gitCommandError
	if errors.As(err, &gErr) {
		low := strings.ToLower(gErr.stderr)
		for _, marker := range []string{"invalid object name", "bad object", "not a valid object name", "unknown revision"} {
			if strings.Contains(low, marker) {
				return connect.CodeNotFound
			}
		}
	}
	return connect.CodeInternal
}

func runGitReadOnly(ctx context.Context, repoDir string, args ...string) ([]byte, error) {
	runCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	var stdout, stderr bytes.Buffer
	fullArgs := append([]string{"-c", "core.quotepath=false"}, args...)
	mp, err := proc.Start(runCtx, proc.Spec{
		Path:   "git",
		Args:   fullArgs,
		Dir:    repoDir,
		Env:    append(os.Environ(), "GIT_OPTIONAL_LOCKS=0", "LC_ALL=C"),
		Stdout: &stdout,
		Stderr: &stderr,
	})
	if err != nil {
		if runCtx.Err() != nil {
			return nil, runCtx.Err()
		}
		return nil, &gitCommandError{args: args, stderr: strings.TrimSpace(stderr.String()), cause: err}
	}
	if wErr := mp.Wait(); wErr != nil {
		if runCtx.Err() != nil {
			return nil, runCtx.Err()
		}
		return nil, &gitCommandError{args: args, stderr: strings.TrimSpace(stderr.String()), cause: wErr}
	}
	return stdout.Bytes(), nil
}

func isSafeGitRef(ref string) bool {
	if len(ref) == 0 || len(ref) > 128 || strings.HasPrefix(ref, "-") {
		return false
	}
	for i := 0; i < len(ref); i++ {
		ch := ref[i]
		if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '/' || ch == '.' || ch == '~' || ch == '^' {
			continue
		}
		return false
	}
	return true
}

func hasGitRepo(rootPath string) (bool, error) {
	if rootPath == "" {
		return false, nil
	}
	_, err := os.Lstat(filepath.Join(rootPath, ".git"))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func isGitUnbornErr(err error) bool {
	var gErr *gitCommandError
	return errors.As(err, &gErr) && strings.Contains(strings.ToLower(gErr.stderr), "does not have any commits yet")
}

func isGitPathMissingInCommitErr(err error) bool {
	var gErr *gitCommandError
	if !errors.As(err, &gErr) {
		return false
	}
	low := strings.ToLower(gErr.stderr)
	return strings.Contains(low, "does not exist in") || strings.Contains(low, "exists on disk, but not in")
}

func repoHasHeadCommit(ctx context.Context, rootPath string) (bool, error) {
	if _, err := runGitReadOnly(ctx, rootPath, "rev-parse", "--verify", "--quiet", "HEAD"); err == nil {
		return true, nil
	}
	// Verify repo itself is healthy and HEAD is simply an unborn branch (`git status` succeeds on unborn repos).
	if _, stErr := runGitReadOnly(ctx, rootPath, "status", "--porcelain=v1"); stErr != nil {
		return false, stErr
	}
	return false, nil
}

func readGitBlob(ctx context.Context, rootPath string, relPath string, commitSHA string) ([]byte, bool, error) {
	if !isSafeGitRef(commitSHA) {
		return nil, false, ErrInvalidGitRef
	}
	hasGit, err := hasGitRepo(rootPath)
	if err != nil {
		return nil, false, err
	}
	if !hasGit {
		return nil, false, fmt.Errorf("workspace-files: root %s is not a git repository", rootPath)
	}
	out, err := runGitReadOnly(ctx, rootPath, "show", commitSHA+":"+relPath)
	if err != nil {
		// Verify whether `commitSHA` itself is a valid commit in a healthy repo (meaning only `relPath` was absent at that commit).
		if _, cErr := runGitReadOnly(ctx, rootPath, "cat-file", "-e", commitSHA+"^{commit}"); cErr == nil && isGitPathMissingInCommitErr(err) {
			return nil, false, nil
		}
		if _, gdErr := runGitReadOnly(ctx, rootPath, "rev-parse", "--git-dir"); gdErr == nil {
			return nil, false, fmt.Errorf("%w: %s", ErrGitRevisionNotFound, commitSHA)
		}
		return nil, false, err
	}
	return out, true, nil
}

func listGitFileVersions(ctx context.Context, rootPath string, relPath string) ([]*wfv1.WorkspaceFileVersion, error) {
	var out []*wfv1.WorkspaceFileVersion
	absFile := filepath.Join(rootPath, filepath.FromSlash(relPath))
	st, statErr := os.Stat(absFile)
	if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
		return nil, statErr
	}
	hasGit, gErr := hasGitRepo(rootPath)
	if gErr != nil {
		return nil, gErr
	}

	if statErr == nil && !st.IsDir() {
		msg := "和最新提交一样"
		if hasGit {
			porcelain, pErr := runGitReadOnly(ctx, rootPath, "status", "--porcelain=v1", "--", relPath)
			if pErr != nil {
				return nil, pErr
			}
			if len(bytes.TrimSpace(porcelain)) > 0 {
				msg = "没提交的改动"
			}
		} else {
			msg = "工作区当前内容"
		}
		out = append(out, &wfv1.WorkspaceFileVersion{
			Id:       "working",
			Kind:     wfv1.WorkspaceVersionKind_WORKSPACE_VERSION_KIND_WORKING,
			AtUnixMs: st.ModTime().UnixMilli(),
			Message:  msg,
		})
	}

	if !hasGit {
		return out, nil
	}

	// Format: %H\x00%h\x00%ct\x00%an\x00%s\x00
	raw, err := runGitReadOnly(ctx, rootPath, "log", "-n", "60", "--follow", "--format=%H%x00%h%x00%ct%x00%an%x00%s", "-z", "--", relPath)
	if err != nil {
		if isGitUnbornErr(err) {
			return out, nil
		}
		return nil, err
	}
	if len(raw) == 0 {
		return out, nil
	}

	fields := bytes.Split(raw, []byte{0})
	for i := 0; i+4 < len(fields); i += 5 {
		sha := strings.TrimSpace(string(fields[i]))
		if sha == "" {
			continue
		}
		shortID := string(fields[i+1])
		sec, _ := strconv.ParseInt(string(fields[i+2]), 10, 64)
		author := string(fields[i+3])
		subject, _ := arena.NormalizeLF(string(fields[i+4]))
		out = append(out, &wfv1.WorkspaceFileVersion{
			Id:       sha,
			Kind:     wfv1.WorkspaceVersionKind_WORKSPACE_VERSION_KIND_COMMIT,
			AtUnixMs: sec * 1000,
			Message:  subject,
			Author:   author,
			ShortId:  shortID,
		})
	}
	return out, nil
}

func resolveMergeBase(ctx context.Context, rootPath string) string {
	candidates := []string{"origin/main", "origin/master", "main", "master"}
	for _, cand := range candidates {
		out, err := runGitReadOnly(ctx, rootPath, "merge-base", "HEAD", cand)
		if err == nil {
			mb := strings.TrimSpace(string(out))
			if mb != "" && isSafeGitRef(mb) {
				return mb
			}
		}
	}
	return "HEAD"
}

func collectGitChanges(ctx context.Context, rootPath string, scope wfv1.WorkspaceChangeScope) ([]*wfv1.WorkspaceFileChange, error) {
	hasGit, err := hasGitRepo(rootPath)
	if err != nil {
		return nil, err
	}
	if !hasGit {
		return nil, nil
	}

	hasHead, err := repoHasHeadCommit(ctx, rootPath)
	if err != nil {
		return nil, err
	}

	byPath := make(map[string]*wfv1.WorkspaceFileChange)

	// 1. If scope == BRANCH, start with committed diff between merge-base and HEAD
	baseRef := "HEAD"
	if hasHead && scope == wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_BRANCH {
		baseRef = resolveMergeBase(ctx, rootPath)
	}

	if hasHead && baseRef != "HEAD" {
		nsOut, nsErr := runGitReadOnly(ctx, rootPath, "diff", "--name-status", "-z", baseRef, "HEAD")
		if nsErr != nil {
			return nil, nsErr
		}
		parseNameStatusZ(nsOut, byPath)
	}

	// 2. Overlay working-tree + index status (`git status --porcelain=v1 -z -uall`)
	stOut, stErr := runGitReadOnly(ctx, rootPath, "status", "--porcelain=v1", "-z", "-uall")
	if stErr != nil {
		return nil, stErr
	}
	tokens := bytes.Split(stOut, []byte{0})
	for i := 0; i < len(tokens); i++ {
		tok := tokens[i]
		if len(tok) < 4 {
			continue
		}
		xy := string(tok[:2])
		p := strings.ReplaceAll(string(tok[3:]), `\`, "/")
		var oldP string
		status := wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_MODIFIED
		switch {
		case xy == "??" || strings.ContainsRune(xy, 'A'):
			status = wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_ADDED
		case strings.ContainsRune(xy, 'D'):
			status = wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_DELETED
		case strings.ContainsRune(xy, 'R'):
			status = wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_RENAMED
			if i+1 < len(tokens) {
				oldP = strings.ReplaceAll(string(tokens[i+1]), `\`, "/")
				i++
			}
		}
		ch := &wfv1.WorkspaceFileChange{
			Path:    p,
			Status:  status,
			OldPath: oldP,
		}
		// For untracked text files (`??`), count lines quickly if <= 256 KiB
		if xy == "??" {
			if data, rErr := os.ReadFile(filepath.Join(rootPath, filepath.FromSlash(p))); rErr == nil && len(data) <= 256*1024 && !fsutil.LikelyBinary(data) {
				_, lines := arena.NormalizeLFBytes(data)
				ch.Additions = lines
			}
		}
		byPath[p] = ch
	}

	// 3. Populate additions/deletions via `git diff --numstat -z <baseRef>` when repo has a HEAD commit
	if hasHead {
		numOut, numErr := runGitReadOnly(ctx, rootPath, "diff", "--numstat", "-z", baseRef)
		if numErr != nil {
			return nil, numErr
		}
		applyNumstatZ(numOut, byPath)
	}

	out := make([]*wfv1.WorkspaceFileChange, 0, len(byPath))
	for _, v := range byPath {
		out = append(out, v)
	}
	slices.SortFunc(out, func(a, b *wfv1.WorkspaceFileChange) int {
		return strings.Compare(a.Path, b.Path)
	})
	return out, nil
}

func parseNameStatusZ(raw []byte, dst map[string]*wfv1.WorkspaceFileChange) {
	tokens := bytes.Split(raw, []byte{0})
	for i := 0; i < len(tokens); i++ {
		code := string(tokens[i])
		if code == "" || i+1 >= len(tokens) {
			continue
		}
		c := code[0]
		switch c {
		case 'R', 'C':
			if i+2 >= len(tokens) {
				return
			}
			oldP := strings.ReplaceAll(string(tokens[i+1]), `\`, "/")
			newP := strings.ReplaceAll(string(tokens[i+2]), `\`, "/")
			i += 2
			dst[newP] = &wfv1.WorkspaceFileChange{
				Path:    newP,
				Status:  wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_RENAMED,
				OldPath: oldP,
			}
		case 'A':
			p := strings.ReplaceAll(string(tokens[i+1]), `\`, "/")
			i++
			dst[p] = &wfv1.WorkspaceFileChange{Path: p, Status: wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_ADDED}
		case 'D':
			p := strings.ReplaceAll(string(tokens[i+1]), `\`, "/")
			i++
			dst[p] = &wfv1.WorkspaceFileChange{Path: p, Status: wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_DELETED}
		default:
			p := strings.ReplaceAll(string(tokens[i+1]), `\`, "/")
			i++
			dst[p] = &wfv1.WorkspaceFileChange{Path: p, Status: wfv1.WorkspaceChangeStatus_WORKSPACE_CHANGE_STATUS_MODIFIED}
		}
	}
}

func applyNumstatZ(raw []byte, dst map[string]*wfv1.WorkspaceFileChange) {
	tokens := bytes.Split(raw, []byte{0})
	for i := 0; i < len(tokens); i++ {
		tok := string(tokens[i])
		if tok == "" {
			continue
		}
		parts := strings.SplitN(tok, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		adds, _ := strconv.ParseUint(parts[0], 10, 32)
		dels, _ := strconv.ParseUint(parts[1], 10, 32)
		p := parts[2]
		if p == "" && i+2 < len(tokens) {
			// Renamed entry in `numstat -z`: `adds\tdels\t\0old\0new\0`
			p = strings.ReplaceAll(string(tokens[i+2]), `\`, "/")
			i += 2
		} else {
			p = strings.ReplaceAll(p, `\`, "/")
		}
		if existing, ok := dst[p]; ok {
			existing.Additions = uint32(adds)
			existing.Deletions = uint32(dels)
		}
	}
}

func computeGitFileDiff(ctx context.Context, rootPath string, relPath string, scope wfv1.WorkspaceChangeScope, ignoreWS bool) (exists bool, binary bool, diffText string, err error) {
	hasGit, hErr := hasGitRepo(rootPath)
	if hErr != nil {
		return false, false, "", hErr
	}
	if !hasGit {
		return false, false, "", nil
	}

	hasHead, headErr := repoHasHeadCommit(ctx, rootPath)
	if headErr != nil {
		return false, false, "", headErr
	}

	if hasHead {
		baseRef := "HEAD"
		if scope == wfv1.WorkspaceChangeScope_WORKSPACE_CHANGE_SCOPE_BRANCH {
			baseRef = resolveMergeBase(ctx, rootPath)
		}

		args := []string{"diff"}
		if ignoreWS {
			args = append(args, "-w")
		}
		args = append(args, baseRef, "--", relPath)

		out, dErr := runGitReadOnly(ctx, rootPath, args...)
		if dErr != nil {
			return false, false, "", dErr
		}
		if len(out) > 0 {
			if bytes.Contains(out, []byte("\nBinary files ")) || strings.HasPrefix(string(out), "Binary files ") {
				return true, true, "", nil
			}
			norm, _ := arena.NormalizeLF(string(out))
			return true, false, norm, nil
		}
	}

	// Check if untracked new file on disk (`git diff HEAD -- <untracked>` outputs nothing!)
	porcelain, pErr := runGitReadOnly(ctx, rootPath, "status", "--porcelain=v1", "--", relPath)
	if pErr != nil {
		return false, false, "", pErr
	}
	if !strings.HasPrefix(string(porcelain), "?? ") && !(!hasHead && strings.HasPrefix(string(porcelain), "A  ")) {
		return false, false, "", nil
	}

	absFile := filepath.Join(rootPath, filepath.FromSlash(relPath))
	data, rErr := os.ReadFile(absFile)
	if rErr != nil {
		if errors.Is(rErr, os.ErrNotExist) {
			return false, false, "", nil
		}
		return false, false, "", rErr
	}
	if fsutil.LikelyBinary(data) {
		return true, true, "", nil
	}
	norm, lineCount := arena.NormalizeLF(string(data))
	var b strings.Builder
	fmt.Fprintf(&b, "--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", relPath, lineCount)
	for _, line := range strings.Split(strings.TrimSuffix(norm, "\n"), "\n") {
		if norm == "" {
			break
		}
		b.WriteByte('+')
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return true, false, b.String(), nil
}
