// dnote mcp — 以 MCP（Model Context Protocol）服务器方式运行：stdin/stdout 上逐行收发 JSON-RPC 2.0。
// 让 AI 客户端（Claude Code、Claude Desktop 等）读写 vault 中的笔记。
//
//	claude mcp add dnotes -- dnote mcp [--vault <路径>] [--read-only]
//
// 所有路径都是 vault 相对路径（正斜杠），必须留在 vault 内，且不能进入隐藏目录 / ignoredDirs。
// 删除不会真正删掉文件，而是移到 vault 的 .trash/ 下（DNotes 已将其加入 .gitignore）。
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const mcpProtocolVersion = "2025-06-18"

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type mcpTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	write       bool
	run         func(s *mcpServer, args map[string]any) (string, error)
}

type mcpServer struct {
	root     string
	readOnly bool
	tools    []*mcpTool
}

func runMCP(args []string) {
	vault, readOnly := "", false
	for i := 0; i < len(args); i++ {
		key, val, hasVal := strings.Cut(args[i], "=")
		switch key {
		case "--read-only":
			readOnly = true
		case "--vault", "-v":
			if !hasVal {
				if i+1 >= len(args) {
					fail(fmt.Errorf("%s 需要一个参数", key))
				}
				i++
				val = args[i]
			}
			vault = val
		case "-h", "--help":
			fmt.Print(usage)
			os.Exit(0)
		default:
			fail(fmt.Errorf("mcp: 未知参数: %s", args[i]))
		}
	}
	root, err := resolveVault(vault)
	if err != nil {
		fail(err)
	}
	s := &mcpServer{root: root, readOnly: readOnly, tools: mcpTools()}
	fmt.Fprintf(os.Stderr, "dnote mcp: vault=%s read-only=%v\n", root, readOnly)
	s.serve()
}

// 逐行读取请求；通知（无 id）不回复
func (s *mcpServer) serve() {
	in := bufio.NewReader(os.Stdin)
	out := json.NewEncoder(os.Stdout)
	for {
		line, err := in.ReadBytes('\n')
		if len(strings.TrimSpace(string(line))) > 0 {
			var req rpcRequest
			if jerr := json.Unmarshal(line, &req); jerr != nil {
				out.Encode(rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32700, "parse error"}})
			} else if resp := s.handle(req); resp != nil {
				out.Encode(resp)
			}
		}
		if err != nil {
			return // EOF：客户端断开
		}
	}
}

func (s *mcpServer) handle(req rpcRequest) *rpcResponse {
	isNotify := len(req.ID) == 0 || string(req.ID) == "null"
	ok := func(result any) *rpcResponse {
		if isNotify {
			return nil
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: result}
	}
	bad := func(code int, msg string) *rpcResponse {
		if isNotify {
			return nil
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{code, msg}}
	}
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		json.Unmarshal(req.Params, &p)
		ver := p.ProtocolVersion
		if ver == "" {
			ver = mcpProtocolVersion
		}
		return ok(map[string]any{
			"protocolVersion": ver,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "dnotes", "version": "0.1.0"},
			"instructions": "DNotes Markdown 笔记库（vault: " + s.root + "）。路径均为 vault 相对路径，使用正斜杠，例如 \"工作/周报.md\"。" +
				"写入前建议先 read_note；草稿用 capture；删除会移到 .trash/。",
		})
	case "ping":
		return ok(map[string]any{})
	case "tools/list":
		list := []*mcpTool{}
		for _, t := range s.tools {
			if !t.write || !s.readOnly {
				list = append(list, t)
			}
		}
		return ok(map[string]any{"tools": list})
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return bad(-32602, "invalid params")
		}
		var tool *mcpTool
		for _, t := range s.tools {
			if t.Name == p.Name {
				tool = t
			}
		}
		if tool == nil {
			return bad(-32602, "unknown tool: "+p.Name)
		}
		text, err := "", error(nil)
		if tool.write && s.readOnly {
			err = errors.New("服务器以 --read-only 运行，不允许写入")
		} else {
			if p.Arguments == nil {
				p.Arguments = map[string]any{}
			}
			text, err = tool.run(s, p.Arguments)
		}
		if err != nil {
			return ok(map[string]any{"content": []map[string]any{{"type": "text", "text": err.Error()}}, "isError": true})
		}
		return ok(map[string]any{"content": []map[string]any{{"type": "text", "text": text}}})
	default:
		if strings.HasPrefix(req.Method, "notifications/") {
			return nil
		}
		return bad(-32601, "method not found: "+req.Method)
	}
}

