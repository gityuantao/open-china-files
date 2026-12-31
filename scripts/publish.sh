#!/bin/bash
# 只由项目会话在审核通过后运行：构建、全量测试、推源码到 main、推成品到 gh-pages。
set -euo pipefail
cd "$(dirname "$0")/.."
proxy="http.proxy=http://127.0.0.1:15236"
[ -z "$(git status --porcelain)" ] || { echo "还有没提交的改动，先提交"; exit 1; }
npm run -s build
npm test
[ -z "$(git status --porcelain)" ] || { echo "构建改动了仓库文件，先提交再发布"; exit 1; }
touch dist/.nojekyll
rev="$(git rev-parse --short HEAD)"
index="$(mktemp -u)"
export GIT_INDEX_FILE="$index"
git --work-tree=dist add -A -f .
tree="$(git write-tree)"
unset GIT_INDEX_FILE; rm -f "$index"
commit="$(git commit-tree "$tree" -m "发布 $rev")"
git -c "$proxy" push origin main
git -c "$proxy" push -f origin "$commit:refs/heads/gh-pages"
echo "已推送 $rev，约一分钟后生效"
