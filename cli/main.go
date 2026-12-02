// dnote — DNotes 命令行：按文件名显示笔记内容，或在 vault 中全文搜索。
//
//	dnote <文件名> [--vault <路径>]            显示文件名匹配的笔记（忽略目录；多个匹配全部显示）
//	dnote --search <关键词> [--vault <路径>]   在 vault 内搜索所有匹配行
//	dnote <文件名> --search <关键词>           只在文件名匹配的笔记里搜索
//	dnote --tags                               列出所有标签及文章数
//	dnote --tag <标签>                         列出带该标签（含子标签）的笔记
//	dnote --capture [文字...]                  新建一条草稿（无文字时读取标准输入）
//	dnote mcp [--vault <路径>] [--read-only]  以 MCP 服务器方式运行（stdio），供 AI 客户端读写笔记
//
// 未指定 --vault 时：当前目录位于某个已知 vault 内则用它，否则用 DNotes 最后打开的 vault。
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 与 electron/main.cjs 保持一致
var ignoredDirs = map[string]bool{".git": true, ".dnotes": true, ".obsidian": true, ".trash": true, "node_modules": true}
var mdExt = regexp.MustCompile(`(?i)\.(md|markdown)$`)

const usage = `用法:
  dnote <文件名> [--vault <路径>]             显示笔记内容（按文件名匹配，忽略目录，.md 可省略）
  dnote --search <关键词> [--vault <路径>]    在 vault 中搜索（不区分大小写）
  dnote <文件名> --search <关键词>            只在匹配的笔记中搜索
  dnote --tags                                列出所有标签及文章数
  dnote --tag <标签>                          列出带该标签（含子标签，如 工作 包含 工作/会议）的笔记
  dnote --capture [文字...]                   新建一条草稿到草稿目录；没有文字时读取标准输入
                                              例：echo "临时想法" | dnote --capture
  dnote mcp [--vault <路径>] [--read-only]    以 MCP 服务器方式运行（stdio JSON-RPC），供 AI 客户端读写笔记
                                              例：claude mcp add dnotes -- dnote mcp

未指定 --vault 时，优先使用当前目录所在的 vault，否则使用 DNotes 最后打开的 vault。
`

type options struct {
	name, vault, search, tag string
	tags, capture            bool
	text                     []string
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		runMCP(os.Args[2:])
		return
	}
	opts, err := parseArgs(os.Args[1:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "dnote: %v\n\n%s", err, usage)
		os.Exit(2)
	}
	root, err := resolveVault(opts.vault)
	if err != nil {
		fail(err)
	}
	if opts.capture {
		capture(root, opts.text)
		return
	}
	files, err := markdownFiles(root)
	if err != nil {
		fail(err)
	}
	if opts.tags || opts.tag != "" {
		if !listTags(root, files, opts.tag, useColor()) {
			os.Exit(1)
		}
		return
	}
	if opts.name != "" {
		files = matchName(files, opts.name)
		if len(files) == 0 {
			fmt.Fprintf(os.Stderr, "dnote: 在 %s 中没有找到笔记: %s\n", root, opts.name)
			os.Exit(1)
		}
	}
	color := useColor()
	if opts.search != "" {
		if !search(root, files, opts.search, color) {
			os.Exit(1)
		}
		return
	}
	show(root, files, color)
}

func fail(err error) {
	fmt.Fprintf(os.Stderr, "dnote: %v\n", err)
	os.Exit(2)
}

func parseArgs(args []string) (options, error) {
	var o options
	var pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		key, val, hasVal := strings.Cut(a, "=")
		switch key {
		case "-h", "--help":
			fmt.Print(usage)
			os.Exit(0)
		case "--tags":
			o.tags = true
		case "--capture", "-c":
			o.capture = true
		case "--vault", "-v", "--search", "-s", "--tag", "-t":
			if !hasVal {
				if i+1 >= len(args) {
					return o, fmt.Errorf("%s 需要一个参数", key)
				}
				i++
				val = args[i]
			}
			switch key {
			case "--vault", "-v":
				o.vault = val
			case "--tag", "-t":
				o.tag = val
			default:
				o.search = val
			}
		default:
			if strings.HasPrefix(a, "-") && a != "-" {
				return o, fmt.Errorf("未知选项: %s", a)
			}
			pos = append(pos, a)
		}
	}
	if o.capture {
		o.text = pos
		return o, nil
	}
	if o.tags || o.tag != "" {
		if len(pos) > 0 || o.search != "" {
			return o, fmt.Errorf("--tags / --tag 不能与文件名或 --search 同时使用")
		}
		return o, nil
	}
	if len(pos) > 1 {
		return o, fmt.Errorf("只能指定一个文件名")
	}
	if len(pos) == 1 {
		o.name = pos[0]
	}
	if o.name == "" && o.search == "" {
		return o, fmt.Errorf("缺少文件名或 --search")
	}
	return o, nil
}

