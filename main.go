// Files and Git: four plugins, three of them in this one program.
package main

import (
	"vantaloom.dev/plugins/files/machine"
	"vantaloom.dev/plugins/files/repos"
	"vantaloom.dev/plugins/files/workspace"
	"vantaloom.dev/sdk/go/plugin"
)

func main() {
	plugin.RunSuite(map[string]plugin.MountFunc{
		"builtin.workspace-files": workspace.Mount,
		"builtin.machine-files":   machine.Mount,
		"builtin.git-repos":       repos.Mount,
	})
}
