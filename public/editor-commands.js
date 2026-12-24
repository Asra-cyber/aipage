// 编辑器的操作：转换格式、列表、回车和退格、插入内容
import { baseKeymap, chainCommands, createParagraphNear, deleteSelection, exitCode, lift, liftEmptyBlock, newlineInCode, setBlockType, splitBlock, toggleMark, wrapIn } from 'prosemirror-commands'
import { redo, undo } from 'prosemirror-history'
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules'
import { Fragment } from 'prosemirror-model'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { NodeSelection, Selection, TextSelection } from 'prosemirror-state'
import { canJoin } from 'prosemirror-transform'
import { addRowAfter, goToNextCell, isInTable, selectedRect } from 'prosemirror-tables'
import { schema } from './editor-schema.js'

const n = schema.nodes
export const ITEMS = { bullet_list: n.list_item, ordered_list: n.list_item, todo_list: n.todo_item }

/** 依次执行几个命令，合成一步，撤销时一起撤销 */
export const chain = (...commands) => (state, dispatch) => {
  const { tr } = state
  let now = state
  let done = false
  for (const command of commands) {
    command(now, (step) => {
      step.steps.forEach((s) => tr.step(s))
      now = now.apply(step)
      done = true
    })
  }
  if (done) dispatch?.(tr.setSelection(Selection.fromJSON(tr.doc, now.selection.toJSON())).scrollIntoView())
  return done
}

/** 光标所在的、由 match 指定的祖先 */
export function ancestor($pos, match) {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth)
    if (match(node)) return { node, depth, pos: $pos.before(depth), start: $pos.start(depth) }
  }
  return undefined
}
const isItem = (node) => node.type === n.list_item || node.type === n.todo_item
/** 光标在列表项自己的那行文字里，而不是它下面的内容里 */
export const itemAt = ($pos) => ($pos.depth > 1 && isItem($pos.node(-1)) && $pos.index(-1) === 0 ? $pos.node(-1).type : undefined)
/** 电子表格和多维表格的单元格只能写文字 */
export const inData = (state) => Boolean(ancestor(state.selection.$from, (node) => node.type === n.table && node.attrs.kind))

// ───────────────────────── 转换格式 ─────────────────────────

/** 先从列表里出来，才能变成标题、代码等 */
const leaveList = (state, dispatch) => {
  const steps = []
  let now = state
  for (let type = itemAt(now.selection.$from); type && steps.length < 9; type = itemAt(now.selection.$from)) {
    let moved = false
    liftListItem(type)(now, (tr) => {
      steps.push(...tr.steps)
      now = now.apply(tr)
      moved = true
    })
    if (!moved) break
  }
  if (!steps.length) return false
  const { tr } = state
  steps.forEach((s) => tr.step(s))
  dispatch?.(tr.setSelection(Selection.fromJSON(tr.doc, now.selection.toJSON())))
  return true
}

/** 折叠的标题行只能在正文和各级标题之间换 */
const setSummary = (level) => (state, dispatch) => {
  const found = ancestor(state.selection.$from, (node) => node.type === n.summary)
  if (!found) return false
  dispatch?.(state.tr.setNodeAttribute(found.pos, 'level', level))
  return true
}

export const toText = chainCommands(setSummary(0), (state, dispatch) => chain(leaveList, setBlockType(n.paragraph))(state, dispatch))
export const toHeading = (level) => chainCommands(setSummary(level), (state, dispatch) => {
  const { parent } = state.selection.$from
  return parent.type === n.heading && parent.attrs.level === level ? setBlockType(n.paragraph)(state, dispatch) : chain(leaveList, setBlockType(n.heading, { level }))(state, dispatch)
})
export const toCode = (state, dispatch) => (state.selection.$from.parent.type === n.code_block ? setBlockType(n.paragraph)(state, dispatch) : chain(leaveList, setBlockType(n.code_block))(state, dispatch))

