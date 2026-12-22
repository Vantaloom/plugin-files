# Files and Git

The files of conversations and machines, and their Git repositories. One package, four plugins that can be switched off one by one.

| Directory | |
| --- | --- |
| `workspace/` | `builtin.workspace-files`: the folders of a conversation, their tree, contents and changes, and the file tools of agents. |
| `machine/` | `builtin.machine-files`: browsing any machine, favourites, opening files with the system's program. |
| `repos/` | `builtin.git-repos`: finding repositories, status, history and diffs. Read-only. |
| `main.go` | Puts the three into one program, each still runs in a process of its own. |
| `plugins/<plugin id>/` | Manifest and interface of each plugin. `builtin.pull-requests` is an interface only, its data source does not exist yet. |
| `plugins/<plugin id>/ui/modules/` | What other plugins may import. Exports are only ever added. |

- Local development expects the main repository checked out at `../../Vantaloom-ui`: the Go SDK, the generated protocol code and the interface SDK come from there.
- Built and released across 6 platforms (`linux/darwin/windows × amd64/arm64`) by the shared release workflow (`release-plugin.yml` on the `plugin-sdk` branch of `Vantaloom/Vantaloom-plugins`).