// ---------------------------------------------------------------- vault

type appConfig struct {
	Vaults    []struct{ Path string } `json:"vaults"`
	LastVault string                  `json:"lastVault"`
	Settings  struct {
		InboxFolder *string `json:"inboxFolder"`
		Language    string  `json:"language"`
	} `json:"settings"`
}

// 读取 DNotes 的 config.json（开发版在 userData/dnotes，打包版可能在 userData/DNotes），取最近修改的那个
func loadConfig() (*appConfig, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	var best *appConfig
	var bestMod int64
	for _, name := range []string{"dnotes", "DNotes"} {
		p := filepath.Join(dir, name, "config.json")
		st, err := os.Stat(p)
		if err != nil || (best != nil && st.ModTime().UnixNano() <= bestMod) {
			continue
		}
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var c appConfig
		if json.Unmarshal(b, &c) != nil {
			continue
		}
		best, bestMod = &c, st.ModTime().UnixNano()
	}
	if best == nil {
		return nil, fmt.Errorf("找不到 DNotes 配置（%s/dnotes/config.json），请用 --vault 指定", dir)
	}
	return best, nil
}

func resolveVault(flag string) (string, error) {
	if flag != "" {
		return checkDir(flag)
	}
	cfg, err := loadConfig()
	if err != nil {
		return "", err
	}
	// 当前目录在某个已知 vault 内：用最深的那个
	if cwd, err := os.Getwd(); err == nil {
		best := ""
		for _, v := range cfg.Vaults {
			if v.Path != "" && within(v.Path, cwd) && len(v.Path) > len(best) {
				best = v.Path
			}
		}
		if best != "" {
			return checkDir(best)
		}
	}
	if cfg.LastVault == "" {
		return "", fmt.Errorf("DNotes 还没有打开过 vault，请用 --vault 指定")
	}
	return checkDir(cfg.LastVault)
}

func within(root, p string) bool {
	r, err := filepath.Rel(root, p)
	return err == nil && r != ".." && !strings.HasPrefix(r, ".."+string(filepath.Separator))
}

func checkDir(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	if st, err := os.Stat(abs); err != nil || !st.IsDir() {
		return "", fmt.Errorf("vault 目录不存在: %s", abs)
	}
	return abs, nil
}

// ---------------------------------------------------------------- 文件

func markdownFiles(root string) ([]string, error) {
	var out []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // 跳过无权限等错误
		}
		if p == root {
			return nil
		}
		name := d.Name()
		if strings.HasPrefix(name, ".") || ignoredDirs[name] {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.IsDir() && mdExt.MatchString(name) {
			out = append(out, p)
		}
		return nil
	})
	sort.Strings(out)
	return out, err
}

func stem(p string) string { return mdExt.ReplaceAllString(filepath.Base(p), "") }

// 按文件名匹配（忽略目录、不区分大小写、.md 可省略）；没有精确匹配时退化为包含匹配
func matchName(files []string, name string) []string {
	q := stem(name)
	var exact, partial []string
	for _, f := range files {
		s := stem(f)
		switch {
		case strings.EqualFold(s, q):
			exact = append(exact, f)
		case strings.Contains(strings.ToLower(s), strings.ToLower(q)):
			partial = append(partial, f)
		}
	}
	if len(exact) > 0 {
		return exact
	}
	return partial
}

// ---------------------------------------------------------------- 输出

const (
	cHeader = "\x1b[1;36m"
	cPath   = "\x1b[35m"
	cLine   = "\x1b[32m"
	cMatch  = "\x1b[1;31m"
	cReset  = "\x1b[0m"
)

