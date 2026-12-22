package service

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"vantaloom.dev/sdk/go/textclip"

	"connectrpc.com/connect"

	harnessv1 "vantaloom.dev/proto/gen/vantaloom/harness/v1"
	"vantaloom.dev/sdk/go/fsutil"
)

const maxGlobResults = 500

// expandBracePatterns expands single-level `{a,b,c}` glob braces (`"src/**/*.{ts,tsx}"` -> `["src/**/*.ts", "src/**/*.tsx"]`).
func expandBracePatterns(pat string) []string {
	open := strings.IndexByte(pat, '{')
	if open < 0 {
		return []string{pat}
	}
	close := strings.IndexByte(pat[open:], '}')
	if close < 0 {
		return []string{pat}
	}
	close += open
	prefix := pat[:open]
	suffix := pat[close+1:]
	parts := strings.Split(pat[open+1:close], ",")
	var out []string
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, expandBracePatterns(prefix+part+suffix)...)
		}
	}
	if len(out) == 0 {
		return []string{pat}
	}
	return out
}

func compileGlobToRegex(globPat string) *regexp.Regexp {
	slashPat := filepath.ToSlash(strings.TrimSpace(globPat))
	slashPat = strings.TrimPrefix(slashPat, "./")
	var b strings.Builder
	b.WriteString("(?i)^")
	for i := 0; i < len(slashPat); i++ {
		ch := slashPat[i]
		if ch == '*' {
			if i+1 < len(slashPat) && slashPat[i+1] == '*' {
				if i+2 < len(slashPat) && slashPat[i+2] == '/' {
					b.WriteString("(?:.*/)?")
					i += 2
					continue
				}
				b.WriteString(".*")
				i++
				continue
			}
			b.WriteString("[^/]*")
			continue
		}
		if ch == '?' {
			b.WriteString("[^/]")
			continue
		}
		if strings.ContainsRune(`.+()|[]{}^$\`, rune(ch)) {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	b.WriteByte('$')
	re, _ := regexp.Compile(b.String())
	return re
}

func buildGlobMatcher(rawPattern string) func(relSlash, baseName string) bool {
	variants := expandBracePatterns(rawPattern)
	type compiled struct {
		hasSlash bool
		re       *regexp.Regexp
	}
	var list []compiled
	for _, v := range variants {
		v = filepath.ToSlash(strings.TrimSpace(v))
		if v == "" {
			continue
		}
		if re := compileGlobToRegex(v); re != nil {
			list = append(list, compiled{
				hasSlash: strings.Contains(v, "/"),
				re:       re,
			})
		}
	}
	return func(relSlash, baseName string) bool {
		if len(list) == 0 {
			return true
		}
		for _, item := range list {
			if item.re.MatchString(relSlash) {
				return true
			}
			if !item.hasSlash && item.re.MatchString(baseName) {
				return true
			}
		}
		return false
	}
}

func (c *CapabilityHandler) execGlob(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	var p struct {
		Pattern string `json:"pattern"`
		Dir     string `json:"dir"`
		Path    string `json:"path"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	searchDir := root
	if dirArg := firstNonEmptyStr(p.Dir, p.Path); dirArg != "" {
		var err error
		searchDir, err = resolveReadablePath(dirArg, root, roots, msg.GetReadableDirs())
		if err != nil {
			return capErrResponse(err)
		}
	}
	if searchDir == "" {
		return capErrResponse(fmt.Errorf("workspace root is required for glob"))
	}
	ign := fsutil.LoadIgnoreMatcher(root, msg.GetExtraIgnoreGlobs())
	type hit struct {
		rel   string
		abs   string
		mtime int64
	}
	var hits []hit
	truncated := false
	matchFn := buildGlobMatcher(p.Pattern)
	_ = filepath.WalkDir(searchDir, func(cur string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		relFromRoot := ""
		if root != "" {
			if rr, rErr := filepath.Rel(root, cur); rErr == nil {
				relFromRoot = filepath.ToSlash(rr)
			}
		}
		if relFromRoot != "" && relFromRoot != "." && ign.ShouldIgnore(relFromRoot, d.IsDir()) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(searchDir, cur)
		relSlash := filepath.ToSlash(rel)
		if matchFn(relSlash, d.Name()) {
			if len(hits) >= maxGlobResults {
				truncated = true
				return fs.SkipAll
			}
			var mt int64
			if info, iErr := d.Info(); iErr == nil {
				mt = info.ModTime().UnixNano()
			}
			hits = append(hits, hit{rel: relSlash, abs: cur, mtime: mt})
		}
		return nil
	})
	slices.SortFunc(hits, func(a, b hit) int { return cmp.Compare(b.mtime, a.mtime) })
	var lines []string
	var locs []*harnessv1.CapabilityToolLocation
	for i, item := range hits {
		lines = append(lines, item.rel)
		if i < 20 {
			locs = append(locs, &harnessv1.CapabilityToolLocation{Path: item.abs, Line: 1})
		}
	}
	if truncated {
		lines = append(lines, fmt.Sprintf("[Truncated at %d matches — narrow `pattern` or `dir` for more specific results]", maxGlobResults))
	}
	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: strings.Join(lines, "\n"),
		Locations:   locs,
	}), nil
}

