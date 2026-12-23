#!/bin/sh
# 一键部署 aipage：安装网站和后台服务，在飞书里点一次确认就创建好应用并开通权限。重复运行就是更新，文档和配置会保留。
#
#   sh deploy.sh                 在项目目录里运行
#   curl -fsSL https://raw.githubusercontent.com/Asra-cyber/aipage/main/deploy.sh | sh
#
# 选项（环境变量，只在第一次安装时生效）：
#   PORT=8080                    端口，默认 3780
#   BASE_URL=https://doc.example.com HOST=0.0.0.0    给多人使用时的对外地址
#   AIPAGE_SKIP_FEISHU=1         先不连接飞书，之后在网页上点「登录飞书」
set -eu

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
stop() { printf '%s\n' "$1" >&2; exit 1; }

command -v node >/dev/null 2>&1 || stop "需要先安装 Node.js 24 或更高版本：https://nodejs.org"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || stop "需要 Node.js 24 或更高版本，现在是 $(node -v)。下载：https://nodejs.org"

home="${AIPAGE_HOME:-$HOME/.aipage}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

here=$(dirname "$0")
if [ -f "$here/package.json" ] && grep -q '"name": "aipage-server"' "$here/package.json"; then
  cd "$here"
else
  say "下载 aipage"
  curl -fsSL https://github.com/Asra-cyber/aipage/archive/refs/heads/main.tar.gz | tar -xz -C "$work"
  cd "$work/aipage-main"
fi

say "构建"
if [ -d node_modules ]; then npm install --no-audit --no-fund --silent; else npm ci --no-audit --no-fund; fi
npm pack --silent --pack-destination "$work" >/dev/null

say "安装到 $home"
mkdir -p "$home/app"
npm install --prefix "$home/app" --no-audit --no-fund "$work"/aipage-server-*.tgz
service="$home/app/node_modules/aipage-server/dist/service.js"

if [ "$(uname)" = Darwin ]; then
  node "$service" install
else
  node "$service" init
fi

if [ -z "${AIPAGE_SKIP_FEISHU:-}" ]; then
  say "连接飞书"
  # 没有连接成功不影响写作和预览
  node "$service" connect || echo "先跳过。之后在网页上点「登录飞书」，或运行 npm run service -- connect"
fi

url=$(sed -n 's/^BASE_URL=//p' "$home/server.env")
if [ "$(uname)" = Darwin ]; then
  say "部署完成：$url"
else
  say "已安装。用下面的命令启动，需要常驻时交给 systemd 等工具托管："
  echo "node --disable-warning=ExperimentalWarning --env-file=$home/server.env $home/app/node_modules/aipage-server/dist/server.js"
fi