export function toList(name) {
  const type = n[name]
  return (state, dispatch) => {
    const { $from, $to } = state.selection
    const range = $from.blockRange($to, (node) => node.type.name in ITEMS)
    if (!range || !itemAt($from)) return chain(setBlockType(n.paragraph), wrapInList(type), joinLists)(state, dispatch)
    if (range.parent.type === type) return liftListItem(ITEMS[name])(state, dispatch)
    // 只转换选中的几项，前后的留在原来的列表里
    const list = range.parent
    const items = []
    list.forEach((item) => items.push(item))
    const before = items.slice(0, range.startIndex)
    const after = items.slice(range.endIndex)
    const parts = [
      before.length && list.copy(Fragment.from(before)),
      type.create(null, items.slice(range.startIndex, range.endIndex).map((item) => ITEMS[name].create(null, item.content))),
      after.length && list.type.create(list.type === n.ordered_list ? { start: list.attrs.start + before.length } : null, after),
    ].filter(Boolean)
    if (dispatch) {
      const pos = range.$from.before(range.depth)
      const { tr } = state
      const { anchor, head } = state.selection
      const shift = before.length ? 2 : 0
      tr.replaceWith(pos, pos + list.nodeSize, parts)
      dispatch(tr.setSelection(TextSelection.create(tr.doc, anchor + shift, head + shift)).scrollIntoView())
    }
    return true
  }
}
/** 转换后和前后同类的列表连起来 */
const joinLists = (state, dispatch) => {
  const list = ancestor(state.selection.$from, (node) => node.type.name in ITEMS)
  if (!list) return false
  const { tr } = state
  const end = list.pos + list.node.nodeSize
  const same = (pos) => {
    const $pos = state.doc.resolve(pos)
    return $pos.nodeBefore?.type === $pos.nodeAfter?.type && canJoin(state.doc, pos)
  }
  if (same(end)) tr.join(end)
  if (same(list.pos)) tr.join(list.pos)
  if (!tr.docChanged) return false
  dispatch?.(tr)
  return true
}

const wrapper = (type, attrs) => (state, dispatch) => {
  const found = ancestor(state.selection.$from, (node) => node.type === type)
  return found ? lift(state, dispatch) : wrapIn(type, attrs)(state, dispatch)
}
export const toQuote = wrapper(n.blockquote)
export const toCallout = wrapper(n.callout)

export const setAlign = (align) => (state, dispatch) => {
  const { tr, selection } = state
  if (selection.node?.type === n.image) tr.setNodeAttribute(selection.from, 'align', align || 1)
  else {
    state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (node.type === n.paragraph || node.type === n.heading) tr.setNodeAttribute(pos, 'align', align)
    })
  }
  if (!tr.docChanged) return false
  dispatch?.(tr)
  return true
}

/** 换颜色。c 为 0 时去掉 */
export const setTint = (name, c) => (state, dispatch) => {
  const { from, to, empty } = state.selection
  const type = schema.marks[name]
  const { tr } = state
  if (empty) c ? tr.addStoredMark(type.create({ c })) : tr.removeStoredMark(type)
  else {
    tr.removeMark(from, to, type)
    if (c) tr.addMark(from, to, type.create({ c }))
  }
  dispatch?.(tr)
  return true
}

// ───────────────────────── 回车、退格、Tab ─────────────────────────

const cursorIn = (state, type) => state.selection.empty && state.selection.$from.parent.type === type

/** 标题和折叠的标题行里按回车，后面的文字移到正文开头 */
const enterFromHead = (state, dispatch, view) => {
  const { $from } = state.selection
  const type = $from.parent.type
  if (type !== n.title && type !== n.summary) return false
  if (dispatch) {
    const tr = state.tr.deleteSelection()
    const $at = tr.selection.$from
    const rest = $at.parent.content.cut($at.parentOffset)
    tr.delete($at.pos, $at.end())
    const after = tr.doc.resolve($at.pos).after()
    const closed = type === n.summary && !view?.nodeDOM($from.before(-1))?.classList.contains('is-open')
    // 收起时另起一段，展开时写进折叠里面
    const pos = type === n.title ? after : closed ? tr.doc.resolve(after).after() : after + 1
    tr.insert(pos, n.paragraph.create(null, rest))
    dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView())
  }
  return true
}

/** 数据表格里按回车到下一行，最后一行时加一行 */
const enterInData = (state, dispatch, view) => {
  if (!inData(state) || !isInTable(state)) return false
  const rect = selectedRect(state)
  if (rect.bottom >= rect.map.height) {
    if (!addRowAfter(state, dispatch)) return false
    state = view.state
  }
  const { map, tableStart, table } = selectedRect(state)
  const cell = tableStart + map.positionAt(rect.bottom, rect.left, table)
  view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(cell + 1))).scrollIntoView())
  return true
}

