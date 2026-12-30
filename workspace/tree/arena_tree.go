package tree

import (
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	wfv1 "vantaloom.dev/proto/gen/vantaloom/plugins/workspace_files/v1"
	"vantaloom.dev/sdk/go/arena"
)

const (
	noIndex       uint32 = 0xFFFFFFFF
	fnvOffset64   uint64 = 14695981039346656037
	fnvPrime64    uint64 = 1099511628211
	maxTreeDepth  int    = 64
	maxTotalNodes int    = 1_000_000
)

// FlatNode is a 32-byte 100% pointer-free value record (verified at runtime by `arena.FlatTable`).
// Holding 300,000 nodes uses 9.6 MB with ZERO Go GC pointer scanning!
type FlatNode struct {
	NameRef    arena.StringRef // 8B
	PathRef    arena.StringRef // 8B (root-relative `/` path; "" for root node 0)
	FirstChild uint32          // 4B (offset into childIndices, or noIndex)
	ChildCount uint32          // 4B
	IsDir      uint8           // 1B
	_pad       [7]uint8        // 7B -> 32B aligned
}

func hashPath64(s string) uint64 {
	h := fnvOffset64
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= fnvPrime64
	}
	return h
}

// ArenaTree stores an entire workspace directory hierarchy in pointer-free Arena slabs.
// Immutable once built; replaced atomically on directory changes so readers never contend with writers.
type ArenaTree struct {
	nodes        *arena.FlatTable[FlatNode]
	childIndices *arena.FlatTable[uint32]
	strings      *arena.ByteArena
	// Pointer-free map (`noscan` buckets in Go runtime!) mapping hash64(dirPath) -> nodeIdx.
	dirIndex   map[uint64]uint32
	collisions map[uint64][]uint32
	// Only failed scans need an error. Keep the common FlatNode pointer-free.
	dirErrors map[uint32]error

	totalFiles   uint64
	totalFolders uint64
}

type scannedChild struct {
	name  string
	isDir bool
}

type scannedDirResult struct {
	relDir   string
	children []scannedChild
	err      error
}

// BuildFromDisk scans `rootPath` concurrently with `.gitignore` prefix pruning, symlink loop immunity,
// and Win32 `FindFirstFileExW LARGE_FETCH`, packing all entries into a pointer-free `ArenaTree`.
func BuildFromDisk(rootPath string, matcher *IgnoreMatcher) *ArenaTree {
	if matcher == nil {
		matcher = NewDefaultIgnoreMatcher(rootPath)
	}

	workers := min(max(runtime.NumCPU(), 4), 16)
	type job struct {
		absDir string
		relDir string
		depth  int
	}

	var (
		wg         sync.WaitGroup
		mu         sync.Mutex
		dirResults = make([]scannedDirResult, 0, 256)
		nodeBudget = 0
	)

	jobCh := make(chan job, 4096)
	enqueue := func(j job) {
		if j.depth > maxTreeDepth {
			return
		}
		wg.Add(1)
		go func() {
			jobCh <- j
		}()
	}

	for w := 0; w < workers; w++ {
		go func() {
			for j := range jobCh {
				rawEntries, err := readDirRawFast(j.absDir)
				children := make([]scannedChild, 0, len(rawEntries))
				var subJobs []job

				for _, e := range rawEntries {
					if e.isSymlink {
						// Never follow symlinks/junctions to guarantee 0% chance of infinite cycle loops;
						// non-dir symlinks can still appear as leaf files if not ignored.
						continue
					}
					relPath := e.name
					if j.relDir != "" {
						relPath = j.relDir + "/" + e.name
					}
					if matcher.ShouldIgnore(relPath, e.name, e.isDir) {
						continue
					}
					children = append(children, scannedChild{
						name:  e.name,
						isDir: e.isDir,
					})
					if e.isDir {
						subJobs = append(subJobs, job{
							absDir: filepath.Join(j.absDir, e.name),
							relDir: relPath,
							depth:  j.depth + 1,
						})
					}
				}

				sortScannedChildren(children)

				mu.Lock()
				withinBudget := nodeBudget < maxTotalNodes
				if withinBudget {
					nodeBudget += len(children)
					dirResults = append(dirResults, scannedDirResult{
						relDir:   j.relDir,
						children: children,
						err:      err,
					})
				}
				mu.Unlock()

				if withinBudget {
					for _, sj := range subJobs {
						enqueue(sj)
					}
				}
				wg.Done()
			}
		}()
	}

	if st, err := filepath.Abs(rootPath); err == nil {
		enqueue(job{absDir: st, relDir: "", depth: 0})
	}
	wg.Wait()
	close(jobCh)

	return packArenaTree(dirResults)
}

