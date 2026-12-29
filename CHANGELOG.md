# Changelog

## [1.5.1](https://github.com/Asra-cyber/aipage/compare/v1.5.0...v1.5.1) (2026-12-29)


### 修复

* 引用的飞书文档识别不了时改成普通链接，不再整篇转换失败 ([f48b1a8](https://github.com/Asra-cyber/aipage/commit/f48b1a800fe1222c83b96e69127fd0e964d4f327))
* 引用的飞书文档识别不了时改成普通链接，不再整篇转换失败 ([928047f](https://github.com/Asra-cyber/aipage/commit/928047ff2eb2b52857763e1c1998865ebf3b8cf9))

## [1.5.0](https://github.com/Asra-cyber/aipage/compare/v1.4.0...v1.5.0) (2026-12-25)


### 新功能

* 被评论的文字改用下划线标出，不再用背景色 ([1151379](https://github.com/Asra-cyber/aipage/commit/11513790d03621198165e69f262ff00fd4b2857c))
* 评论改成右侧卡片，目录放到左边，精简顶栏，修改历史只列改动，公开的文档隐藏作者 ([fefd7e2](https://github.com/Asra-cyber/aipage/commit/fefd7e2f1cfb6e03b8f608e3e57ccf1910d7e26f))
* 评论改成正文右边的卡片，目录放到左边，顶栏只留标题和切换，修改历史只列改动 ([ba95840](https://github.com/Asra-cyber/aipage/commit/ba958409262778ccf6d2948e49ed078eaaf961ad))


### 修复

* 公开的文档不再向没有登录的人显示作者的姓名和头像 ([ba95840](https://github.com/Asra-cyber/aipage/commit/ba958409262778ccf6d2948e49ed078eaaf961ad))

## [1.4.0](https://github.com/Asra-cyber/aipage/compare/v1.3.1...v1.4.0) (2026-12-25)


### 新功能

* 可以在阅读和编辑之间切换，直接在原文里修改并自动保存；可以下载 Markdown ([dfd6b6c](https://github.com/Asra-cyber/aipage/commit/dfd6b6ce9d19d3e75884ea2a55e31c85063e59ff))
* 可以在阅读和编辑之间切换，直接在原文里修改并自动保存；可以下载 Markdown ([9e787b2](https://github.com/Asra-cyber/aipage/commit/9e787b235b4df1d9ecb8bcd71b1caed75bad806e))
* 图表由程序按数据画，表格可以引用数据文件，数字可以标来源并检查有没有遗漏 ([1b598c3](https://github.com/Asra-cyber/aipage/commit/1b598c3e5a1a57321988dacbe823264c85a76323))
* 圈着改、只更新变化的段落、截图检查排版、按数据画图表 ([2b5abbc](https://github.com/Asra-cyber/aipage/commit/2b5abbc08625aad92092a4161bfc1ad99c136f07))
* 在网页上圈出要改的地方写评论，AI 取走去改，改完显示改动并由你确认 ([af48093](https://github.com/Asra-cyber/aipage/commit/af48093e0b239e3c49086a39f539d827d9d36ae7))
* 文档可以分享并开启编辑；显示作者和协作者，可以查看修改历史和访问记录 ([4f59f4b](https://github.com/Asra-cyber/aipage/commit/4f59f4b77dc6afe66c8ee316567ccb1e547c05a4))
* 文档可以分享给登录的人或任何人，并开启编辑；显示作者和协作者，可以查看修改历史和访问记录 ([105039d](https://github.com/Asra-cyber/aipage/commit/105039d5168e644367b5a379c034e2c64fd24f2b))
* 新增 aipage shot，截图给 AI 看，并检查图里字太小、文字重叠、流程图画不出来等排版问题 ([9f48c0e](https://github.com/Asra-cyber/aipage/commit/9f48c0ef3b5c1dcb82e857c23f8b51eea54020cf))
* 更新飞书文档时只改有变化的段落，保留评论和同事的修改，同一段两边都改过才问你 ([94e012d](https://github.com/Asra-cyber/aipage/commit/94e012d1ef7f6adee2699b969a4fbf755c70f7a1))
* 标题自动编号；同事在飞书里写的评论可以取回来，看过再交给 AI ([0304aca](https://github.com/Asra-cyber/aipage/commit/0304acab1214fbe556d9662f7fa7b0a636820cac))


### 修复

* Linux 上短时间内连续更新或重启，不再因为启动太频繁而失败 ([6d6371f](https://github.com/Asra-cyber/aipage/commit/6d6371fa74b10074f60f31f71ab50daa00ab3ae7))
* 超过 5 个画板的文档转飞书失败，改为分批写入 ([88f67ef](https://github.com/Asra-cyber/aipage/commit/88f67efcda0ac8621bc565597056e6e19cc172bc))
* 超过 5 个画板的文档转飞书失败，改为分批写入 ([ab61a93](https://github.com/Asra-cyber/aipage/commit/ab61a93cedb9929c35482689a764f915b75364cc))

## [1.3.1](https://github.com/Asra-cyber/aipage/compare/v1.3.0...v1.3.1) (2026-12-24)


### 修复

* 展开和收起目录时，正文保持在同一个居中的位置 ([289b78b](https://github.com/Asra-cyber/aipage/commit/289b78b620ffdedefe1b8fee3b631fc4523aedd6))

## [1.3.0](https://github.com/Asra-cyber/aipage/compare/v1.2.0...v1.3.0) (2026-12-24)


### 新功能

* 文档可以在飞书文档和自由排版之间随时切换 ([5f1b782](https://github.com/Asra-cyber/aipage/commit/5f1b782e970cbf37b8dd6f667d0bf1fb8c017b20))
* 目录可以收起、逐章展开，不再显示滚动条；标题可以收起一节；正文加宽 ([7545fbc](https://github.com/Asra-cyber/aipage/commit/7545fbc6b253eca132d1c7e22c9ca919669b53bc))


### 修复

* 分两步登录时，登录代码偶尔以 - 开头导致命令行登录失败 ([a6dde09](https://github.com/Asra-cyber/aipage/commit/a6dde09be15febf2abbceccbb966a4b19ee4ae74))
* 命令行连接服务器时，分两步登录的提示命令没有带上服务器地址 ([f79209e](https://github.com/Asra-cyber/aipage/commit/f79209ef35b549abc1907588d9398f3eb7eb8be6))

## [1.2.0](https://github.com/Asra-cyber/aipage/compare/v1.1.1...v1.2.0) (2026-12-24)


### 新功能

* 用 ~/.aipage/service update 更新到最新版本 ([756f708](https://github.com/Asra-cyber/aipage/commit/756f708d7ed026a0815e3cd65416d35dab416a49))

## [1.1.1](https://github.com/Asra-cyber/aipage/compare/v1.1.0...v1.1.1) (2026-12-24)


### 修复

* 用 http 打开网站时复制按钮失败 ([a36e13d](https://github.com/Asra-cyber/aipage/commit/a36e13d3d0501fd2a2431f4d341319a7518283eb))
* 部署到服务器后登录飞书报错 PKCE code challenge failed ([abbc50e](https://github.com/Asra-cyber/aipage/commit/abbc50e044ba4662600cb150c516baa9d11cf121))

## [1.1.0](https://github.com/Asra-cyber/aipage/compare/v1.0.0...v1.1.0) (2026-12-24)


### 新功能

* Linux 上一键部署后直接后台常驻 ([2765135](https://github.com/Asra-cyber/aipage/commit/27651350d6ff8422cd6cf592ad21bd8afa372af3))


### 修复

* 部署到服务器时，对外网址还没有配好不再误报启动失败 ([2765135](https://github.com/Asra-cyber/aipage/commit/27651350d6ff8422cd6cf592ad21bd8afa372af3))