func isTerminal() bool {
	st, err := os.Stdout.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}

func useColor() bool { return os.Getenv("NO_COLOR") == "" && isTerminal() }

func paint(on bool, code, s string) string {
	if !on {
		return s
	}
	return code + s + cReset
}

func rel(root, p string) string {
	r, err := filepath.Rel(root, p)
	if err != nil {
		return p
	}
	return filepath.ToSlash(r)
}

func show(root string, files []string, color bool) {
	multi := len(files) > 1
	for i, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			fmt.Fprintf(os.Stderr, "dnote: %v\n", err)
			continue
		}
		if multi {
			if i > 0 {
				fmt.Println()
			}
			fmt.Println(paint(color, cHeader, "==> "+rel(root, f)+" <=="))
		}
		os.Stdout.Write(b)
		// 文件末尾没有换行时补一个（多文件分隔需要；输出到终端时避免 zsh 显示 %），管道输出单文件保持原样
		if (multi || isTerminal()) && len(b) > 0 && b[len(b)-1] != '\n' {
			fmt.Println()
		}
	}
}

func search(root string, files []string, query string, color bool) bool {
	re := regexp.MustCompile("(?i)" + regexp.QuoteMeta(query))
	found := false
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		r := rel(root, f)
		for n, line := range strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n") {
			if !re.MatchString(line) {
				continue
			}
			found = true
			if color {
				line = re.ReplaceAllStringFunc(line, func(s string) string { return cMatch + s + cReset })
			}
			fmt.Printf("%s:%s: %s\n", paint(color, cPath, r), paint(color, cLine, fmt.Sprint(n+1)), line)
		}
	}
	return found
}

// ---------------------------------------------------------------- 标签
// 规则与 electron/main.cjs、src/lib/tags.ts 保持一致：frontmatter 的 tags/tag + 正文 #标签（跳过代码块、行内代码、纯数字）

const tagPrefixChars = ",.;:!?，。、；：！？（【「『\"'*>"

var (
	fmRe       = regexp.MustCompile(`^---\r?\n((?s).*?)\r?\n---(?:\r?\n|$)`)
	fmTagKey   = regexp.MustCompile(`(?i)^tags?\s*:\s*(.*)$`)
	fmListItem = regexp.MustCompile(`^\s*-\s+`)
	fenceRe    = regexp.MustCompile("^\\s*(```+|~~~+)")
	inlineCode = regexp.MustCompile("`[^`]*`")
	tagBody    = regexp.MustCompile(`^[\p{L}\p{N}_/-]+`)
	tagSplit   = regexp.MustCompile(`[,，\s]+`)
	allDigits  = regexp.MustCompile(`^[\d/]+$`)
)

func cleanTag(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, `"'`)
	s = strings.TrimPrefix(s, "#")
	return strings.Trim(s, "/")
}

func validTag(t string) bool { return t != "" && !allDigits.MatchString(t) }

func isTagPrefix(r rune) bool {
	return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\f' || r == '\v' || r == '\u00a0' || r == '\u3000' || strings.ContainsRune(tagPrefixChars, r)
}

func extractTags(text string) []string {
	var out []string
	body := text
	if m := fmRe.FindStringSubmatchIndex(text); m != nil {
		lines := regexp.MustCompile(`\r?\n`).Split(text[m[2]:m[3]], -1)
		for i := 0; i < len(lines); i++ {
			km := fmTagKey.FindStringSubmatch(lines[i])
			if km == nil {
				continue
			}
			if v := strings.TrimSpace(km[1]); v != "" {
				v = strings.TrimSuffix(strings.TrimPrefix(v, "["), "]")
				out = append(out, tagSplit.Split(v, -1)...)
			} else {
				for i+1 < len(lines) && fmListItem.MatchString(lines[i+1]) {
					i++
					out = append(out, fmListItem.ReplaceAllString(lines[i], ""))
				}
			}
		}
		body = text[m[1]:]
	}
	fence := ""
	for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
		if f := fenceRe.FindStringSubmatch(line); f != nil {
			if fence == "" {
				fence = f[1][:1]
			} else if f[1][:1] == fence {
				fence = ""
			}
			continue
		}
		if fence != "" {
			continue
		}
		s := inlineCode.ReplaceAllString(line, " ")
		var prev rune = -1
		for i, r := range s {
			if r == '#' && (prev == -1 || isTagPrefix(prev)) {
				if b := tagBody.FindString(s[i+1:]); b != "" {
					out = append(out, b)
				}
			}
			prev = r
		}
	}
	seen := map[string]bool{}
	var tags []string
	for _, t := range out {
		t = cleanTag(t)
		if validTag(t) && !seen[t] {
			seen[t] = true
			tags = append(tags, t)
		}
	}
	return tags
}

