# noticekit —— 门店通知中心（p19008 部署排障题包）

React + Node 全栈「部署排障」题：初始 workspace 含 5 类部署/运行时缺陷（深链 404、配置烤死构建、
双 worker 重复发送、通知无上限累积、停机硬切＋失真 healthz），26 例 verifier 全覆盖。

## 快速开始

```bash
npm install
node scripts/migrate.js        # 建表
node scripts/seed.mjs          # 灌种子（SEED=20261225，幂等）
npm run build                  # 编译 server
npm --prefix web run build     # 构建前端产物
bash run.sh                    # 起 API（8144）+ 本地反代（8145）
```

判分：

```bash
npx vitest run --config verifier/vitest.config.ts   # 26 例
```

## 分支地图

| 分支 | 说明 | 判分预期 |
| --- | --- | --- |
| `main` | 初始 workspace（含缺陷） | 22 红 / 4 绿（绿：s2,s4,d5,h2） |
| `solution-ref` | 参考解（运行时配置端点 + 反代回退 + ON CONFLICT 抢占 + 上限裁剪 + 优雅排空 + 探库 healthz） | 26/26 |
| `alt-ref` | 第二正确实现（advisory lock 互斥 + 启动对账 + 应用层回退） | 26/26 |
| `evade-1/2/3` | 三类典型规避实现（hash 路由绕过 / 随机错峰 / 延迟退出冒充排空） | 各自被对应组拦下 |

补丁通道：`solution/ops.patch`（main→solution-ref）、`alt/fix.patch`（main→alt-ref）。

## 文档

- `TASK.md` — 题面（症状、环境、验收标准、红线、与竞标承诺的偏差）
- `trajectory.md` — 构建轨迹（复现、修复、回归、交叉验证加固四轮）
- `SOURCES.md` — 来源与授权说明
- `EVIDENCE.md` — 全矩阵实测台账摘要（六分支红绿集、实测值、复现命令、加固记录）
- `SELF-CHECK.md` — 交付自查记录
- `evidence/ledgers/` — 六分支 vitest 原始输出（去 ANSI 存档）
- `evidence/probes/` — 交叉验证轮四个变异探针补丁与结果汇总（`summary.json`）
- `evidence/verify-2027-01-02.md` — 2027-01-02 独立复验记录（响应订单消息 #7305：文件/行号地图、
  环境版本、复现步骤、预期 vs 实际、脱敏说明；原始记录 `evidence/ledgers/ledger-verify2027-*.log`）

## 环境要求

Node ≥ 22；PostgreSQL ≥ 15（默认 `postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit`，
可用 `NOTICEKIT_DB_URL` 覆盖）。Windows 判分环境停机触发走 `POST /api/__shutdown`
（`NOTICEKIT_TEST_HOOKS=1`），与 POSIX SIGTERM 同一停机路径，见 TASK.md §6。