/** 光标在开头时退格，先去掉格式，再和上一段合并 */
const backspaceAtStart = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset > 0) return false
  const { parent } = $from
  const { tr } = state
  const send = (next) => {
    dispatch?.(next.scrollIntoView())
    return true
  }
  if (parent.type === n.title) return true
  if (parent.type === n.heading || (parent.type === n.code_block && !parent.content.size)) return setBlockType(n.paragraph)(state, dispatch)
  if (parent.type === n.summary) {
    // 去掉折叠，里面的内容留在原处
    const { attrs, content } = parent
    const pos = $from.before(-1)
    const details = $from.node(-1)
    const head = attrs.level ? n.heading.create({ level: attrs.level, id: attrs.id, align: attrs.align, bg: attrs.bg }, content) : n.paragraph.create(null, content)
    tr.replaceWith(pos, pos + details.nodeSize, Fragment.from(head).append(details.child(1).content))
    return send(tr.setSelection(TextSelection.create(tr.doc, pos + 1)))
  }
  if (parent.type !== n.paragraph) return false
  if (parent.attrs.bg || parent.attrs.indent) return send(tr.setNodeMarkup($from.before(), null, { ...parent.attrs, bg: 0, indent: false }))
  const item = itemAt($from)
  if (item) return liftListItem(item)(state, dispatch)
  const outer = $from.node(-1)
  if ((outer.type === n.callout || outer.type === n.blockquote) && $from.index(-1) === 0) return lift(state, dispatch)
  // 正文第一段和标题合并
  if ($from.depth === 1 && $from.index(0) === 1) {
    const title = state.doc.firstChild
    const text = parent.textContent
    const end = title.nodeSize - 1
    if (state.doc.childCount > 2) tr.delete($from.before(), $from.after())
    else tr.delete($from.start(), $from.end())
    if (text) tr.insertText(text, end)
    return send(tr.setSelection(TextSelection.create(tr.doc, end)))
  }
  return false
}

/** 上一段是图片、表格等时，空的一段直接删掉；不是空的就选中它 */
const backspaceAfterBlock = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset > 0 || $from.parent.type !== n.paragraph) return false
  const before = state.doc.resolve($from.before()).nodeBefore
  if (!before || before.isTextblock || before.type.name in ITEMS) return false
  if (!$from.parent.content.size && $from.node(-1).childCount > 1) {
    const tr = state.tr.delete($from.before(), $from.after())
    const at = $from.before() - before.nodeSize
    dispatch?.(tr.setSelection(before.isAtom || before.type === n.table || before.type === n.grid ? NodeSelection.create(tr.doc, at) : Selection.near(tr.doc.resolve($from.before()), -1)).scrollIntoView())
    return true
  }
  if (!before.isAtom && before.type !== n.table && before.type !== n.grid) return false
  dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $from.before() - before.nodeSize)).scrollIntoView())
  return true
}

const setIndent = (indent) => (state, dispatch) => {
  const { $from } = state.selection
  if ($from.parent.type !== n.paragraph || $from.parent.attrs.indent === indent || itemAt($from) || isInTable(state)) return false
  dispatch?.(state.tr.setNodeAttribute($from.before(), 'indent', indent))
  return true
}
const codeIndent = (out) => (state, dispatch) => {
  const { $from, $to } = state.selection
  if ($from.parent.type !== n.code_block || !$from.sameParent($to)) return false
  if (state.selection.empty && !out) {
    dispatch?.(state.tr.insertText('  '))
    return true
  }
  // 选中几行时一起缩进
  const { tr } = state
  const text = $from.parent.textContent
  const first = text.lastIndexOf('\n', $from.parentOffset - 1) + 1
  const starts = [first]
  for (let i = text.indexOf('\n', first); i >= 0 && i < $to.parentOffset; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  for (const at of starts.reverse()) {
    const pos = $from.start() + at
    if (!out) tr.insertText('  ', pos)
    else {
      const spaces = text.slice(at).match(/^ {1,2}/)?.[0].length ?? 0
      if (spaces) tr.delete(pos, pos + spaces)
    }
  }
  dispatch?.(tr)
  return true
}
/** 最后一个单元格里按 Tab，加一行再过去 */
const nextCell = (state, dispatch, view) => {
  if (!isInTable(state)) return false
  if (goToNextCell(1)(state, dispatch)) return true
  addRowAfter(state, dispatch)
  return goToNextCell(1)(view.state, dispatch)
}

/** 代码块在最后时，按向下键到新的一段 */
const downFromCode = (state, dispatch) => {
  const { $from } = state.selection
  if (!cursorIn(state, n.code_block) || $from.parentOffset < $from.parent.content.size || $from.index(-1) < $from.node(-1).childCount - 1) return false
  return exitCode(state, dispatch)
}
const toggleDone = (state, dispatch) => {
  const item = ancestor(state.selection.$from, (node) => node.type === n.todo_item)
  if (!item) return false
  dispatch?.(state.tr.setNodeAttribute(item.pos, 'done', !item.node.attrs.done))
  return true
}
const lineBreak = (state, dispatch) => {
  if (state.selection.$from.parent.type === n.title || inData(state)) return true
  dispatch?.(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView())
  return true
}

/** 选中的文字全都有这种样式。只有一部分有时，再点一次是补全而不是去掉 */
export const covered = (state, type) => {
  const { from, to } = state.selection
  let all = true
  let any = false
  state.doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (!node.isText || !parent.type.allowsMarkType(type)) return
    any = true
    all &&= Boolean(type.isInSet(node.marks))
  })
  return any && all
}
export const toggle = (type) => toggleMark(type, null, { removeWhenPresent: false })

