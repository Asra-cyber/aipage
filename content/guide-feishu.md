# 写飞书文档格式的 HTML

写一个普通的 HTML 文件，标签和飞书文档的内容一一对应。网页上看到的样子就是转成飞书文档后的样子，之后可以由程序直接转成飞书文档。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>文档标题</title>
</head>
<body>
<p>正文从这里开始。</p>
</body>
</html>
```

标题只写在 `<title>` 里，正文不要再重复。正文的章节从 `<h1>` 开始，逐级使用。需要给章节编号时，在 `<head>` 里写 `<meta name="numbering" content="auto">`，会自动编成 1、1.1、1.1.1，不要手写编号。不要写 `<style>`、`<script>`、`class`，外观由飞书文档决定。

封面图写在 `<head>` 里：`<meta name="cover" content="./cover.png">`，横图效果最好，不需要时不写。

## 配色

在 `<head>` 里写 `<meta name="palette" content="名称">`，图表会整套换色，标题、链接、彩色文字和状态标记也跟着变。页面底色、表格和高亮块不受影响：

{{palettes}}

{{palette}}

正文里只写颜色的名字（red、light-blue 等）。自己画 SVG 时用配色里的变量，不写死色值：`var(--ink)` `var(--ink-2)` `var(--line)` `var(--paper)` `var(--fill)`，表示大小、先后或程度时用单色渐变 `var(--ramp-1)`（浅）到 `var(--ramp-6)`（深）；区分类别时用 `var(--blue)` `var(--orange)` `var(--green)` `var(--purple)` `var(--yellow)` `var(--red)`；强调一处用 `var(--spark)`；浅色填充用 `var(--tint-1)` 到 `var(--tint-6)`（红橙黄绿蓝紫）。

转成飞书文档后，流程图和 SVG 保留这套配色，文字使用飞书自己的颜色。

## 文字

| 内容 | 写法 |
|---|---|
| 段落 | `<p>`，可加 `align="center"`、`indent`（首行缩进）、`background-color="light-yellow"` |
| 标题 | `<h1>` 到 `<h9>`，常用到 `<h3>`；加 `id` 后可以用 `<a href="#id">` 跳转 |
| 样式 | `<strong>` `<em>` `<u>` `<del>` `<code>` `<br>` `<a href="https://…">` |
| 颜色 | `<span text-color="red">`、`<span background-color="light-green">` |
| 公式 | `<latex>E = mc^2</latex>`，单独成段时居中显示；上下标也用它 |
| 日期 | `<time datetime="2026-12-31">` 或 `datetime="2026-12-31 18:00"` |
| @人 | `<cite type="user" user-id="ou_…">姓名</cite>`；不知道 user-id 时直接写姓名 |
| @文档 | `<cite type="doc" href="https://….feishu.cn/docx/…">文档标题</cite>` |

文字颜色：red orange yellow green blue purple gray。
底色：在这些颜色前加 `light-` 是浅色，不加是深一级；另有 `medium-gray`。

## 列表和容器

```html
<ul><li>要点<ul><li>子项写在 li 里面</li></ul></li></ul>
<ol start="3"><li>从 3 开始编号</li></ol>
<checkbox done="true">已完成</checkbox>
<checkbox>待办事项</checkbox>
<blockquote><p>引用</p></blockquote>
<details><summary>默认折叠的内容</summary><p>展开后看到这里</p></details>
<callout emoji="💡" background-color="light-blue" border-color="blue"><p>高亮块</p></callout>
<grid>
  <column width-ratio="0.4"><p>左栏</p></column>
  <column width-ratio="0.6"><p>右栏</p></column>
</grid>
<hr>
```

- 列表项、待办和折叠里可以放任何内容，包括图片、代码和表格。
- 高亮块的表情用常见的单个表情。飞书文档没有 ⚠️，提醒用 ❗ 或 🚨。
- 分栏 2 到 5 列。

有些容器限制了能放的内容，违反时检查会报错：

| 容器 | 能放 | 不能放 |
|---|---|---|
| 高亮块 | 文字、标题、列表、待办、引用 | 其他内容 |
| 引用 | 文字、标题、列表、待办、代码、图片、附件、分栏 | 表格、高亮块、画板、另一个引用 |
| 单元格 | 除右边以外的内容 | 任何表格 |
| 分栏 | 除右边以外的内容 | 另一个分栏、多维表格 |

## 表格

普通表格适合文字和少量数据，最多约 490 个单元格：

```html
<table>
  <colgroup><col width="160"><col width="660"></colgroup>
  <tr><th>方案</th><th>说明</th></tr>
  <tr><td rowspan="2">甲</td><td>第一点</td></tr>
  <tr><td>第二点</td></tr>
</table>
```

第一行全是 `<th>` 就是标题行，每行第一格都是 `<th>` 就是标题列。正文宽 820，不写 `<col>` 时按内容自动分配。单元格里可以放段落、列表、图片，不能再放表格。单元格不支持底色。

要计算的数据用电子表格，支持公式和合并单元格：

```html
<table type="sheet">
  <tr><th>月份</th><th>收入</th></tr>
  <tr><td>一月</td><td>12000</td></tr>
  <tr><td>合计</td><td>=SUM(B2:B2)</td></tr>
</table>
```

要跟踪状态、需要筛选的清单用多维表格，表头用 `type` 指定字段类型：

```html
<table type="base">
  <tr><th>任务</th><th type="select">状态</th><th type="date">截止</th><th type="progress">进度</th></tr>
  <tr><td>联调</td><td>进行中</td><td>2026-12-31</td><td>60%</td></tr>