func (c *CapabilityHandler) execGrep(
	msg *harnessv1.InvokeCapabilityToolRequest,
	rawArgs []byte,
	root string,
	roots []string,
) (*connect.Response[harnessv1.InvokeCapabilityToolResponse], error) {
	var p struct {
		Pattern         string `json:"pattern"`
		Query           string `json:"query"`
		Path            string `json:"path"`
		Include         string `json:"include"`
		CaseInsensitive bool   `json:"case_insensitive"`
		ContextLines    int    `json:"context_lines"`
		MaxResults      int    `json:"max_results"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return capErrResponse(err)
	}
	patStr := firstNonEmptyStr(p.Pattern, p.Query)
	if patStr == "" {
		return capErrResponse(fmt.Errorf("pattern is required for vantaloom_grep"))
	}
	expr := patStr
	if p.CaseInsensitive && !strings.HasPrefix(expr, "(?i)") {
		expr = "(?i)" + expr
	}
	re, err := regexp.Compile(expr)
	if err != nil {
		return capErrResponse(fmt.Errorf("invalid regular expression %q: %w", patStr, err))
	}
	maxHits := p.MaxResults
	if maxHits <= 0 || maxHits > 200 {
		maxHits = 100
	}
	ctxWindow := min(max(0, p.ContextLines), 5)
	var includeMatch func(relSlash, baseName string) bool
	if strings.TrimSpace(p.Include) != "" {
		includeMatch = buildGlobMatcher(p.Include)
	}

	target := root
	if strings.TrimSpace(p.Path) != "" {
		target, err = resolveReadablePath(p.Path, root, roots, msg.GetReadableDirs())
		if err != nil {
			return capErrResponse(err)
		}
	}
	if target == "" {
		return capErrResponse(fmt.Errorf("workspace root is required for grep"))
	}
	ign := fsutil.LoadIgnoreMatcher(root, msg.GetExtraIgnoreGlobs())
	var outLines []string
	var locs []*harnessv1.CapabilityToolLocation
	matchCount := 0
	truncated := false

	scanFile := func(abs string) {
		rel := abs
		if root != "" {
			if r, rErr := filepath.Rel(root, abs); rErr == nil {
				rel = filepath.ToSlash(r)
			}
		}
		if includeMatch != nil && !includeMatch(rel, filepath.Base(abs)) {
			return
		}
		f, oErr := os.Open(abs)
		if oErr != nil {
			return
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 16*1024), 512*1024)

		if ctxWindow == 0 {
			lineNo := 0
			for sc.Scan() {
				lineNo++
				raw := sc.Bytes()
				if bytes.IndexByte(raw, 0) >= 0 {
					return
				}
				txt := string(raw)
				if re.MatchString(txt) {
					if matchCount >= maxHits {
						truncated = true
						return
					}
					matchCount++
					txt = textclip.Clip(txt, 300)
					outLines = append(outLines, fmt.Sprintf("%s:%d: %s", rel, lineNo, txt))
					if len(locs) < 25 {
						locs = append(locs, &harnessv1.CapabilityToolLocation{Path: abs, Line: int32(lineNo)})
					}
				}
			}
			return
		}

		// Context-aware pass when `context_lines > 0`
		var fileLines []string
		for sc.Scan() {
			raw := sc.Bytes()
			if bytes.IndexByte(raw, 0) >= 0 {
				return
			}
			fileLines = append(fileLines, string(raw))
		}
		for i, txt := range fileLines {
			if re.MatchString(txt) {
				if matchCount >= maxHits {
					truncated = true
					return
				}
				matchCount++
				start := max(0, i-ctxWindow)
				end := min(len(fileLines), i+ctxWindow+1)
				for j := start; j < end; j++ {
					lineTxt := fileLines[j]
					lineTxt = textclip.Clip(lineTxt, 300)
					sep := "-"
					if j == i {
						sep = ":"
					}
					outLines = append(outLines, fmt.Sprintf("%s:%d%s %s", rel, j+1, sep, lineTxt))
				}
				outLines = append(outLines, "--")
				if len(locs) < 25 {
					locs = append(locs, &harnessv1.CapabilityToolLocation{Path: abs, Line: int32(i + 1)})
				}
			}
		}
	}

	st, err := os.Stat(target)
	if err != nil {
		return capErrResponse(err)
	}
	if !st.IsDir() {
		scanFile(target)
	} else {
		_ = filepath.WalkDir(target, func(cur string, d fs.DirEntry, wErr error) error {
			if wErr != nil {
				return nil
			}
			relFromRoot := ""
			if root != "" {
				if rr, rErr := filepath.Rel(root, cur); rErr == nil {
					relFromRoot = filepath.ToSlash(rr)
				}
			}
			if relFromRoot != "" && relFromRoot != "." && ign.ShouldIgnore(relFromRoot, d.IsDir()) {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				return nil
			}
			scanFile(cur)
			if truncated {
				return fs.SkipAll
			}
			return nil
		})
	}
	if truncated {
		outLines = append(outLines, fmt.Sprintf("[Truncated after %d matches — narrow `pattern`, `path`, or `include`]", maxHits))
	}
	return connect.NewResponse(&harnessv1.InvokeCapabilityToolResponse{
		ContentText: strings.Join(outLines, "\n"),
		Locations:   locs,
	}), nil
}
