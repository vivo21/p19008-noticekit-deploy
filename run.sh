#!/usr/bin/env bash
# noticekit 判分入口：安装依赖 → 构建 → 建库灌数据 → vitest 全量（5 文件 26 例）。
# 前置条件：Node >= 20、PostgreSQL 在 127.0.0.1:5433（账号口令见 verifier/harness.mjs 注释）。
set -euo pipefail
cd "$(dirname "$0")"

npm install --no-audit --no-fund
npm --prefix web install --no-audit --no-fund
npm run build
npm --prefix web run build

# 数据库创建（若不存在）由 verifier/global-setup.mts 用 pg 驱动完成；
# 迁移与合成数据在这里跑一遍，保证手工复现路径与判分路径一致。
node scripts/migrate.js
node scripts/seed.mjs

npx vitest run --config verifier/vitest.config.ts --reporter=verbose
