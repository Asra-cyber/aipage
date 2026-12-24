import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { toMarkdown } from '../src/format/markdown.ts'
import { parseCloudDoc } from '../src/format/parse.ts'
import { readSource } from '../src/format/source.ts'
import { page } from './helpers.ts'

const markdown = (body: string) =>
  toMarkdown(parseCloudDoc(readSource(page(body)), 'Asia/Shanghai'), { timeZone: 'Asia/Shanghai', file: (source) => ('svg' in source ? 'images/图.svg' : `images/${source.ref.split('/').pop()}`) })
    .replace(/^# 测试\n\n/, '').trimEnd()

describe('下载成 Markdown', () => {
  it('标题顺延一级，列表和待办按层级缩进', () => {
    assert.equal(markdown('<h1>一</h1><h9>深</h9><ul><li>a<ul><li>b<p>段</p></li></ul></li><li>c</li></ul><ol start="9"><li>i</li><li>j<ul><li>k</li></ul></li></ol><checkbox done="true">完成</checkbox><checkbox>没有</checkbox>'),
      '## 一\n\n###### 深\n\n- a\n  - b\n\n    段\n- c\n\n9. i\n10. j\n    - k\n\n- [x] 完成\n- [ ] 没有')
  })

  it('加粗紧挨着中文时也能正常显示', () => {
    // 标准的 Markdown 里 **重点：**内容 不会加粗
    assert.equal(markdown('<p><strong>重点：</strong>内容<strong>（注）</strong><em>斜 </em>x</p>'), '**重点**：内容（**注**）*斜* x')
    assert.equal(markdown('<p>用<strong><code>a</code></strong>试</p>'), '用<strong>`a`</strong>试')
    assert.equal(markdown('<p><a href="https://a.com/(x)"><strong>链接</strong></a>和<a href="#x">跳转</a></p>'), '[**链接**](<https://a.com/(x)>)和跳转')
  })

  it('会被当成标记的文字要转义', () => {
    assert.equal(markdown('<p>a*b* _c_ snake_case &lt;b&gt; [x](y) $5</p><p># 不是标题</p><p>1. 不是列表<br>- 也不是</p>'), 'a\\*b\\* \\_c\\_ snake_case \\<b> \\[x](y) \\$5\n\n\\# 不是标题\n\n1\\. 不是列表\\\n\\- 也不是')
    assert.equal(markdown('<pre lang="js"><code>```\nx</code></pre>'), '````javascript\n```\nx\n````')
  })

  it('表格：没有表头时补一行，合并的内容写在第一格，竖线和换行不会破坏表格', () => {
    assert.equal(markdown('<table><tr><td colspan="2">a|b</td></tr><tr><td>c<br>d</td><td><ul><li>e</li><li>f</li></ul></td></tr></table>'), '|  |  |\n| --- | --- |\n| a\\|b |  |\n| c<br>d | • e<br>• f |')
    assert.equal(markdown('<table type="sheet"><tr><th>项</th><th>数</th></tr><tr><td>甲</td><td>2</td></tr><tr><td>合计</td><td>=SUM(B2:B2)*2</td></tr></table>'), '| 项 | 数 |\n| --- | ---: |\n| 甲 | 2 |\n| 合计 | 4 |')
  })

  it('没有对应写法的版式换成接近的', () => {
    assert.equal(markdown('<callout emoji="💡"><p>提示</p><p>第二段</p></callout><grid><column><p>左</p></column><column><p>右</p></column></grid><details><summary>更多 &lt;b&gt;</summary><p>内容</p></details>'),
      '> 💡 提示\n>\n> 第二段\n\n左\n\n右\n\n<details>\n<summary>更多 &lt;b&gt;</summary>\n\n内容\n\n</details>')
    assert.equal(markdown('<p><latex>x^2</latex></p><p>行内 <latex>y</latex></p><whiteboard type="mermaid">graph LR</whiteboard><svg width="9"></svg><img src="./a b.png" caption="说[明]">'),
      '$$\nx^2\n$$\n\n行内 $y$\n\n```mermaid\ngraph LR\n```\n\n![](images/图.svg)\n\n![说\\[明\\]](<images/a b.png>)')
  })
})
