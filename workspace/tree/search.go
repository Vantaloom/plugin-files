package tree

import (
	"slices"
	"strings"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
)

// Name search over the whole indexed tree (the composer's "@" picker): no disk access, no allocation per node —
// names and paths are matched as byte views of the arena. ASCII letters match case-insensitively; other characters
// (CJK…) match exactly.

const (
	matchNameExact = iota
	matchNamePrefix
	matchNameContains
	matchPathContains
)

type searchHit struct {
	idx   uint32
	score int
	plen  int
}

// maxSearchCandidates bounds how many matches are ranked (a one-letter query on a huge tree matches nearly all).
const maxSearchCandidates = 5000

// Search returns up to limit entries whose name or root-relative path contains query, best first: exact name, name
// prefix, name contains, path contains; shorter paths first within a rank.
func (t *ArenaTree) Search(query string, limit int) []*wfv1.WorkspaceEntry {
	q := []byte(strings.TrimSpace(strings.ReplaceAll(query, `\`, "/")))
	if len(q) == 0 || limit <= 0 {
		return nil
	}
	lowerASCII(q)
	var hits []searchHit
	n := t.nodes.Len()
	for i := 1; i < n && len(hits) < maxSearchCandidates; i++ {
		node := t.nodes.Get(uint32(i))
		name := t.strings.Bytes(node.NameRef)
		path := t.strings.Bytes(node.PathRef)
		score := -1
		switch {
		case equalFold(name, q):
			score = matchNameExact
		case hasPrefixFold(name, q):
			score = matchNamePrefix
		case containsFold(name, q):
			score = matchNameContains
		case containsFold(path, q):
			score = matchPathContains
		}
		if score >= 0 {
			hits = append(hits, searchHit{idx: uint32(i), score: score, plen: len(path)})
		}
	}
	slices.SortFunc(hits, func(a, b searchHit) int {
		if a.score != b.score {
			return a.score - b.score
		}
		return a.plen - b.plen
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]*wfv1.WorkspaceEntry, len(hits))
	for k, h := range hits {
		node := t.nodes.Get(h.idx)
		kind := wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE
		if node.IsDir == 1 {
			kind = wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER
		}
		out[k] = &wfv1.WorkspaceEntry{
			Name: t.strings.CloneString(node.NameRef),
			Path: t.strings.CloneString(node.PathRef),
			Kind: kind,
		}
	}
	return out
}

func lowerASCII(b []byte) {
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + ('a' - 'A')
		}
	}
}

func foldByte(c byte) byte {
	if c >= 'A' && c <= 'Z' {
		return c + ('a' - 'A')
	}
	return c
}

// The helpers take a lower-cased needle.
func equalFold(hay, needle []byte) bool {
	return len(hay) == len(needle) && hasPrefixFold(hay, needle)
}

func hasPrefixFold(hay, needle []byte) bool {
	if len(hay) < len(needle) {
		return false
	}
	for i, c := range needle {
		if foldByte(hay[i]) != c {
			return false
		}
	}
	return true
}

func containsFold(hay, needle []byte) bool {
	for i := 0; i+len(needle) <= len(hay); i++ {
		if hasPrefixFold(hay[i:], needle) {
			return true
		}
	}
	return false
}
