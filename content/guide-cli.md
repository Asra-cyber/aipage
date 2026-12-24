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

用户想把写好的文档换成另一种写作方式时，运行 `aipage switch <ID> feishu` 或 `aipage switch <ID> free`，不需要重写。换完先用 `get` 取回新的源码，再继续修改。
