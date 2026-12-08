const pad = (n) => String(n).padStart(2, '0')

export function activate(dnote) {
  dnote.command('date', (ctx) => {
    const d = new Date()
    ctx.editor.insert(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })
  dnote.command('time', (ctx) => {
    const d = new Date()
    ctx.editor.insert(`${pad(d.getHours())}:${pad(d.getMinutes())}`)
  })
}