// ---------------------------------------------------------------- 参数与路径

func argStr(a map[string]any, k string) string {
	if v, ok := a[k].(string); ok {
		return v
	}
	return ""
}

func argInt(a map[string]any, k string, def int) int {
	if v, ok := a[k].(float64); ok && v > 0 {
		return int(v)
	}
	return def
}

func argBool(a map[string]any, k string) bool {
	v, _ := a[k].(bool)
	return v
}

func needStr(a map[string]any, k string) (string, error) {
	v := argStr(a, k)
	if strings.TrimSpace(v) == "" {
		return "", fmt.Errorf("缺少参数 %s", k)
	}
	return v, nil
}

// vault 相对路径 -> 绝对路径；拒绝绝对路径、越出 vault、隐藏目录和 ignoredDirs（与 main.cjs 的 resolveIn 同理）
func (s *mcpServer) resolve(relPath string) (string, error) {
	r := strings.ReplaceAll(strings.TrimSpace(relPath), "\\", "/")
	if r == "" {
		return "", errors.New("路径为空")
	}
	if strings.HasPrefix(r, "/") || filepath.IsAbs(r) || filepath.VolumeName(r) != "" {
		return "", fmt.Errorf("必须是 vault 相对路径: %s", relPath)
	}
	r = path.Clean(r)
	if r == "." || r == ".." || strings.HasPrefix(r, "../") {
		return "", fmt.Errorf("路径不在 vault 内: %s", relPath)
	}
	for seg := range strings.SplitSeq(r, "/") {
		if strings.HasPrefix(seg, ".") || ignoredDirs[seg] {
			return "", fmt.Errorf("不允许访问该路径: %s", relPath)
		}
	}
	abs := filepath.Join(s.root, filepath.FromSlash(r))
	if !within(s.root, abs) {
		return "", fmt.Errorf("路径不在 vault 内: %s", relPath)
	}
	return abs, nil
}

// 写入用路径：没有 Markdown 扩展名时补 .md
func (s *mcpServer) resolveNote(relPath string) (string, error) {
	r := strings.TrimSpace(relPath)
	if !mdExt.MatchString(r) {
		r += ".md"
	}
	return s.resolve(r)
}

// 读取用：先按路径找，找不到再按文件名匹配（与 CLI 的 dnote <文件名> 相同规则）
func (s *mcpServer) findNote(q string) (string, error) {
	if abs, err := s.resolve(q); err == nil {
		if st, e := os.Stat(abs); e == nil && !st.IsDir() {
			return abs, nil
		}
		if !mdExt.MatchString(abs) {
			if st, e := os.Stat(abs + ".md"); e == nil && !st.IsDir() {
				return abs + ".md", nil
			}
		}
	}
	files, _ := markdownFiles(s.root)
	m := matchName(files, path.Base(strings.ReplaceAll(q, "\\", "/")))
	switch len(m) {
	case 0:
		return "", fmt.Errorf("没有找到笔记: %s", q)
	case 1:
		return m[0], nil
	}
	list := make([]string, len(m))
	for i, f := range m {
		list[i] = rel(s.root, f)
	}
	return "", fmt.Errorf("匹配到多篇笔记，请指定完整路径:\n%s", strings.Join(list, "\n"))
}

