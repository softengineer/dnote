/** 子序列模糊匹配，返回分数（越大越好），-1 表示不匹配 */
export function fuzzy(q: string, s: string) {
  if (!q) return 0
  const ql = q.toLowerCase(), sl = s.toLowerCase()
  const idx = sl.indexOf(ql)
  if (idx >= 0) return 1000 - idx - s.length * 0.1 + (sl.lastIndexOf('/') < idx ? 200 : 0)
  let score = 0, j = 0, last = -2
  for (let i = 0; i < sl.length && j < ql.length; i++) {
    if (sl[i] === ql[j]) { score += last === i - 1 ? 5 : 1; last = i; j++ }
  }
  return j === ql.length ? score : -1
}
