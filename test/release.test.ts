import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withHeadline } from '../scripts/release-headline.ts'

const link = '([756f708](https://github.com/Asra-cyber/aipage/commit/756f708d7ed026a0815e3cd65416d35dab416a49))'
const notes = (sections: string) => `\n---\n\n\n## [1.2.0](https://github.com/Asra-cyber/aipage/compare/v1.1.1...v1.2.0) (2026-12-24)\n\n\n${sections}\n\n---\nThis PR was generated with Release Please.`

test('发版 PR 的开头写这次更新了什么，更新日志原样保留', () => {
  const rest = notes(`### 新功能\n\n* 一条命令更新 ${link}\n\n\n### 修复\n\n* **cli:** 复制按钮失败 ${link}\n* 登录报错 (http) ${link}, closes [#5](https://github.com/Asra-cyber/aipage/issues/5)`)
  assert.equal(withHeadline(`旧的开头${rest}`), `新功能：一条命令更新\n修复：复制按钮失败；登录报错 (http)${rest}`)
})

test('改动很多时开头只列前两项', () => {
  const rest = notes(`### 修复\n\n${['一', '二', '三', '四'].map((name) => `* ${name} ${link}`).join('\n')}`)
  assert.equal(withHeadline(`旧的开头${rest}`), `修复：一；二，等 4 项${rest}`)
})

test('认不出更新日志时不改正文', () => {
  assert.equal(withHeadline('手写的说明'), '手写的说明')
  assert.equal(withHeadline(`开头${notes('')}`), `开头${notes('')}`)
})