// 先写临时文件再改名，避免 DNotes 的文件监视读到写了一半的内容
func writeAtomic(abs, content string) error {
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return err
	}
	mode := fs.FileMode(0o644)
	if st, err := os.Stat(abs); err == nil {
		mode = st.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(abs), ".dnote-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.WriteString(content); err == nil {
		err = tmp.Chmod(mode)
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), abs)
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// 限定在某个目录下的笔记（folder 为空 = 整个 vault）
func (s *mcpServer) notesIn(folder string) ([]string, error) {
	files, err := markdownFiles(s.root)
	if err != nil || strings.TrimSpace(folder) == "" {
		return files, err
	}
	dir, err := s.resolve(folder)
	if err != nil {
		return nil, err
	}
	out := files[:0]
	for _, f := range files {
		if within(dir, f) {
			out = append(out, f)
		}
	}
	return out, nil
}

// ---------------------------------------------------------------- 工具

func schema(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func prop(typ, desc string) map[string]any { return map[string]any{"type": typ, "description": desc} }

func mcpTools() []*mcpTool {
	return []*mcpTool{
		{
			Name:        "list_notes",
			Description: "列出 vault 中的 Markdown 笔记，按最后修改时间倒序。每行：路径<TAB>修改时间。",
			InputSchema: schema(map[string]any{
				"folder": prop("string", "只列出该目录（vault 相对路径）下的笔记，默认整个 vault"),
				"limit":  prop("integer", "最多返回条数，默认 50"),
				"offset": prop("integer", "跳过前 N 条，用于分页，默认 0"),
			}),
			run: toolListNotes,
		},
		{
			Name:        "read_note",
			Description: "读取一篇笔记的完整内容。path 可以是 vault 相对路径，也可以只写文件名（.md 可省略）。",
			InputSchema: schema(map[string]any{"path": prop("string", "笔记路径或文件名")}, "path"),
			run:         toolReadNote,
		},
		{
			Name:        "search_notes",
			Description: "在笔记中全文搜索，每行输出 路径:行号: 内容。文件名命中也会列出。",
			InputSchema: schema(map[string]any{
				"query":      prop("string", "搜索词"),
				"regex":      prop("boolean", "按正则表达式（Go RE2 语法）搜索，默认 false"),
				"match_case": prop("boolean", "区分大小写，默认 false"),
				"folder":     prop("string", "只在该目录下搜索"),
				"limit":      prop("integer", "最多返回匹配行数，默认 200"),
			}, "query"),
			run: toolSearch,
		},
		{
			Name:        "list_tags",
			Description: "列出所有标签（frontmatter tags + 正文 #标签）及笔记数量。",
			InputSchema: schema(map[string]any{}),
			run:         toolListTags,
		},
		{
			Name:        "notes_by_tag",
			Description: "列出带某标签的笔记（包含子标签，例如 工作 包含 工作/会议）。",
			InputSchema: schema(map[string]any{"tag": prop("string", "标签，# 可省略")}, "tag"),
			run:         toolNotesByTag,
		},
		{
			Name:        "create_note",
			Description: "新建笔记（文件已存在时报错）。缺少扩展名时自动补 .md，上级目录自动创建。",
			InputSchema: schema(map[string]any{
				"path":    prop("string", "vault 相对路径，例如 工作/周报.md"),
				"content": prop("string", "Markdown 内容"),
			}, "path"),
			write: true,
			run:   toolCreateNote,
		},
		{
			Name:        "write_note",
			Description: "修改已存在的笔记：mode=overwrite 用 content 替换全文，mode=append 追加到末尾。新建请用 create_note。",
			InputSchema: schema(map[string]any{
				"path":    prop("string", "vault 相对路径"),
				"content": prop("string", "Markdown 内容"),
				"mode":    map[string]any{"type": "string", "enum": []string{"overwrite", "append"}, "description": "默认 overwrite"},
			}, "path", "content"),
			write: true,
			run:   toolWriteNote,
		},
		{
			Name:        "capture",
			Description: "在草稿目录新建一条以当前时间命名的草稿，适合随手记录。",
			InputSchema: schema(map[string]any{"text": prop("string", "草稿内容")}, "text"),
			write:       true,
			run:         toolCapture,
		},
		{
			Name:        "move_note",
			Description: "移动或重命名笔记 / 目录（目标已存在时报错）。",
			InputSchema: schema(map[string]any{
				"from": prop("string", "原 vault 相对路径"),
				"to":   prop("string", "新 vault 相对路径；笔记缺少扩展名时自动补 .md"),
			}, "from", "to"),
			write: true,
			run:   toolMove,
		},
		{
			Name:        "delete_note",
			Description: "删除笔记或目录：移动到 vault 的 .trash/ 目录下（可手动恢复），不会真正删除。",
			InputSchema: schema(map[string]any{"path": prop("string", "vault 相对路径")}, "path"),
			write:       true,
			run:         toolDelete,
		},
	}
}

func toolListNotes(s *mcpServer, a map[string]any) (string, error) {
	files, err := s.notesIn(argStr(a, "folder"))
	if err != nil {
		return "", err
	}
	type item struct {
		path string
		mod  time.Time
	}
	items := make([]item, 0, len(files))
	for _, f := range files {
		if st, err := os.Stat(f); err == nil {
			items = append(items, item{rel(s.root, f), st.ModTime()})
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].mod.After(items[j].mod) })
	offset, limit := argInt(a, "offset", 0), argInt(a, "limit", 50)
	if offset > len(items) {
		offset = len(items)
	}
	end := min(offset+limit, len(items))
	var b strings.Builder
	for _, it := range items[offset:end] {
		fmt.Fprintf(&b, "%s\t%s\n", it.path, it.mod.Format("2006-01-02 15:04"))
	}
	fmt.Fprintf(&b, "(%d-%d / 共 %d 篇)", min(offset+1, end), end, len(items))
	return b.String(), nil
}

