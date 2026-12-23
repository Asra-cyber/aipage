#!/bin/sh
# 部署到本机：服务安装在 ~/.aipage/app，登录系统时自动启动（macOS）
set -eu
cd "$(dirname "$0")"
app="${AIPAGE_HOME:-$HOME/.aipage}/app"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
npm pack --silent --pack-destination "$work" >/dev/null
mkdir -p "$app"
npm install --prefix "$app" --no-audit --no-fund "$work"/aipage-server-*.tgz
node "$app/node_modules/aipage-server/dist/service.js" install
