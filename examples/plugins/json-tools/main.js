// JSON Tools: a reference DNotes plugin.
// Every command works on the selection, or on the whole note when nothing is selected.

/** Strip a surrounding ```json fence so a fenced block can be selected as a whole. */
function unfence(text) {
  const m = /^(\s*```[\w-]*\n)([\s\S]*?)(\n```\s*)$/.exec(text)
  return m ? { head: m[1], body: m[2], tail: m[3] } : { head: '', body: text, tail: '' }
}

function withJson(fn) {
  return (text) => {
    const { head, body, tail } = unfence(text)
    return head + fn(JSON.parse(body)) + tail
  }
}

export function activate(dnote) {
  dnote.command('format', async (ctx) => {
    const cfg = (await dnote.settings.get()) ?? { indent: 2 }
    ctx.editor.transformSelectionOrDoc(withJson((v) => JSON.stringify(v, null, cfg.indent)))
  })

  dnote.command('minify', (ctx) => {
    ctx.editor.transformSelectionOrDoc(withJson((v) => JSON.stringify(v)))
  })

  dnote.command('validate', (ctx) => {
    const text = ctx.editor.getSelection() || ctx.editor.getText()
    try {
      JSON.parse(unfence(text).body)
      dnote.notice(dnote.language === 'zh' ? 'JSON 有效' : 'Valid JSON')
    } catch (e) {
      dnote.notice(e.message, 'error')
    }
  })
}
