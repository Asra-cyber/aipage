## 用命令行提交

```bash
aipage check page.html      # 检查，列出行号和修改建议
aipage push page.html       # 保存并得到预览网址；再次提交同一个文件会更新原来的那篇
aipage publish page.html    # 转成飞书文档并返回链接（仅飞书文档模式）
aipage export page.html -o 成品.html   # 导出可以单独发送的 HTML 文件
```

推荐流程：写好文件，`check` 到没有 error，再 `push`，把返回的 `web_url` 给用户看。引用的本地图片和附件会一起上传。

`publish` 会在用户的飞书里创建文档，只在用户要求时运行。返回 `FEISHU_LOGIN_REQUIRED` 时，请用户在浏览器打开提示里的地址登录。返回 `CLOUD_CHANGED` 说明飞书文档被人改过，先问用户要覆盖（`--force`）还是另建一篇（`--new`）。

修改已有文档：`aipage get <ID> -o page.html` 取回源码，改完再 `push page.html --id <ID>`。

## 按用户的评论修改

用户可以在网页上圈出内容写意见。用户说“按评论改”时：

```bash
aipage comments page.html            # 取回意见：圈中的原文、行号、那一段源码和用户的话
aipage push page.html                # 改完先提交，网页会自动更新
aipage reply <评论 ID> "改成一句，去掉了背景"   # 每条都要回复，说明改了什么
```

- 用户说要在网页上看、要提意见时，给出网址后在后台运行 `aipage comments page.html --wait`。它会一直等到用户点「交给 AI」再返回，用户不需要回来通知你。改完并逐条回复后，再运行一次继续等；返回 `finished: true` 表示用户没有别的意见了。
- 只改意见提到的地方。意见是提问时，回答问题就行，不必改内容。不确定用户的意思时，在回复里说明你的理解和做法。
- 返回 `stale: true` 说明用户在网页上改过内容，先按提示取回源码再改，否则会覆盖用户的修改。
- 评论由用户自己确认和关闭。

## 换写作方式

用户想把写好的文档换成另一种写作方式时，运行 `aipage switch <ID> feishu` 或 `aipage switch <ID> free`，不需要重写。换完先用 `get` 取回新的源码，再继续修改。
