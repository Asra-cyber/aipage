/** 把命令行工具单独打成安装包，由网页提供下载。它只是服务的客户端，没有任何依赖，安装时不需要访问 npm 源 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const FILES = ['cli', 'version.js']

const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const stage = mkdtempSync(join(tmpdir(), 'aipage-cli-'))
try {
  for (const file of FILES) cpSync(join(ROOT, 'dist', file), join(stage, 'dist', file), { recursive: true })
  cpSync(join(ROOT, 'LICENSE'), join(stage, 'LICENSE'))
  const manifest = {
    name: 'aipage',
    version,
    description: '写出和飞书文档一样的 HTML，并转成飞书文档',
    license: 'MIT',
    type: 'module',
    engines: { node: '>=20.11' },
    bin: { 'aipage': 'dist/cli/index.js' },
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2))
  // 部署时外层也是 npm pack，它的命令行选项会通过环境变量传进来，需要去掉
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('npm_config_')))
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json'], { cwd: stage, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  renameSync(join(stage, filename), join(ROOT, 'dist/aipage-cli.tgz'))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
