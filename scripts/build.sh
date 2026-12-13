#!/usr/bin/env bash
# =============================================================================
# 法律人业务管理系统 · 一键打包脚本
#
# 用法：
#   ./scripts/build.sh mac    本机构建 macOS .dmg（几分钟）
#   ./scripts/build.sh win    通过 GitHub Actions 构建 Windows .exe 并下载
#   ./scripts/build.sh all    两个都要
#
# 产物统一输出到 release/ 目录。
#
# 说明：
# - win/all 使用已推送的同一提交，由 GitHub Actions 生成安装包，
#   需要安装并登录 GitHub CLI：brew install gh && gh auth login
# - macOS 包为 ad-hoc 签名，未做 Apple 公证。
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."
MODE="${1:-mac}"
VERSION=$(node -p "require('./package.json').version")
RELEASE_DIR="release"
mkdir -p "$RELEASE_DIR"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m错误：\033[0m %s\n' "$*" >&2; exit 1; }

build_mac() {
  command -v cargo >/dev/null || fail "未找到 Rust 工具链。安装：curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
  command -v node  >/dev/null || fail "未找到 Node.js。"

  [ -d node_modules ] || { log "安装前端依赖…"; npm ci; }
  npm test
  cargo test --locked --manifest-path src-tauri/Cargo.toml

  log "构建 macOS 应用（v${VERSION}）…"
  npx tauri build --bundles dmg

  local dmg
  dmg=$(ls -t src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null | head -1) \
    || fail "未找到生成的 .dmg，请检查上方构建日志。"

  local out="${RELEASE_DIR}/法律人业务管理系统-${VERSION}-macos.dmg"
  cp "$dmg" "$out"
  log "完成：$out"
  log "提示：发给他人时，对方首次打开需右键→打开（未做 Apple 公证）。"
}

build_remote() {
  command -v gh >/dev/null || fail "未找到 GitHub CLI。"
  gh auth status >/dev/null 2>&1 || fail "GitHub CLI 未登录。"
  local branch sha remote request run_id staging
  branch=$(git branch --show-current)
  [ -n "$branch" ] || fail "请从已推送的分支执行打包。"
  [ -z "$(git status --porcelain)" ] || fail "工作区有未提交的更改，云端无法构建本地修改。"
  sha=$(git rev-parse HEAD)
  remote=$(git ls-remote origin "refs/heads/$branch" | cut -f1)
  [ "$remote" = "$sha" ] || fail "远程分支与本地提交不同，已停止打包。"

  request="legalbiz-$(node -p 'require("node:crypto").randomUUID()')"
  log "触发 GitHub Actions 构建 $branch ($sha)…"
  gh workflow run build.yml --ref "$branch" -f "request_id=$request"
  for _ in {1..30}; do
    run_id=$(gh run list --workflow=build.yml --branch "$branch" --commit "$sha" --event workflow_dispatch \
      --json databaseId,displayTitle --jq ".[] | select(.displayTitle == \"$request\") | .databaseId")
    [ -z "$run_id" ] || break
    sleep 3
  done
  [[ "$run_id" =~ ^[0-9]+$ ]] || fail "未找到本次提交的唯一构建任务 $request。"
  gh run watch "$run_id" --exit-status || fail "云端构建失败。查看日志：gh run view $run_id --log-failed"
  staging=$(mktemp -d "$RELEASE_DIR/.build-$run_id.XXXXXX")
  gh run download "$run_id" --name legalbiz-windows-x64-exe --dir "$staging"
  if [ "$MODE" = all ]; then
    gh run download "$run_id" --name legalbiz-macos-arm64-dmg --dir "$staging"
  fi
  find "$staging" -type f \( -name '*.exe' -o -name '*.dmg' \) -exec mv {} "$RELEASE_DIR/" \;
  find "$staging" -depth -type d -empty -delete
  log "已下载提交 $sha 的安装包，构建任务 #${run_id}。"
}

case "$MODE" in
  mac) build_mac ;;
  win|all) build_remote ;;
  *) fail "未知模式：$MODE（可用：mac / win / all）" ;;
esac

log "release/ 目录当前产物："
ls -lh "$RELEASE_DIR" | tail -n +2