func toolReadNote(s *mcpServer, a map[string]any) (string, error) {
	q, err := needStr(a, "path")
	if err != nil {
		return "", err
	}
	abs, err := s.findNote(q)
	if err != nil {
		return "", err
	}
	b, err := os.ReadFile(abs)
	if err != nil {
		return "", err
	}
	return "--- " + rel(s.root, abs) + " ---\n" + string(b), nil
}

func toolSearch(s *mcpServer, a map[string]any) (string, error) {
	q, err := needStr(a, "query")
	if err != nil {
		return "", err
	}
	pat := q
	if !argBool(a, "regex") {
		pat = regexp.QuoteMeta(q)
	}
	if !argBool(a, "match_case") {
		pat = "(?i)" + pat
	}
	re, err := regexp.Compile(pat)
	if err != nil {
		return "", fmt.Errorf("正则表达式无效: %v", err)
	}
	files, err := s.notesIn(argStr(a, "folder"))
	if err != nil {
		return "", err
	}
	limit := argInt(a, "limit", 200)
	var b strings.Builder
	n := 0
	for _, f := range files {
		r := rel(s.root, f)
		if re.MatchString(stem(f)) {
			fmt.Fprintf(&b, "%s: (文件名匹配)\n", r)
		}
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for i, line := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
			if !re.MatchString(line) {
				continue
			}
			if n >= limit {
				fmt.Fprintf(&b, "…已达到 %d 行上限，请缩小范围或增大 limit\n", limit)
				return b.String(), nil
			}
			fmt.Fprintf(&b, "%s:%d: %s\n", r, i+1, line)
			n++
		}
	}
	if b.Len() == 0 {
		return "没有匹配", nil
	}
	return b.String(), nil
}

func toolListTags(s *mcpServer, _ map[string]any) (string, error) {
	files, err := markdownFiles(s.root)
	if err != nil {
		return "", err
	}
	index := tagIndex(files)
	keys := make([]string, 0, len(index))
	for k := range index {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		fmt.Fprintf(&b, "#%s %d\n", index[k].name, len(index[k].files))
	}
	if b.Len() == 0 {
		return "没有标签", nil
	}
	return b.String(), nil
}

