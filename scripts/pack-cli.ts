/** 把命令行工具单独打成安装包，由网页提供下载，也用来发布到 npm。它只是服务的客户端，没有任何依赖，从网页安装时不需要访问 npm 源 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const FILES = ['cli', 'version.js']

const REPO = 'https://github.com/Asra-cyber/aipage'
const README = `# aipage-cli

[aipage](${REPO}) 的命令行工具，给 AI 用来写文档：用 HTML 写出和飞书文档一样的内容，在网页上预览，再转成真正的飞书文档。

它是网站的客户端，要先部署 aipage：

\`\`\`bash
curl -fsSL https://raw.githubusercontent.com/Asra-cyber/aipage/main/deploy.sh | sh
npm install -g aipage-cli
\`\`\`

然后告诉 AI：“用 aipage 写一篇文档，先运行 aipage guide 看写作说明”。

\`\`\`bash
aipage guide                # 写作说明
aipage check page.html      # 检查格式
aipage push page.html       # 保存并得到网页地址
aipage publish page.html    # 转成飞书文档
\`\`\`

网站在别的地址时，先运行 \`aipage login --url <地址>\`。这是个人项目，不是飞书官方产品。
`

const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const stage = mkdtempSync(join(tmpdir(), 'aipage-cli-'))
try {
  for (const file of FILES) cpSync(join(ROOT, 'dist', file), join(stage, 'dist', file), { recursive: true })
  cpSync(join(ROOT, 'LICENSE'), join(stage, 'LICENSE'))
  const manifest = {
    name: 'aipage-cli',
    version,
    description: '写出和飞书文档一样的 HTML，并转成飞书文档',
    license: 'MIT',
    type: 'module',
    engines: { node: '>=20.11' },
    bin: { aipage: 'dist/cli/index.js' },
    keywords: ['feishu', 'lark', 'docs', 'html', 'markdown', 'ai', 'agent', 'cli'],
    homepage: `${REPO}#readme`,
    repository: { type: 'git', url: `git+${REPO}.git` },
    bugs: `${REPO}/issues`,
    // 写明公开源，电脑上配置了其他 npm 源时也不会发错地方
    publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' },
  }
  writeFileSync(join(stage, 'README.md'), README)
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2))
  // 部署时外层也是 npm pack，它的命令行选项会通过环境变量传进来，需要去掉
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('npm_config_')))
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json'], { cwd: stage, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  renameSync(join(stage, filename), join(ROOT, 'dist/aipage-cli.tgz'))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
