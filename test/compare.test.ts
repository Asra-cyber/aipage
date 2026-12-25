import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compare } from '../src/review/compare.ts'

const page = (body: string, title = '标题') => `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body>\n${body}\n</body></html>`
/** 写成一行：-删- +加+，前面是小节 */
const show = (before: string, after: string) => {
  const { edits, moved, restyled } = compare(before, after)
  return { edits: edits.map((e) => `${e.place && `[${e.place}] `}${e.parts.map(([k, text]) => (k === 'same' ? text : k === 'cut' ? `-${text}-` : `+${text}+`)).join('')}`), moved, restyled }
}

describe('修改历史里的对比', () => {
  it('只列有变化的段落，并写明在哪一节', () => {
    const before = page('<h1>背景</h1>\n<p>没变的一段。</p>\n<h1>计划</h1>\n<p>预计三周完成，由两个人负责。</p>\n<p>最后一段。</p>')
    assert.deepEqual(show(before, before.replace('三周', '两周')), { edits: ['[计划] 预计-三-+两+周完成，由两个人负责。'], moved: 0, restyled: 0 })
  })

  it('整段新增、删掉和重写', () => {
    const before = page('<h1>甲</h1>\n<p>第一段讲的是入口。</p>\n<p>第二段讲的是退出。</p>\n<ul><li>一条</li></ul>')
    assert.deepEqual(show(before, before.replace('<ul>', '<p>新写的一段内容。</p>\n<ul>')).edits, ['[甲] +新写的一段内容。+'])
    assert.deepEqual(show(before, before.replace('<p>第二段讲的是退出。</p>\n', '')).edits, ['[甲] -第二段讲的是退出。-'])
    // 几乎没有相同的字，不逐字比，先列旧的再列新的；很短的放在一行
    const rewritten = '完全不同的内容，和原来相比已经看不出任何联系，读起来就是新写的一整段话，篇幅也更长'
    assert.deepEqual(show(before, before.replace('第二段讲的是退出。', rewritten)).edits, ['[甲] -第二段讲的是退出。-', `[甲] +${rewritten}+`])
    assert.deepEqual(show(before, before.replace('一条', '另写的内容')).edits, ['[甲] -一条-+另写的内容+'])
  })

  it('标题、表格和图片的变化', () => {
    const before = page('<h1>数据</h1>\n<table><tr><th>项目</th><th>数量</th></tr><tr><td>安卓</td><td>12</td></tr></table>\n<img src="a.png" alt="架构图">')
    assert.deepEqual(show(before, before.replace('>12<', '>15<').replace('a.png', 'b.png').replace('<title>标题', '<title>新标题')).edits, ['+新+标题', '[数据] -12-+15+', '[数据] -（图片：架构图）-', '[数据] +（图片：架构图）+'])
  })

  it('只换位置、只改格式的不当成重写', () => {
    const before = page('<p>第一段文字写在这里。</p>\n<p>第二段文字放在后面。</p>\n<p>第三段又是别的内容。</p>')
    const swapped = page('<p>第二段文字放在后面。</p>\n<p>第三段又是别的内容。</p>\n<p>第一段文字写在这里。</p>')
    assert.deepEqual(show(before, swapped), { edits: [], moved: 1, restyled: 0 })
    assert.deepEqual(show(before, before.replace('第二段文字放在后面', '第二段<b>文字</b>放在后面')), { edits: [], moved: 0, restyled: 1 })
    assert.deepEqual(show(before, before), { edits: [], moved: 0, restyled: 0 })
  })

  it('很长的段落只留改动前后的几个字', () => {
    const long = '这是一段很长的说明文字，'.repeat(20)
    const [edit] = show(page(`<p>${long}数量是三个。${long}</p>`), page(`<p>${long}数量是五个。${long}</p>`)).edits
    assert.match(edit!, /^…[^…]{24}-三-\+五\+[^…]{24}…$/)
  })
})