// 无参数时列出全部标签；指定 filter 时列出带该标签（含子标签）的笔记。大小写不敏感
type tagEntry struct {
	name  string
	files map[string]bool
}

// 标签索引：小写标签 -> 显示名 + 文件集合（大小写不同的标签合并）
func tagIndex(files []string) map[string]*tagEntry {
	index := map[string]*tagEntry{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, t := range extractTags(string(b)) {
			k := strings.ToLower(t)
			if index[k] == nil {
				index[k] = &tagEntry{name: t, files: map[string]bool{}}
			}
			index[k].files[f] = true
		}
	}
	return index
}

// 带该标签（含子标签）的文件，按相对路径排序
func filesWithTag(root string, index map[string]*tagEntry, tag string) []string {
	q := strings.ToLower(cleanTag(tag))
	hit := map[string]bool{}
	for k, e := range index {
		if k == q || strings.HasPrefix(k, q+"/") {
			for f := range e.files {
				hit[f] = true
			}
		}
	}
	list := make([]string, 0, len(hit))
	for f := range hit {
		list = append(list, rel(root, f))
	}
	sort.Strings(list)
	return list
}

func listTags(root string, files []string, filter string, color bool) bool {
	index := tagIndex(files)
	if filter == "" {
		keys := make([]string, 0, len(index))
		for k := range index {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			fmt.Printf("%s %s\n", paint(color, cPath, "#"+index[k].name), paint(color, cLine, fmt.Sprint(len(index[k].files))))
		}
		return len(keys) > 0
	}
	list := filesWithTag(root, index, filter)
	q := strings.ToLower(cleanTag(filter))
	for _, f := range list {
		fmt.Println(f)
	}
	if len(list) == 0 {
		fmt.Fprintf(os.Stderr, "dnote: 没有带 #%s 标签的笔记\n", q)
	}
	return len(list) > 0
}

// ---------------------------------------------------------------- 草稿

// 草稿目录：读 DNotes 设置里的 inboxFolder；未设置时按语言取默认值（与 src/lib/settings.ts 一致）
func inboxFolder() string {
	cfg, err := loadConfig()
	if err == nil && cfg.Settings.InboxFolder != nil {
		f := strings.Trim(*cfg.Settings.InboxFolder, "/")
		// 与应用一致：仍是另一种语言的默认值时换成当前语言的默认值
		if cfg.Settings.Language == "en" && f == "草稿" {
			return "Drafts"
		}
		if cfg.Settings.Language != "en" && f == "Drafts" {
			return "草稿"
		}
		return f
	}
	if err == nil && cfg.Settings.Language == "en" {
		return "Drafts"
	}
	return "草稿"
}

func capture(root string, words []string) {
	text := strings.Join(words, " ")
	if text == "" {
		b, err := io.ReadAll(os.Stdin)
		if err != nil {
			fail(err)
		}
		text = string(b)
	}
	p, err := createDraft(root, text)
	if err != nil {
		fail(err)
	}
	fmt.Println(rel(root, p))
}

// 在草稿目录新建一条以时间命名的草稿，返回绝对路径
func createDraft(root, text string) (string, error) {
	if strings.TrimSpace(text) == "" {
		return "", fmt.Errorf("草稿内容为空")
	}
	if !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	dir := filepath.Join(root, filepath.FromSlash(inboxFolder()))
	if !within(root, dir) {
		return "", fmt.Errorf("草稿目录不在 vault 内: %s", dir)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	base := time.Now().Format("2006-01-02 150405")
	for i := 0; ; i++ {
		name := base + ".md"
		if i > 0 {
			name = fmt.Sprintf("%s %d.md", base, i)
		}
		p := filepath.Join(dir, name)
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, err = f.WriteString(text)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		return p, err
	}
}