</table>
```

字段类型：text number select multi-select（多个值用逗号隔开）date checkbox url phone email progress currency（可加 `currency="USD"`）rating（1 到 5）。第一列只能是 text number date url phone。

数据已经在文件里时，不要抄一遍：`<table data="./sales.csv">` 会把 CSV 的内容放进表格，三种表格都能用。第一行是列名；只要其中几列时写 `columns="月份,收入"`；多维表格仍然自己写表头来指定字段类型，字段名和 CSV 的列名一致。

## 图表

用数据画图时写 `<chart>`，程序会按数据画出来，不要自己计算坐标去写 `<svg>`：

```html
<chart type="bar" title="六月收入最高" unit="万元" highlight="六月" data="./sales.csv" y="收入"></chart>
<chart type="line" title="利润率">
月份,利润率
一月,33%
二月,36%
</chart>
```

| 属性 | 作用 |
|---|---|
| `type` | `bar` 柱状图，`hbar` 条形图（名称长、项目多时用），`stacked` 堆叠柱状图，`line` 折线图（看走势），`pie` 环形图（看占比，不超过 6 项） |
| `data` | 数据文件，CSV 或 JSON。不写时，把 CSV 直接写在标签里 |
| `x`、`y` | 分类和数值所在的列。`y` 可以写多列，用逗号隔开，最多 6 列。不写时，第一列是分类，其余数字列都画 |
| `series` | 数据是一行一个数值的长表时，用哪一列区分系列 |
| `title`、`unit` | 标题写结论，不写“收入图表”；单位写在 `unit` 里，数据里只写数字 |
| `highlight` | 突出其中一项 |

数据变了只改 CSV 再提交，图和表格会一起更新。

## 数字的来源

关键数字要让读者知道从哪来：

```html
<p>上半年收入 <span source="财务系统 2026 年 6 月导出">905 万元</span>，用户 <span source="增长看板 https://example.com/growth">1,200 万</span>，市场份额 <span source="待确认">18%</span>。</p>
<chart data="./sales.csv" source="财务系统 2026 年 6 月导出"></chart>
```

正文里会标上 [1]，并在文末列出来源；图和表格的来源写在它下面。用户给的数据、你查到的资料，都照实写来源；没有依据的写 `source="待确认"`，不要编一个来源。

## 代码、图和媒体

```html
<pre lang="python"><code>if a &lt; b: print(a)</code></pre>
<whiteboard type="mermaid">graph LR
  A[提交] --> B{审核}
  B -->|通过| C[发布]</whiteboard>
<img src="./images/chart.png" width="600">
<figure align="center"><img src="./a.png"><figcaption>图片说明</figcaption></figure>
<file src="./报告.pdf"></file>
<file src="./demo.mp4" view="preview"></file>
<iframe src="https://www.bilibili.com/video/BV…"></iframe>
<chat-card chat-id="oc_…"></chat-card>
```

- 代码里的 `<` 写成 `&lt;`，`&` 写成 `&amp;`。
- 流程图、时序图、甘特图、思维导图用 Mermaid（`type="plantuml"` 也可以），会变成飞书画板。
- 有数据的图用 `<chart>`。示意图可以直接写 `<svg>`，会作为图片插入。文字用系统字体，背景要画出来，因为飞书文档有深色模式。
- 希望对方能在飞书里继续修改的图，把 `<svg>` 放进 `<whiteboard type="svg">`，会变成可编辑的画板。这种写法不要用 `clipPath`、`mask`、`pattern` 和滤镜。
- 图片和附件用相对于 HTML 文件的本地路径，图片不超过 20 MB，附件不超过 200 MB。图片也可以用 https 地址。
- 能内嵌的网站：哔哩哔哩、西瓜视频、优酷、Figma、墨刀、Canva、CodePen、Airtable、百度地图、高德地图、飞书问卷、金数据。其他地址会变成链接。

## 做不到的内容

飞书公开的文档接口写不了这些内容，用右边的写法代替：

| 做不到 | 代替 |
|---|---|
| 思维笔记 | Mermaid 的 `mindmap` |
| 任务、投票 | 待办，或多维表格 |
| 按钮、书签卡片 | 普通链接 |
| 单元格底色、垂直对齐 | 给单元格里的文字加颜色 |
| 上标、下标 | `<latex>` |

飞书官方工具（lark-cli）的文档标签也能直接用，例如 `<img path="@./a.png"/>`、`<source path="@./a.pdf"/>`、`<cite type="doc" doc-id="…"/>`。

## 写好一篇飞书文档

- 开头直接给结论或目的，背景放后面。
- 小标题说出这一节的结论或内容，不写“概述”“其他”。
- 内容决定形式，不要把所有内容都拆成列表：
  - 论述用段落，并列的短信息用列表，要逐项对比的用表格。
  - 有先后和分支的用流程图，多方交互用时序图，排期用甘特图。
  - 会持续更新的清单用多维表格，要计算的数字用电子表格。
  - 两个方案或前后对比用分栏，次要的细节放进折叠。
- 高亮块留给读者必须看到的一两件事。颜色只表达含义，比如红色是风险、绿色是完成。
- 没有根据的数字、人名和日期不要编，数字写 `source="待确认"`，其他用“待确认”标出来。

{{templates}}
