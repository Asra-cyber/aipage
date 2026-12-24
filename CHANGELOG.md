# Changelog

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
