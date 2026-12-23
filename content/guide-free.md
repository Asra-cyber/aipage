# 自由排版的网页

写一个完整的单文件 HTML，版面由你设计，没有标签限制。这种网页不能转成飞书文档。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="mode" content="free">
<meta name="style" content="风格名">
<title>网页标题</title>
<style>/* 自己的样式写在这里，可以覆盖预设 */</style>
</head>
```

`mode` 必须写。`style` 可以不写，此时外观完全由你自己的 CSS 决定。

## 预设风格

{{styles}}

{{preference}}

## 预设风格提供的版式

选了风格后，下面这些写法在每种风格里都有对应的设计，直接用就行，不需要再写 CSS。普通标签（标题、段落、列表、表格、引用、代码、图片）也都有样式。

```html
<body>
<header class="cover">            <!-- 封面 -->
  <p class="label">类别或日期</p>
  <h1>标题</h1>
  <p class="lead">一两句话说清楚这页讲什么</p>
  <p class="byline">作者，日期</p>
</header>
<main>
  <section>                       <!-- 每个 section 占满整行，可加 class="band" 变成强调色块 -->
    <h2>小标题</h2>
    <p>正文</p>
  </section>
</main>
<footer><p>页脚</p></footer>
</body>
```

| 用途 | 写法 |
|---|---|
| 关键数字 | `<dl class="facts"><div><dt>留存率</dt><dd>62%<small>比上月高 4 个点</small></dd></div></dl>` |
| 并列内容 | `<div class="items"><article><h3>名称</h3><p>说明</p></article></div>` |
| 步骤 | `<ol class="steps"><li><h3>第一步做什么</h3><p>说明</p></li></ol>` |
| 时间线 | `<ol class="timeline"><li><time>3 月</time><h3>事件</h3><p>说明</p></li></ol>` |
| 条形图 | `<ul class="bars"><li style="--v:62"><span>名称</span><b>62%</b></li></ul>`，`--v` 是 0 到 100 的长度 |
| 左右分栏 | `<div class="split"><div>…</div><figure>…</figure></div>` |
| 提示 | `<aside class="note">`，警告用 `<aside class="note warn">` |
| 引用 | `<blockquote><p>原话</p><cite>出处</cite></blockquote>` |
| 问答 | `<details><summary>问题</summary><p>回答</p></details>` |
| 按钮 | `<p class="actions"><a class="button" href="…">报名</a></p>` |
| 宽表格 | `<div class="scroll"><table>…</table></div>`，数字列加 `class="num"` |
| 标签 | `<span class="tag">进行中</span>` |

颜色和字体可以用变量引用：`var(--bg)` `var(--ink)` `var(--soft)`（次要文字）`var(--line)` `var(--accent)` `var(--on-accent)` `var(--panel)` `var(--display)`（标题字体）。画 SVG 图表和写自己的样式时用这些变量，就能和风格保持一致。

预设是起点。内容有更好的呈现方式时，自己写 CSS 和 SVG，不要勉强套用。

## 设计要求

- 先定一个和内容有关的主意，再动手。首屏要让人看出这页讲的是什么：一个数字、一张图、一句话，只选一个做主角。
- 只用一种强调色，用在最重要的地方。正文保证足够的对比度。
- 用字号、粗细和留白分出层次，不要给每块内容都加边框、阴影和圆角。
- 正文每行不超过 40 个汉字，行高 1.7 以上，正文不小于 16px。
- 数据画成图或排成表，图上直接标数字。图用行内 SVG 或 HTML 画，不用外部图表库。
- 手机上也要能看：不出现横向滚动，分栏在窄屏下变成一列。
- 不要用：紫蓝渐变、毛玻璃、表情当图标、每段都加的小标签和序号、没有信息量的口号、滚动时才出现的内容。
- 脚本和样式都写在文件里，不引用外部 CDN，断网也能打开。图片用相对路径，单个不超过 20 MB。
- 没有根据的数据、人名、评价不要编。

{{templates}}
