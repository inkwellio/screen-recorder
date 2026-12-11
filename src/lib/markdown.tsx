import { lexer, type Token, type Tokens } from 'marked'
import { useMemo, type ReactNode } from 'react'

/**
 * Markdown for the teleprompter. marked only tokenises; every token is turned into a React
 * element here, so nothing in a script (raw HTML, <script>, event handlers) is ever injected
 * into the page. Links render as plain text: the prompter is for reading, not clicking.
 */

const OPTIONS = { gfm: true, breaks: true } as const

/**
 * Chinese scripts often write headings as "#开场" or with a full-width "＃", which strict
 * Markdown treats as plain text (it requires "# 开场"). Normalise those lines into real
 * headings before parsing; fenced code blocks are left exactly as written.
 */
export function normalizeHeadings(source: string): string {
  let fenced = false
  return source
    .split('\n')
    .map((line) => {
      if (/^ {0,3}(```|~~~)/.test(line)) {
        fenced = !fenced
        return line
      }
      if (fenced) return line
      return line.replace(/^( {0,3})([#＃]{1,6})(?![#＃])[ \t　]*(?=\S)/, (_match, indent: string, marks: string) => `${indent}${'#'.repeat(marks.length)} `)
    })
    .join('\n')
}

function parse(source: string): Token[] {
  return lexer(normalizeHeadings(source), OPTIONS)
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }

/** marked escapes some token text (code spans, escapes); React escapes again, so undo it once. */
function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
}

function inline(tokens: Token[] | undefined, keyPrefix: string): ReactNode[] {
  if (!tokens) return []
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'strong':
        return <strong key={key}>{inline((token as Tokens.Strong).tokens, key)}</strong>
      case 'em':
        return <em key={key}>{inline((token as Tokens.Em).tokens, key)}</em>
      case 'del':
        return <del key={key}>{inline((token as Tokens.Del).tokens, key)}</del>
      case 'codespan':
        return <code key={key}>{decode((token as Tokens.Codespan).text)}</code>
      case 'br':
        return <br key={key} />
      case 'link':
        return <span key={key} className="md-link">{inline((token as Tokens.Link).tokens, key)}</span>
      case 'image':
        return <span key={key} className="md-image">[图片{(token as Tokens.Image).text ? `：${(token as Tokens.Image).text}` : ''}]</span>
      case 'text': {
        const text = token as Tokens.Text
        return text.tokens ? <span key={key}>{inline(text.tokens, key)}</span> : decode(text.text)
      }
      case 'escape':
        return decode((token as Tokens.Escape).text)
      default:
        // Inline HTML and anything unknown is shown as the literal text the author typed.
        return 'raw' in token ? token.raw : ''
    }
  })
}

function blocks(tokens: Token[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'space':
        return null
      case 'heading': {
        const heading = token as Tokens.Heading
        const level = Math.min(3, Math.max(1, heading.depth))
        const Tag = `h${level}` as 'h1' | 'h2' | 'h3'
        return <Tag key={key}>{inline(heading.tokens, key)}</Tag>
      }
      case 'paragraph':
        return <p key={key}>{inline((token as Tokens.Paragraph).tokens, key)}</p>
      case 'text': {
        const text = token as Tokens.Text
        return <span key={key}>{text.tokens ? inline(text.tokens, key) : decode(text.text)}</span>
      }
      case 'list': {
        const list = token as Tokens.List
        const items = list.items.map((item, itemIndex) => (
          <li key={`${key}-${itemIndex}`}>
            {item.task && <span className="md-task">{item.checked ? '☑' : '☐'} </span>}
            {blocks(item.tokens, `${key}-${itemIndex}`)}
          </li>
        ))
        return list.ordered
          ? <ol key={key} start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined}>{items}</ol>
          : <ul key={key}>{items}</ul>
      }
      case 'blockquote':
        return <blockquote key={key}>{blocks((token as Tokens.Blockquote).tokens, key)}</blockquote>
      case 'hr':
        return <hr key={key} />
      case 'code':
        return <pre key={key}><code>{(token as Tokens.Code).text}</code></pre>
      case 'table': {
        const table = token as Tokens.Table
        return (
          <table key={key}>
            <thead>
              <tr>{table.header.map((cell, c) => <th key={c}>{inline(cell.tokens, `${key}-h${c}`)}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, c) => <td key={c}>{inline(cell.tokens, `${key}-${r}-${c}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        )
      }
      default:
        // Block HTML and anything unknown: show what was typed, as text.
        return 'raw' in token ? <p key={key}>{token.raw}</p> : null
    }
  })
}

export function MarkdownView({ source, className }: { source: string; className?: string }) {
  const tree = useMemo(() => blocks(parse(source), 'md'), [source])
  return <div className={className ? `md ${className}` : 'md'}>{tree}</div>
}

function collect(tokens: Token[] | undefined, out: string[]): void {
  for (const token of tokens ?? []) {
    if (token.type === 'list') {
      for (const item of (token as Tokens.List).items) collect(item.tokens, out)
    } else if (token.type === 'table') {
      const table = token as Tokens.Table
      for (const cell of table.header) collect(cell.tokens, out)
      for (const row of table.rows) for (const cell of row) collect(cell.tokens, out)
    } else if ('tokens' in token && Array.isArray(token.tokens)) {
      collect(token.tokens as Token[], out)
    } else if (token.type === 'text' || token.type === 'codespan' || token.type === 'escape' || token.type === 'code') {
      out.push(decode((token as Tokens.Text).text))
    } else if (token.type === 'br' || token.type === 'space') {
      out.push('\n')
    }
  }
}

/** The words a reader actually says: Markdown markup (#, **, -, >) removed. */
export function markdownPlainText(source: string): string {
  const out: string[] = []
  collect(parse(source), out)
  return out.join('')
}
