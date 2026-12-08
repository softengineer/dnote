# DNotes

A lightweight Markdown notes / journal app (Electron + Vite + React) that keeps only the essentials: notes, daily journal, browsing, search, and Git sync.

<img width="1555" height="996" alt="image" src="https://github.com/user-attachments/assets/baf63da6-5e54-4b03-967a-2657266ddc72" />




## Features

- **Vault**: any folder can be a vault, and notes are plain `.md` files; recent vaults list, vault switching, multiple windows
- **Tabs**: click replaces the current tab, Ctrl/middle-click opens a new tab; drag to reorder, context menu, Ctrl+Shift+T reopens closed tabs, session restored automatically
- **Markdown**: CodeMirror 6 editor (syntax highlighting in code blocks, `[[` autocompletion, pasted/dropped images saved to the attachments folder automatically); edit / split (synced scrolling) / reading views; supports `[[wikilink]]`, `![[image]]`, task lists (checkable directly in reading view), tables, frontmatter
- **Journal**: Ctrl+Shift+D opens today's journal entry, browse entries in the calendar panel, configurable file name format and template
- **Tags**: tag notes with `#tag` in the body or `tags: [a, b]` in the frontmatter (`/` nests, e.g. `#work/meeting`); browse by tag in the Tags panel, click a tag in reading view to jump there, `#` autocompletes existing tags
- **Scratch notes**: Ctrl+Shift+N (or the global shortcut, default Ctrl+Alt+N, which works while DNotes is in the background) creates a timestamped note in the scratch folder (`草稿/` by default); the Scratch panel lists them, and each one can be discarded or converted into a note (choose location/title, add tags). Scratch notes left empty are discarded on close
- **Search**: full-text + file name search, with case-sensitive / regex options; Ctrl+O fuzzy quick open / create
- **Git**: init, set remote, commit, pull (rebase + autostash), push, one-click sync, scheduled auto-sync, auto-pull on open, commit history and file version history; clone a remote repository directly as a vault. Sync conflicts are resolved automatically (Markdown/text files are union-merged; anything still conflicting keeps the remote version and saves the local one as a conflict copy)
- **Languages**: UI available in Simplified Chinese (default) and English; switch instantly in Settings → Appearance → Interface language
- **Themes**: follow system / Light / Dark / Paper / Solarized / Nord / Dracula / Gruvbox, plus custom CSS to override variables
- **Fonts**: separate UI, body, and monospace fonts (system fonts are listed); adjustable font size / line height / line width, Ctrl+= / Ctrl+- for quick zoom
- **Plugins**: add your own menus (e.g. a **Tools** menu), commands and hotkeys that act on the editor or vault, without changing the app; install from a folder or zip and enable/remove in Settings → Plugins. A **JSON Tools** plugin (Tools → JSON → Format / Minify / Validate) ships with the app and is enabled by default. See [docs/plugins.md](docs/plugins.md) for how to write one, and [examples/plugins](examples/plugins) for samples

Git authentication uses your system git config directly (SSH key / credential helper) — if you can push from the command line, it works.

## Development

```bash
npm install
npm run dev          # Vite + Electron with hot reload
npm run build        # type check + build the frontend to dist/
npm start            # run the built app
npm run dist         # build installers (electron-builder, output to release/)
./deploy.sh          # Linux: build the AppImage, install to ~/Apps/DNotes.AppImage, and install the CLI (--skip-build to skip building, --cli-only to install only the CLI, --no-cli to skip the CLI)
.\deploy.ps1         # Windows: build, install to %LOCALAPPDATA%\Programs\DNotes with a Start Menu shortcut, and install the CLI to ~\.local\bin\dnote.exe (-SkipBuild, -CliOnly, -NoCli)
```

`npm run dev` runs with `--no-sandbox` by default (development only, to avoid the chrome-sandbox permission error on Linux).
If `npm start` on Linux fails with `chrome-sandbox ... must be owned by root and has mode 4755`, run this once (redo it after every reinstall of electron):

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

## Command line

`cli/` contains the `dnote` command written in Go (`./deploy.sh` installs it to `~/.local/bin/dnote`, or run `cd cli && go build -o ~/.local/bin/dnote .`):

```bash
dnote <filename> [--vault <path>]             # show a note: matched by file name, ignoring directories, .md optional; all matches are shown
dnote --search <keyword> [--vault <path>]     # search the vault (case-insensitive), output as path:line: content
dnote <filename> --search <keyword>           # search only within the matching notes
dnote --tags                                  # list all tags with note counts
dnote --tag <tag>                             # list notes with the tag (including child tags such as tag/sub)
dnote --capture [text...]                     # add a scratch note; reads stdin when no text is given (echo "idea" | dnote -c)
```

Without `--vault`, it uses the known vault containing the current directory, otherwise the vault DNotes last opened (read from the app's `config.json`, e.g. `~/.config/dnotes/config.json`). If there is no exact file name match, it falls back to substring matching.

### MCP server

`dnote mcp` runs an [MCP](https://modelcontextprotocol.io) server over stdio so AI clients (Claude Code, Claude Desktop, …) can read and write notes:

```bash
claude mcp add dnotes -- ~/.local/bin/dnote mcp                 # uses the same default vault as the CLI
claude mcp add dnotes -- ~/.local/bin/dnote mcp --vault ~/notes --read-only
```

Tools: `list_notes`, `read_note`, `search_notes`, `list_tags`, `notes_by_tag` (read) and `create_note`, `write_note` (overwrite / append), `capture`, `move_note`, `delete_note` (write; hidden with `--read-only`). Paths are vault-relative and cannot leave the vault or enter hidden / ignored directories. `delete_note` moves files to the vault's `.trash/` instead of deleting them. DNotes picks up changes through its file watcher; if a note is open with unsaved edits, the app shows a conflict warning instead of reloading it.

## Structure

```
electron/main.cjs     main process: vault/file I/O (restricted to the vault), file watching, full-text search, Git, font list
electron/plugins.cjs  plugin discovery, manifest validation, install (folder/zip) / remove
electron/preload.cjs  exposes window.api via contextBridge
src/App.tsx           app state: tabs, sidebar, shortcuts, autosave, Git sync
src/components/       Editor / Preview / FileTree / SearchPanel / CalendarPanel / GitPanel / TabBar / QuickSwitcher / SettingsModal
src/styles/themes.css themes (CSS variables)
```

Settings are stored in `config.json` in Electron's userData directory; no config files are written into the vault.
