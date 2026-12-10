import { Fragment, type ReactNode } from 'react'

// The agents' answers, written in Markdown: headings, bullet and numbered
// lists, tables, quotes, **bold**, *italics* and links. It builds React
// elements, never raw HTML, so nothing in an answer can run in the page.
// Code formatting is shown as plain words: these answers are for people.

type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'table'; head: string[]; rows: string[][] }
  | { t: 'quote'; text: string }
  | { t: 'hr' }

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
const isRule = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const BULLET = /^\s*(?:[-*•+])\s+/
const NUMBER = /^\s*\d+[.)]\s+/

function blocks(src: string): Block[] {
  const lines = src.replace(/\r/g, '').replace(/```[a-z]*\n?/gi, '').split('\n')
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const h = /^\s*(#{1,4})\s+(.*)$/.exec(line)
    if (h) { out.push({ t: 'h', level: h[1].length, text: h[2] }); i++; continue }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push({ t: 'hr' }); i++; continue }
    if (line.includes('|') && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = cells(line), rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      out.push({ t: 'table', head, rows })
      continue
    }
    if (BULLET.test(line) || NUMBER.test(line)) {
      const kind = BULLET.test(line) ? 'ul' : 'ol', re = kind === 'ul' ? BULLET : NUMBER
      const items: string[] = []
      while (i < lines.length && (re.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (re.test(lines[i])) items.push(lines[i].replace(re, ''))
        else items[items.length - 1] += ' ' + lines[i].trim()
        i++
      }
      out.push({ t: kind, items })
      continue
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push({ t: 'quote', text: q.join(' ') })
      continue
    }
    const p: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*#{1,4}\s/.test(lines[i]) && !BULLET.test(lines[i]) && !NUMBER.test(lines[i]) && !/^\s*>/.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && isRule(lines[i + 1]))) p.push(lines[i++].trim())
    out.push({ t: 'p', text: p.join(' ') })
  }
  return out
}

// **bold**, __bold__, *italic*, _italic_, `words`, [text](https://…), bare https links
const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*?\*|(?<![\w])_[^_\s][^_]*?_(?![\w])|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\)|https?:\/\/[^\s)<>]+[^\s).,;:!?<>'"])/g

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0, k = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index))
    const s = m[0]
    if (s.startsWith('**') || s.startsWith('__')) out.push(<strong key={k++}>{inline(s.slice(2, -2))}</strong>)
    else if (s.startsWith('`')) out.push(s.slice(1, -1))
    else if (s.startsWith('[')) {
      const label = s.slice(1, s.indexOf(']('))
      out.push(<a key={k++} href={m[2]} target="_blank" rel="noopener noreferrer">{label}</a>)
    } else if (s.startsWith('http')) {
      out.push(<a key={k++} href={s} target="_blank" rel="noopener noreferrer">{s.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a>)
    } else out.push(<em key={k++}>{inline(s.slice(1, -1))}</em>)
    last = m.index! + s.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Md({ text, caret }: { text: string; caret?: boolean }) {
  const bs = blocks(text)
  return (
    <div className="md">
      {bs.map((b, i) => {
        const end = caret && i === bs.length - 1 ? <span className="caret-blink" aria-hidden="true" /> : null
        switch (b.t) {
          case 'h': { const H = (b.level <= 2 ? 'h3' : 'h4') as 'h3' | 'h4'; return <H key={i}>{inline(b.text)}{end}</H> }
          case 'p': return <p key={i} className={i === 0 ? 'lead' : undefined}>{inline(b.text)}{end}</p>
          case 'quote': return <blockquote key={i}>{inline(b.text)}{end}</blockquote>
          case 'hr': return <hr key={i} />
          case 'ul': case 'ol': {
            const L = b.t
            return <L key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}{j === b.items.length - 1 ? end : null}</li>)}</L>
          }
          case 'table': return (
            <Fragment key={i}>
              <div className="md-table"><table>
                {b.head.some((c) => c.trim()) && <thead><tr>{b.head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>}
                <tbody>{b.rows.map((r, j) => <tr key={j}>{b.head.map((_, x) => <td key={x}>{inline(r[x] ?? '')}</td>)}</tr>)}</tbody>
              </table></div>{end}
            </Fragment>
          )
        }
      })}
      {!bs.length && caret && <span className="caret-blink" aria-hidden="true" />}
    </div>
  )
}

// The answer as plain text, for the copy button: Markdown marks removed.
export function plain(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/(?<![\w*])\*([^*\n]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)').replace(/^\s*#{1,4}\s+/gm, '').trim()
}