export const KEYS = {
  ...baseKeymap,
  Enter: chainCommands(enterFromHead, enterInData, splitListItem(n.list_item), splitListItem(n.todo_item, { done: false }), newlineInCode, createParagraphNear, liftEmptyBlock, splitBlock),
  'Shift-Enter': chainCommands(newlineInCode, lineBreak),
  'Mod-Enter': chainCommands(exitCode, toggleDone),
  Backspace: chainCommands(deleteSelection, backspaceAtStart, backspaceAfterBlock, baseKeymap.Backspace),
  Tab: chainCommands(codeIndent(false), sinkListItem(n.list_item), sinkListItem(n.todo_item), nextCell, setIndent(true), () => true),
  'Shift-Tab': chainCommands(codeIndent(true), (state, dispatch) => Boolean(itemAt(state.selection.$from)) && liftListItem(itemAt(state.selection.$from))(state, dispatch), goToNextCell(-1), setIndent(false), () => true),
  ArrowDown: downFromCode,
  'Mod-b': toggle(schema.marks.strong),
  'Mod-i': toggle(schema.marks.em),
  'Mod-u': toggle(schema.marks.underline),
  'Mod-Shift-x': toggle(schema.marks.strike),
  'Mod-e': toggle(schema.marks.code),
  'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
  'Mod-Alt-0': toText,
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`Mod-Alt-${level}`, toHeading(level)])),
  'Mod-Shift-7': toList('ordered_list'), 'Mod-Shift-8': toList('bullet_list'), 'Mod-Shift-9': toList('todo_list'),
}

// ───────────────────────── 边写边转换 ─────────────────────────

/** **文字** 这样的写法，输完后面的标记就变成格式。里面原有的样式保留 */
const markRule = (pattern, type, size) => new InputRule(pattern, (state, [, before], start, end) => {
  const from = start + before.length
  if (type !== schema.marks.code && state.doc.rangeHasMark(from, end, schema.marks.code)) return null
  // 最后一个字符还没有写进来，所以后面要删的比前面少一个
  const tr = state.tr.delete(end - size + 1, end).delete(from, from + size)
  return tr.addMark(from, end - size * 2 + 1, type.create()).removeStoredMark(type)
})

/** 列表项里不再套列表，表格的数据单元格里只写文字 */
const plainOnly = (rule) => {
  const { handler } = rule
  rule.handler = (state, match, start, end) => (inData(state) || state.doc.resolve(start).parent.type !== n.paragraph ? null : handler(state, match, start, end))
  return rule
}

