package tree

import "testing"

func TestSearchRanksNameMatchesFirst(t *testing.T) {
	tr := BuildFromRelativePaths([]string{
		"src/app/Notes.go",
		"docs/notes.txt",
		"notes/readme.md",
		"src/footnotes.ts",
		"src/中文说明.md",
	})
	got := tr.Search("notes", 10)
	var paths []string
	for _, e := range got {
		paths = append(paths, e.GetPath())
	}
	// exact name "notes" (folder) → prefix names (Notes.go, notes.txt, shorter path first) → contains (footnotes.ts)
	// → path contains (notes/readme.md)
	want := []string{"notes", "docs/notes.txt", "src/app/Notes.go", "src/footnotes.ts", "notes/readme.md"}
	if len(paths) != len(want) {
		t.Fatalf("paths = %v", paths)
	}
	for i := range want {
		if paths[i] != want[i] {
			t.Fatalf("paths = %v, want %v", paths, want)
		}
	}
	if cjk := tr.Search("中文", 5); len(cjk) != 1 || cjk[0].GetPath() != "src/中文说明.md" {
		t.Fatalf("cjk = %v", cjk)
	}
	if tr.Search("  ", 5) != nil {
		t.Fatal("blank query matched")
	}
}
