import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { scriptLength } from '../src/components/PrompterEditor'
import { MarkdownView, markdownPlainText } from '../src/lib/markdown'

const html = (source: string) => renderToStaticMarkup(createElement(MarkdownView, { source }))

describe('prompter markdown', () => {
  it('renders headings, emphasis, lists, quotes and rules', () => {
    const out = html('# 开场\n\n今天聊 **三件事**，*慢一点*，~~不说这个~~。\n\n- 第一\n- 第二\n\n1. 甲\n2. 乙\n\n> 看镜头\n\n---')
    assert.match(out, /<h1>开场<\/h1>/)
    assert.match(out, /<strong>三件事<\/strong>/)
    assert.match(out, /<em>慢一点<\/em>/)
    assert.match(out, /<del>不说这个<\/del>/)
    assert.match(out, /<ul><li>.*第一.*<\/li><li>.*第二.*<\/li><\/ul>/)
    assert.match(out, /<ol><li>.*甲.*<\/li>/)
    assert.match(out, /<blockquote><p>看镜头<\/p><\/blockquote>/)
    assert.match(out, /<hr\/>/)
  })

  it('treats "#开场", "##第一步" and full-width "＃" as headings, as Chinese scripts often write them', () => {
    assert.match(html('#开场'), /<h1>开场<\/h1>/)
    assert.match(html('##第一步'), /<h2>第一步<\/h2>/)
    assert.match(html('＃开场'), /<h1>开场<\/h1>/)
    assert.match(html('＃＃ 第二步'), /<h2>第二步<\/h2>/)
    assert.match(html('###　全角空格'), /<h3>全角空格<\/h3>/)
    assert.match(html('# 开场'), /<h1>开场<\/h1>/)
  })

  it('leaves # inside fenced code and mid-line # alone', () => {
    const out = html('```\n#不是标题\n```\n\n第 #1 名')
    assert.match(out, /<pre><code>#不是标题\n?<\/code><\/pre>/)
    assert.match(out, /<p>第 #1 名<\/p>/)
    assert.doesNotMatch(out, /<h1>/)
  })

  it('keeps single line breaks, as a script is usually written line by line', () => {
    assert.match(html('第一句\n第二句'), /第一句<br\/>第二句/)
  })

  it('never injects HTML from the script', () => {
    const out = html('<script>alert(1)</script>\n\n文字 <img src=x onerror="alert(1)"> 结尾\n\n[点我](javascript:alert(1))')
    assert.doesNotMatch(out, /<script/)
    assert.doesNotMatch(out, /<img/)
    assert.doesNotMatch(out, /href=/)
    assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.match(out, /<span class="md-link">点我<\/span>/)
  })

  it('shows code and special characters literally', () => {
    const out = html('用 `a < b && c` 判断')
    assert.match(out, /<code>a &lt; b &amp;&amp; c<\/code>/)
  })

  it('counts only the words read aloud', () => {
    assert.equal(markdownPlainText('# 标题\n\n**重点**和 *强调*'), '标题\n重点和 强调')
    assert.match(html('3. 丙\n4. 丁'), /<ol start="3">/)
    assert.equal(scriptLength('# 开场\n\n- 第一\n- 第二\n\n> 备注'), 8)
    assert.equal(scriptLength('大家好，\n\n欢迎 回来'), 8)
  })
})
