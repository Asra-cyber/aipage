# aipage

[![CI](https://github.com/Asra-cyber/aipage/actions/workflows/ci.yml/badge.svg)](https://github.com/Asra-cyber/aipage/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/aipage-cli)](https://www.npmjs.com/package/aipage-cli) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

让 AI 写出和飞书文档一样的 HTML，写好后用开放接口转成飞书文档，转换过程不使用大模型。也可以关掉飞书文档模式，让 AI 自由排版。内置 7 套配色、6 种版式风格和 10 个模板。

*Let AI write Feishu/Lark-style documents in plain HTML, preview them in the browser, and convert them into real Feishu Docs through the open API, with no LLM involved in the conversion.*

![首页：左边是飞书文档，右边是自由排版](content/samples/images/home.webp)

> 这是个人项目，不是飞书官方产品，与飞书没有隶属关系。

需要 Node.js 24 或更高版本，支持 macOS 和 Linux。没有在 Windows 上测试过。

## 一键部署

```bash
curl -fsSL https://raw.githubusercontent.com/Asra-cyber/aipage/main/deploy.sh | sh
```

脚本会装好网站和后台服务，然后打开飞书的确认页。点一次确认，就自动创建好飞书应用、开通需要的权限，接着授权登录就能用了。

这条命令安装最新发布的版本。想用当前代码，在项目目录运行 `sh deploy.sh`。第一次打开时有两篇示例文档，不需要可以删掉。写作和预览不需要登录；暂时不想连接飞书，加上 `AIPAGE_SKIP_FEISHU=1`，以后点网页上的「登录飞书」再连接。

服务安装在 `~/.aipage/`：`server.env` 是配置，`data/` 是数据，`server.log` 是日志，`app/` 是程序。

```bash
~/.aipage/service update       # 更新到最新版本，文档、配置和飞书应用都会保留
~/.aipage/service status       # 还有 connect（连接飞书）、adopt（转移文档）、restart、logs、uninstall
npm start                      # 在项目目录里前台运行，默认 http://localhost:3000
```

`uninstall` 只停掉后台服务，文档都还在。要彻底删除，再删掉 `~/.aipage` 目录。

装好后就在后台常驻，开机自动启动，异常退出会自动重启：macOS 用 launchd，Linux 用 systemd，普通用户安装不需要 sudo。容器等没有 systemd 的环境，脚本会给出启动命令。

## 让 AI 来写

首页可以选择写作方式，AI 会按选择的方式写：

- **飞书文档**：用飞书文档的格式写，可以转成飞书文档。可以选配色，写完也能随时换。
- **自由排版**：AI 自己设计版面，可以指定一种风格。只保存为网页。

写好之后可以在网页上直接改：打开文档，在顶部从「阅读」切到「编辑」，点哪里改哪里，停下来就自动保存。没有改过的段落，源码一个字都不会变。

- **飞书文档**：选中文字出现工具条，输入 `/` 插入表格、图片、流程图等内容，拖动段落左边的手柄可以移动。`# `、`- `、`**加粗**` 这些 Markdown 写法会边写边转换，图片可以直接粘贴。
- **自由排版**：直接改网页上的文字，段落和列表项可以按回车拆开。版面和样式让 AI 来改。

同一篇文档在别处改过时（例如 AI 又提交了一版），会先问你保留哪一份，不会互相覆盖。

写好的文档可以在右上角的菜单里下载成 HTML 或 Markdown。HTML 是一个文件，能离线打开；Markdown 里有图片或附件时，会一起打包成 zip。

图表写 `<chart data="./sales.csv">`，由程序按数据画出来，不靠 AI 估算坐标；表格也能直接引用数据文件。数据变了只改文件再提交，网页和飞书里用到它的几块会一起更新。关键数字可以写 `source` 标出处，文末自动列出来源，检查时会提醒哪些数字还没有依据。程序只能查有没有写来源，判断不了来源是真是假。

写好之后还可以圈着改：在网页上选中文字、图或表格，写下意见，攒好后点「交给 AI」。AI 用 `aipage comments` 取回意见和对应的源码，改完逐条回复，网页自动更新，每条意见下面显示改了什么，由你确认和关闭。让 AI 运行 `aipage comments page.html --wait`，它会一直等着你提意见，不用再回到对话里说一遍。

两种方式可以随时切换：打开文档，在顶部选「飞书文档」或「自由排版」。切换按固定规则完成，不经过大模型，文字不变，关键数字、步骤、时间线、提示这些版式会换成对应的写法。切换之前的那一版会留着，没有改过就能原样切回去；改过的话，会先问你用哪一版。自己写的样式、脚本和背景图片带不进飞书文档，切换后会列出来。

能运行命令的 AI（Claude Code、Cursor 等）通过命令行使用，安装方法见网页上的「接入 AI」。只能聊天的 AI，点「复制写作说明给 AI」，再把它输出的 HTML 粘贴到新建的文档里。

```bash
aipage guide                  # 写作说明
aipage new page.html --template design --palette sunset
aipage check page.html        # 检查格式，列出行号和修改建议
aipage shot page.html         # 截图，检查文字太小、重叠、超出边界等排版问题
aipage push page.html         # 保存并得到网页地址，连同引用的图片和附件
aipage comments page.html     # 取回网页上的意见，--wait 等用户提完
aipage reply <评论 ID> "改了什么"
aipage publish page.html      # 转成飞书文档
aipage switch <ID> feishu     # 自由排版换成飞书文档，反过来用 free
aipage share <ID> members     # 分享给能登录这个服务的人，加 --edit 可以编辑
aipage export page.html -o 成品.html
```

`aipage --help` 查看全部命令、输出格式和退出码。命令行工具从「接入 AI」页面给出的地址安装，版本和网站一致；也发布在 npm 上，包名是 `aipage-cli`。

## 分享和权限

文档默认只有自己能打开。[部署给多人使用](#部署给多人使用)后，点右上角的「分享」选择谁能打开，再把链接发给对方：

| 范围 | 谁能打开 |
|---|---|
| 只有我 | 只有作者 |
| 登录后可看 | 拿到链接，并且能用飞书登录这个服务的人 |
| 任何人可看 | 拿到链接就能看，不用登录 |

- **编辑**：可以让登录的人也能编辑，没有登录的人始终只能看。换写作方式、改分享范围、转成飞书文档和删除，只有作者可以。
- **评论**：登录的人都能看到和发表评论，自己写的可以改和删，作者可以处理所有评论。只有作者能把评论交给 AI；从飞书取回的评论，以及评论下面的改动对比，也只有作者能看到。
- **作者和协作者**：标题下面显示作者的头像，别人改过之后也会出现在后面。
- **右上角的菜单**：所有人都能看文档详情和下载。作者还可以看修改历史（最近 100 版，可以恢复；只换了图片或数据文件也算一版）和访问记录。
- **不会多给权限**：没有权限和文档不存在显示同一个页面；打开别人的文档时会定期向飞书核对身份，离职或移出应用可用范围的人看不到；命令行（多半是 AI 在用）不能把文档公开到互联网，要由人在网页上确认。
- **两个人同时编辑**：不会自动合并，后保存的一方会看到提示，选择保留哪一份。被覆盖的内容在修改历史里。

## 转成飞书文档

发布之后，同事在飞书里写的评论也能取回来：在评论栏点「取回飞书里的评论」，它们先放进你的草稿，看过再交给 AI。这一步需要应用有读取评论的权限，以前创建的应用会提示补开一次，不影响登录和发布。

HTML 先解析成飞书文档的块结构，网页预览和转换都用这一份数据，所以两边一致。转换时依次调用开放接口创建文档、写入块、上传素材、填充表格。

| 内容 | HTML | 接口 |
|---|---|---|
| 段落、标题、列表、待办、引用、代码、分割线 | `p` `h1`–`h9` `ul` `ol` `checkbox` `blockquote` `pre` `hr` | 创建嵌套块 |
| 高亮块、分栏、折叠、表格 | `callout` `grid` `details` `table` | 创建嵌套块；合并单元格用更新块 |
| 图片、SVG、附件、音视频 | `img` `svg` `file` | 上传素材，再替换块内容 |
| 流程图、时序图、思维导图 | `whiteboard`（Mermaid、PlantUML） | 画板的解析画板语法 |
| 电子表格、多维表格 | `<table type="sheet">` `<table type="base">` | 创建空表后写入数据 |
| 公式、@人、@文档、日期、内嵌网页、群名片 | `latex` `cite` `time` `iframe` `chat-card` | 创建嵌套块 |

配色用于图表和部分文字（标题、链接、彩色文字、状态标记），页面底色、表格和高亮块固定不变。流程图和 SVG 图会带着选定的配色转成飞书文档；时序图、思维导图等在飞书里使用默认色，文字使用飞书自己的颜色。

接口做不到的：思维笔记、任务、议程、同步块不能创建；单元格底色和上下标不能设置。检查时会指出这些内容，并给出替代写法。

再次转换会更新同一篇飞书文档，只改有变化的段落：没变的块原样不动，改了文字的段落保留评论，同事在飞书里的修改也会保留。更新前会列出改几处、会丢几条评论；同一段两边都改过时，逐处问你用哪一边。中途失败会撤掉写了一半的内容，重试时接着完成。

做不到的：段落被删除或挪动位置、去掉底色、改变标题级别时，只能换成新的块，上面的评论会丢失。1.4 之前转换的文档，第一次更新时按内容比对，分不清是谁改的就先问你。

## 飞书应用和权限

部署脚本，或第一次点「登录飞书」时，会用飞书官方的一键创建应用功能完成下面这些事，只需要在飞书里点一次确认：

- 创建一个只有机器人基础能力的应用。`server.env` 里已经填了 `FEISHU_APP_ID` 时，改为给这个应用补上权限
- 开通以你的身份写文档需要的权限：飞书文档、电子表格和多维表格的读写，上传图片和附件，创建画板，读取文档链接，读取文档里的评论。完整清单在 `src/feishu/app.ts`

应用自己没有任何数据权限，只能以登录用户的身份操作。App Secret 加密保存在运行服务的电脑上。

想用自己的应用，也可以在等待确认的页面点「手动填写」，或写入环境变量，见 `.env.example`。

## 部署给多人使用

把 `BASE_URL` 设为 HTTPS 地址，`HOST` 设为 `0.0.0.0` 或放在反向代理之后。这时必须用飞书登录，每个人只能看到自己的和分享给自己的文档。为了防止被别人抢先绑定，飞书应用只能在服务器上连接：运行 `~/.aipage/service connect`，或通过环境变量配置。然后在开发者后台按提示添加重定向 URL，并确认应用的可用范围包含需要的成员。不想让文档公开到互联网，把 `SHARE_LIMIT` 设为 `members`；设为 `private` 则完全不能分享。

原来在本机写的文档没有归属，改成给多人使用后，先用飞书登录一次，再运行 `~/.aipage/service adopt` 转到自己的账号。

数据都在 `DATA_DIR`，备份这个目录即可。应用按单进程设计，不要同时启动多个实例。

在自己的电脑上写作，只需要装命令行工具并登录一次，地址会记住，之后 `push`、`publish` 都发到服务器：

```bash
npm install -g https://你的地址/cli/aipage.tgz
aipage login --url https://你的地址
```

> 多人模式目前只在模拟的飞书环境里测试过，正式使用前请自己先验证。

## 开发

```bash
npm run dev         # 改动后自动重启
npm test            # 模拟的飞书服务按官方文档的限制校验每个请求
npm run typecheck
```

提交信息用 `feat:`（新功能）、`fix:`（修复）、`docs:`、`ci:` 这样的前缀。推送到 main 后，会自动出现一个写好版本号和更新日志的发版 PR，合并它就会创建 Release 并发布到 npm。

- `src/format/`：飞书文档格式的解析、检查和网页渲染，`editable.ts` 负责和网页编辑器的内容互相转换，`markdown.ts` 负责导出 Markdown。配色在 `palettes.ts`，每套只写十来个参数，其余颜色自动推导，测试会检查对比度
- `src/feishu/`：登录和开放接口，`publish.ts` 负责写成飞书文档，`sync.ts` 负责再次更新时只改有变化的部分，`connect.ts` 负责创建应用
- `src/review/`：网页上的评论。`src/lib/align.ts` 逐段比对新旧内容，评论找回位置和更新飞书文档都用它
- `src/free/`：自由排版，`edit.ts` 负责在网页上改文字
- `public/editor*.js`：网页编辑器，用 [ProseMirror](https://prosemirror.net) 实现，浏览器直接加载，不需要打包。内容的定义在 `editor-schema.js`，和 `src/format/editable.ts` 一起改
- `src/library.ts`：保存、权限、分享和导出。按 id 打开文档都要经过 `access`，默认只有作者可以；新加的接口要写进 `test/sharing.test.ts` 的清单
- `src/switch/`：在飞书文档和自由排版之间转换
- `content/`：给 AI 的写作说明、风格、模板和第一次打开时的示例文档。改风格直接改 `content/styles/*.css`，新增后在 `index.json` 登记
- `src/cli/`：命令行工具，只是服务的客户端

## 许可证

[MIT](LICENSE)