export const RULES = inputRules({
  rules: [
    ...[
      textblockTypeInputRule(/^(#{1,6})\s$/, n.heading, (match) => ({ level: match[1].length })),
      textblockTypeInputRule(/^(?:```|···)([\w+#-]*)\s$/, n.code_block),
      wrappingInputRule(/^\s*([-*+])\s$/, n.bullet_list),
      wrappingInputRule(/^(\d+)[.．、]\s$/, n.ordered_list, (match) => ({ start: Number(match[1]) }), (match, node) => node.childCount + node.attrs.start === Number(match[1])),
      wrappingInputRule(/^(?:\[ ?\]|【】)\s$/, n.todo_list),
      wrappingInputRule(/^\s*[>》]\s$/, n.blockquote),
      new InputRule(/^(?:---|———?)$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start)
        if (itemAt($start)) return null
        const tr = state.tr.delete(start, end)
        tr.insert($start.before(), n.divider.create())
        return tr
      }),
    ].map(plainOnly),
    markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, schema.marks.strong, 2),
    markRule(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, schema.marks.em, 1),
    markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, schema.marks.strike, 2),
    markRule(/(^|[^`])`([^`]+)`$/, schema.marks.code, 1),
    new InputRule(/(^|[^$\\])\$([^$\s](?:[^$]*[^$\s])?)\$$/, (state, [, before, tex], start, end) => (/\d/.test(tex[0]) && !/[\\^_=+*/]/.test(tex) ? null : state.tr.replaceWith(start + before.length, end, n.equation.create({ tex })))),
  ],
})

// ───────────────────────── 插入 ─────────────────────────

/** 飞书文档对嵌套的限制，和 src/format/parse.ts 里的一致。不在表里的容器什么都能放 */
const TEXTUAL = ['paragraph', 'heading', 'bullet_list', 'ordered_list', 'todo_list', 'details', 'blockquote']
const ALLOWED = {
  table_cell: (name) => name !== 'table' && name !== 'base',
  table_header: (name) => name !== 'table' && name !== 'base',
  column: (name) => name !== 'grid' && name !== 'base',
  callout: (name) => TEXTUAL.includes(name),
  blockquote: (name) => [...TEXTUAL.slice(0, -1), 'code_block', 'image', 'file', 'divider', 'grid', 'iframe'].includes(name),
}
export const allowedIn = (container, name) => ALLOWED[container]?.(name) ?? true
export const allowed = (state, name) => {
  const { $from } = state.selection
  return !inData(state) && $from.parent.type !== n.title && $from.parent.type !== n.summary && allowedIn($from.node(-1).type.name, name)
}

/** 在光标处放入一块内容。所在的段落是空的就换掉它，否则放在它后面。at 是上传前记下的位置 */
export function insertBlock(view, nodes, at) {
  const { tr, doc, selection } = view.state
  const list = [nodes].flat()
  const $from = at === undefined ? selection.$from : doc.resolve(at)
  let from = $from.pos
  let to = from
  if (selection instanceof NodeSelection && at === undefined) from = to = selection.to
  else if ($from.parent.isTextblock) {
    const replace = $from.parent.type === n.paragraph && !$from.parent.content.size && !itemAt($from)
    from = replace ? $from.before() : $from.after()
    to = $from.after()
  }
  tr.replaceWith(from, to, list)
  const end = from + list.reduce((size, node) => size + node.nodeSize, 0)
  if (list[0].isAtom) {
    // 图片等后面留一段可以继续写
    if (!tr.doc.resolve(end).nodeAfter) tr.insert(end, n.paragraph.create())
    tr.setSelection(Selection.near(tr.doc.resolve(end)))
  } else tr.setSelection(Selection.near(tr.doc.resolve(from + 1)))
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

const cell = (type, text = '', attrs) => type.create(attrs, n.paragraph.create(null, text ? schema.text(text) : null))
const row = (cells) => n.table_row.create(null, cells)
const colwidth = [270]
export const NEW = {
  table: () => n.table.create(null, [0, 1, 2].map((r) => row([0, 1, 2].map(() => cell(r ? n.table_cell : n.table_header, '', { colwidth }))))),
  sheet: () => n.table.create({ kind: 'sheet' }, [row(['项目', '数量', '金额'].map((t) => cell(n.table_header, t))), ...[0, 1].map(() => row([0, 1, 2].map(() => cell(n.table_cell)))), row(['合计', '=SUM(B2:B3)', '=SUM(C2:C3)'].map((t) => cell(n.table_cell, t)))]),
  base: () => n.table.create({ kind: 'base' }, [row([['任务', 'text'], ['状态', 'select'], ['截止日期', 'date']].map(([t, field]) => cell(n.table_header, t, { field }))), ...[0, 1].map(() => row([0, 1, 2].map(() => cell(n.table_cell))))]),
  grid: (count) => n.grid.create(null, Array.from({ length: count }, (_, i) => n.column.create({ ratio: Math.floor(100 / count) + (i < 100 % count ? 1 : 0) }, n.paragraph.create()))),
  details: () => n.details.create({ open: false }, [n.summary.create(), n.nest.create(null, n.paragraph.create())]),
}
