# aipage

让 AI 写出和飞书文档一样的 HTML，写好后用开放接口转成飞书文档，转换过程不使用大模型。也可以关掉飞书文档模式，让 AI 自由排版。内置 7 套配色、6 种版式风格和 10 个模板。

*Let AI write Feishu/Lark-style documents in plain HTML, preview them in the browser, and convert them into real Feishu Docs through the open API, with no LLM involved in the conversion.*

![首页：左边是飞书文档，右边是自由排版](docs/images/首页.webp)

> 这是个人项目，不是飞书官方产品，与飞书没有隶属关系。

需要 Node.js 24 或更高版本。

## 安装到本机

```bash
git clone https://github.com/Asra-cyber/aipage.git
cd aipage
npm install
npm run deploy    # 安装为后台服务，登录系统时自动启动（macOS）
```

打开 http://localhost:3780 就能用，写作和预览不需要登录。

服务安装在 `~/.aipage/`：`server.env` 是配置，`data/` 是数据，`server.log` 是日志，`app/` 是程序。更新代码后再次运行 `npm run deploy`。

```bash
npm run service -- status      # 还有 restart、logs、uninstall；卸载不会删除文档
npm start                      # 不安装为后台服务，在前台运行，默认 http://localhost:3000
```

## 让 AI 来写

首页可以选择写作方式，AI 会按选择的方式写：

- **飞书文档**：用飞书文档的格式写，可以转成飞书文档。可以选配色，写完也能随时换。
- **自由排版**：AI 自己设计版面，可以指定一种风格。只保存为网页。

能运行命令的 AI（Claude Code、Cursor 等）通过命令行使用，安装方法见网页上的「接入 AI」。只能聊天的 AI，点「复制写作说明给 AI」，再把它输出的 HTML 粘贴到新建的文档里。

```bash
aipage guide                  # 写作说明
aipage new page.html --template design --palette sunset
aipage check page.html        # 检查格式，列出行号和修改建议
aipage push page.html         # 保存并得到网页地址，连同引用的图片和附件
aipage publish page.html      # 转成飞书文档
aipage export page.html -o 成品.html
```

`aipage --help` 查看全部命令、输出格式和退出码。

## 转成飞书文档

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

再次转换会更新同一篇飞书文档：新内容全部写好后才删除旧内容，中途失败不会丢失原文。飞书文档被人改过时会先询问。更新会替换全文，原来的评论会丢失。

## 连接飞书应用

只有转成飞书文档时才需要。第一次点「登录飞书」会在网页上引导完成：

1. 在[飞书开发者后台](https://open.feishu.cn/app)创建企业自建应用，或使用已有的应用。
2. 「安全设置」里添加重定向 URL：`http://localhost:3780/auth/callback`（按实际地址替换）。
3. 「权限管理」里开通下面的**用户身份**权限，可以用「批量导入」一次加完，然后发布版本：

   ```json
   {
     "scopes": {
       "tenant": [],
       "user": [
         "offline_access",
         "docx:document",
         "docs:document.media:upload",
         "board:whiteboard:node:create",
         "sheets:spreadsheet",
         "bitable:app",
         "drive:drive.metadata:readonly"
       ]
     }
   }
   ```

4. 在网页上填写 App ID 和 App Secret（加密保存在本机），或写入环境变量，见 `.env.example`。

登录时只申请应用已经开通的权限。没开通的会在登录页列出，用到对应内容的文档会在转换前提示。

## 部署给多人使用

把 `BASE_URL` 设为 HTTPS 地址，`HOST` 设为 `0.0.0.0` 或放在反向代理之后。这时必须用飞书登录，每个人只能看到自己的文档，应用凭证只能通过环境变量配置。数据都在 `DATA_DIR`，备份这个目录即可。应用按单进程设计，不要同时启动多个实例。

## 开发

```bash
npm run dev         # 改动后自动重启
npm test            # 模拟的飞书服务按官方文档的限制校验每个请求
npm run typecheck
```

- `src/format/`：飞书文档格式的解析、检查和网页渲染。配色在 `palettes.ts`，每套只写十来个参数，其余颜色自动推导，测试会检查对比度
- `src/feishu/`：登录和开放接口，`publish.ts` 负责写成飞书文档
- `src/free/`：自由排版
- `content/`：给 AI 的写作说明、风格和模板。改风格直接改 `content/styles/*.css`，新增后在 `index.json` 登记
- `src/cli/`：命令行工具，只是服务的客户端

## 许可证

[MIT](LICENSE)