func toolNotesByTag(s *mcpServer, a map[string]any) (string, error) {
	tag, err := needStr(a, "tag")
	if err != nil {
		return "", err
	}
	files, err := markdownFiles(s.root)
	if err != nil {
		return "", err
	}
	list := filesWithTag(s.root, tagIndex(files), tag)
	if len(list) == 0 {
		return "没有带 #" + cleanTag(tag) + " 标签的笔记", nil
	}
	return strings.Join(list, "\n"), nil
}

func toolCreateNote(s *mcpServer, a map[string]any) (string, error) {
	p, err := needStr(a, "path")
	if err != nil {
		return "", err
	}
	abs, err := s.resolveNote(p)
	if err != nil {
		return "", err
	}
	if exists(abs) {
		return "", fmt.Errorf("已存在: %s（修改请用 write_note）", rel(s.root, abs))
	}
	if err := writeAtomic(abs, argStr(a, "content")); err != nil {
		return "", err
	}
	return "已创建 " + rel(s.root, abs), nil
}

func toolWriteNote(s *mcpServer, a map[string]any) (string, error) {
	p, err := needStr(a, "path")
	if err != nil {
		return "", err
	}
	abs, err := s.resolveNote(p)
	if err != nil {
		return "", err
	}
	old, err := os.ReadFile(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("不存在: %s（新建请用 create_note）", rel(s.root, abs))
		}
		return "", err
	}
	content := argStr(a, "content")
	switch argStr(a, "mode") {
	case "", "overwrite":
	case "append":
		if len(old) > 0 && old[len(old)-1] != '\n' {
			content = "\n" + content
		}
		content = string(old) + content
	default:
		return "", errors.New("mode 只能是 overwrite 或 append")
	}
	if err := writeAtomic(abs, content); err != nil {
		return "", err
	}
	return "已保存 " + rel(s.root, abs), nil
}

func toolCapture(s *mcpServer, a map[string]any) (string, error) {
	text, err := needStr(a, "text")
	if err != nil {
		return "", err
	}
	p, err := createDraft(s.root, text)
	if err != nil {
		return "", err
	}
	return "已创建草稿 " + rel(s.root, p), nil
}

func toolMove(s *mcpServer, a map[string]any) (string, error) {
	from, err := needStr(a, "from")
	if err != nil {
		return "", err
	}
	to, err := needStr(a, "to")
	if err != nil {
		return "", err
	}
	src, err := s.resolve(from)
	if err != nil {
		return "", err
	}
	st, err := os.Stat(src)
	if err != nil {
		return "", fmt.Errorf("不存在: %s", from)
	}
	var dst string
	if !st.IsDir() && mdExt.MatchString(src) {
		dst, err = s.resolveNote(to)
	} else {
		dst, err = s.resolve(to)
	}
	if err != nil {
		return "", err
	}
	if src == dst {
		return "路径未变化", nil
	}
	if within(src, dst) {
		return "", errors.New("不能移动到自身内部")
	}
	if exists(dst) {
		return "", fmt.Errorf("目标已存在: %s", rel(s.root, dst))
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(src, dst); err != nil {
		return "", err
	}
	return "已移动 " + rel(s.root, src) + " -> " + rel(s.root, dst), nil
}

func toolDelete(s *mcpServer, a map[string]any) (string, error) {
	p, err := needStr(a, "path")
	if err != nil {
		return "", err
	}
	src, err := s.resolve(p)
	if err != nil {
		return "", err
	}
	if !exists(src) {
		return "", fmt.Errorf("不存在: %s", p)
	}
	r := rel(s.root, src)
	dst := filepath.Join(s.root, ".trash", filepath.FromSlash(r))
	if exists(dst) { // 回收站已有同名：加时间后缀
		ext := filepath.Ext(dst)
		dst = strings.TrimSuffix(dst, ext) + " " + time.Now().Format("20060102-150405") + ext
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(src, dst); err != nil {
		return "", err
	}
	return "已移到回收站 " + rel(s.root, dst), nil
}