// BuildFromRelativePaths constructs a pointer-free `ArenaTree` from slash-separated file paths
// (used for 300,000-file deterministic `mulberry32` stress benchmarks and synthetic workspaces).
func BuildFromRelativePaths(filePaths []string) *ArenaTree {
	dirChildren := make(map[string][]scannedChild, max(len(filePaths)/8, 64))
	seenDirs := map[string]bool{"": true}
	seenFiles := make(map[string]bool, len(filePaths))

	var ensureDir func(dir string)
	ensureDir = func(dir string) {
		if dir == "" || seenDirs[dir] {
			return
		}
		seenDirs[dir] = true
		parent := ""
		name := dir
		if slash := strings.LastIndexByte(dir, '/'); slash >= 0 {
			parent = dir[:slash]
			name = dir[slash+1:]
		}
		ensureDir(parent)
		dirChildren[parent] = append(dirChildren[parent], scannedChild{name: name, isDir: true})
	}

	for _, raw := range filePaths {
		clean := strings.Trim(strings.ReplaceAll(raw, `\`, "/"), "/")
		if clean == "" || seenFiles[clean] {
			continue
		}
		seenFiles[clean] = true
		parent := ""
		name := clean
		if slash := strings.LastIndexByte(clean, '/'); slash >= 0 {
			parent = clean[:slash]
			name = clean[slash+1:]
		}
		ensureDir(parent)
		dirChildren[parent] = append(dirChildren[parent], scannedChild{name: name, isDir: false})
	}

	results := make([]scannedDirResult, 0, len(seenDirs))
	for dir := range seenDirs {
		ch := dirChildren[dir]
		sortScannedChildren(ch)
		results = append(results, scannedDirResult{
			relDir:   dir,
			children: ch,
		})
	}
	return packArenaTree(results)
}

func sortScannedChildren(children []scannedChild) {
	slices.SortFunc(children, func(a, b scannedChild) int {
		if a.isDir != b.isDir {
			if a.isDir {
				return -1
			}
			return 1
		}
		// Case-insensitive primary comparison matching frontend `compareText(..., sensitivity: "base")`
		la := strings.ToLower(a.name)
		lb := strings.ToLower(b.name)
		if la != lb {
			return strings.Compare(la, lb)
		}
		return strings.Compare(a.name, b.name)
	})
}

func packArenaTree(dirResults []scannedDirResult) *ArenaTree {
	// Sort dirResults by depth/lexicographical order so parent directories always precede children!
	slices.SortFunc(dirResults, func(a, b scannedDirResult) int {
		da := strings.Count(a.relDir, "/")
		db := strings.Count(b.relDir, "/")
		if a.relDir == "" && b.relDir != "" {
			return -1
		}
		if b.relDir == "" && a.relDir != "" {
			return 1
		}
		if da != db {
			return da - db
		}
		return strings.Compare(a.relDir, b.relDir)
	})

	totalChildren := 0
	for _, dr := range dirResults {
		totalChildren += len(dr.children)
	}

	nodes := arena.NewFlatTable[FlatNode](totalChildren + 1)
	childIndices := arena.NewFlatTable[uint32](totalChildren)
	strArena := arena.NewByteArena((totalChildren + 1) * 32)
	dirIndex := make(map[uint64]uint32, len(dirResults)+1)
	var collisions map[uint64][]uint32

	registerDir := func(relDir string, idx uint32) {
		h := hashPath64(relDir)
		if existing, exists := dirIndex[h]; !exists {
			dirIndex[h] = idx
		} else if existing != idx {
			if collisions == nil {
				collisions = make(map[uint64][]uint32)
			}
			if len(collisions[h]) == 0 {
				collisions[h] = []uint32{existing, idx}
			} else {
				collisions[h] = append(collisions[h], idx)
			}
		}
	}

	// Node 0 is always root `""`
	emptyRef := strArena.AppendString("")
	rootIdx := nodes.Push(FlatNode{
		NameRef:    emptyRef,
		PathRef:    emptyRef,
		FirstChild: noIndex,
		ChildCount: 0,
		IsDir:      1,
	})
	registerDir("", rootIdx)

	var totalFiles, totalFolders uint64

	lookupDirNode := func(relDir string) (uint32, bool) {
		h := hashPath64(relDir)
		if list, hasCol := collisions[h]; hasCol {
			for _, cand := range list {
				if strArena.String(nodes.Get(cand).PathRef) == relDir {
					return cand, true
				}
			}
			return 0, false
		}
		cand, ok := dirIndex[h]
		if !ok {
			return 0, false
		}
		if strArena.String(nodes.Get(cand).PathRef) != relDir {
			return 0, false
		}
		return cand, true
	}

	var dirErrors map[uint32]error
	for _, dr := range dirResults {
		parentIdx, ok := lookupDirNode(dr.relDir)
		if !ok {
			continue
		}
		if dr.err != nil {
			if dirErrors == nil {
				dirErrors = make(map[uint32]error)
			}
			dirErrors[parentIdx] = dr.err
			continue
		}
		if len(dr.children) == 0 {
			continue
		}
		firstOffset := uint32(childIndices.Len())
		for _, ch := range dr.children {
			childPath := ch.name
			if dr.relDir != "" {
				childPath = dr.relDir + "/" + ch.name
			}
			isDirFlag := uint8(0)
			if ch.isDir {
				isDirFlag = 1
				totalFolders++
			} else {
				totalFiles++
			}
			cIdx := nodes.Push(FlatNode{
				NameRef:    strArena.AppendString(ch.name),
				PathRef:    strArena.AppendString(childPath),
				FirstChild: noIndex,
				ChildCount: 0,
				IsDir:      isDirFlag,
			})
			childIndices.Push(cIdx)
			if ch.isDir {
				registerDir(childPath, cIdx)
			}
		}
		pNode := &nodes.Slice()[parentIdx]
		pNode.FirstChild = firstOffset
		pNode.ChildCount = uint32(len(dr.children))
	}

	return &ArenaTree{
		nodes:        nodes,
		childIndices: childIndices,
		strings:      strArena,
		dirIndex:     dirIndex,
		collisions:   collisions,
		dirErrors:    dirErrors,
		totalFiles:   totalFiles,
		totalFolders: totalFolders,
	}
}

func (t *ArenaTree) TotalFiles() uint64   { return t.totalFiles }
func (t *ArenaTree) TotalFolders() uint64 { return t.totalFolders }
func (t *ArenaTree) NodeCount() int       { return t.nodes.Len() }

func (t *ArenaTree) findDirIdx(relDir string) (uint32, bool) {
	h := hashPath64(relDir)
	if list, hasCol := t.collisions[h]; hasCol {
		for _, cand := range list {
			n := t.nodes.Get(cand)
			if n.IsDir == 1 && t.strings.String(n.PathRef) == relDir {
				return cand, true
			}
		}
		return 0, false
	}
	cand, ok := t.dirIndex[h]
	if !ok {
		return 0, false
	}
	n := t.nodes.Get(cand)
	if n.IsDir != 1 || t.strings.String(n.PathRef) != relDir {
		return 0, false
	}
	return cand, true
}

// ListDir returns a single directory layer in O(childCount) time from the pointer-free Arena.
func (t *ArenaTree) ListDir(relDir string) ([]*wfv1.WorkspaceEntry, bool, error) {
	norm := strings.Trim(strings.ReplaceAll(relDir, `\`, "/"), "/")
	dirIdx, ok := t.findDirIdx(norm)
	if !ok {
		return nil, false, nil
	}
	if err := t.dirErrors[dirIdx]; err != nil {
		return nil, false, err
	}
	dirNode := t.nodes.Get(dirIdx)
	if dirNode.ChildCount == 0 || dirNode.FirstChild == noIndex {
		return []*wfv1.WorkspaceEntry{}, true, nil
	}

	indices := t.childIndices.Slice()[dirNode.FirstChild : dirNode.FirstChild+dirNode.ChildCount]
	out := make([]*wfv1.WorkspaceEntry, len(indices))
	for i, cIdx := range indices {
		cn := t.nodes.Get(cIdx)
		kind := wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FILE
		if cn.IsDir == 1 {
			kind = wfv1.WorkspaceEntryKind_WORKSPACE_ENTRY_KIND_FOLDER
		}
		out[i] = &wfv1.WorkspaceEntry{
			Name: t.strings.CloneString(cn.NameRef),
			Path: t.strings.CloneString(cn.PathRef),
			Kind: kind,
		}
	}
	return out, true, nil
}
