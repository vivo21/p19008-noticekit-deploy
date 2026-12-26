/**
 * 判分全局编排（每轮 vitest 跑一次）：
 * 1) 重建 noticekit 库（幂等：drop + create，保证每轮从同一份种子出发）
 * 2) 迁移 + 灌合成数据（SEED=20261225）
 * 3) 用「构建期哨兵域名」重建前端——
 *    基线 vite.config 会把它 define 进产物（c2 据此判红）；
 *    修复后的 vite.config 不再读该变量，产物天然干净（c2 判绿）。
 *    两类分支用同一份判分器，同一套编排。
 */
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DB_URL =
  process.env.NOTICEKIT_TEST_DB_URL ||
  "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit";
const SENTINEL_BAKED_DOMAIN = "https://notice-baked.example-prod.net";

export default async function globalSetup(): Promise<void> {
  // 1) 重建库
  const admin = new pg.Client({ connectionString: DB_URL.replace(/\/noticekit(\?|$)/, "/postgres$1") });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS noticekit WITH (FORCE)`);
    await admin.query(`CREATE DATABASE noticekit`);
  } finally {
    await admin.end();
  }
  console.log("[global-setup] database noticekit recreated");

  // 2) 迁移 + 种子
  const env = { ...process.env, NOTICEKIT_DB_URL: DB_URL };
  execSync("node scripts/migrate.js", { cwd: ROOT, env, stdio: "inherit" });
  execSync("node scripts/seed.mjs", { cwd: ROOT, env, stdio: "inherit" });

  // 3) 哨兵构建（产物是否被烤进域名由各分支自己的 vite.config 决定）
  execSync("npm --prefix web run build", {
    cwd: ROOT,
    env: { ...process.env, NOTICEKIT_BUILD_API_BASE: SENTINEL_BAKED_DOMAIN },
    stdio: "inherit",
  });
  console.log("[global-setup] web rebuilt with build-time sentinel domain");
}
