# 构建轨迹（noticekit 部署排障题包）

SEED=20261225；所有数字均可在 `evidence/ledgers/`、`evidence/probes/`、`verifier/` 源码与 git 提交历史里复核。
主线：**先让 5 类部署缺陷各自变成一个可观察的红例（第 1 轮）→ 两套机制不同的正确实现都过同一组断言（第 2 轮）→
用三类规避实现反推判分器自己的漏洞（第 3 轮）→ 交叉验证补测契约盲区（第 4 轮）**。

## 第 1 轮 · 复现：五类缺陷落成 26 个可判例

**基线工程**（`c7224e4`）：Express 5 + TS 5 + pg 8 服务端（`server/src/`）、React 18 + Vite 5 前端（`web/src/`）、
独立提醒 worker（`worker/remind.mjs`）、`scripts/proxy.mjs` 按 `deploy/nginx.conf` 语义复现的反代、
`migrations/001_noticekit.sql`（notices / stores / templates / notification_sends）与固定种子 `scripts/seed.mjs`。
5 类缺陷直接写在代码里并有注释对应症状：无 SPA 回退、`/config.json` 是构建期产物且配置静默回落、
worker 直接插入发送记录无互斥、通知只增不删且全量堆进 `memoryCache`、停机 `process.exit(0)` 且 healthz 只看端口。

**判分器**（`803c2f2` 起）：5 个测试文件 26 例——静态回退 s1–s6（含 f2）、运行时配置 c1–c4（含 f1）、
去重 d1–d5、上限与内存 q1–q4、停机与健康 h1–h5；`global-setup.mts` 每轮 `DROP DATABASE noticekit WITH (FORCE)`
重建库、迁移、灌种子，并用构建期哨兵域名 `https://notice-baked.example-prod.net` 重建前端（c2 据此判产物是否被烤进地址）。

**第一轮跑基线暴露的真实行为（不是文档里猜的）**：

- 基线 21 红 / 5 绿。5 个绿例都是基线本来正确的行为：s2（`/api` 未命中已回 JSON 404）、s4（`/assets` 缺失已回 404）、
  q3（`meta.retentionCap` 早就透出，只是写入路径没执行）、d5（单 worker 顺序扫本来幂等）、h2（基线立刻退出当然 <5s）。
  → 这决定了「空白不是错、错的是缺陷面」，EVIDENCE 逐例归因到具体文件行。
- **Windows 子进程收不到可捕获的 SIGTERM**：实测 `child.kill()` 直接 TerminateProcess，处理器不执行。改为
  `NOTICEKIT_TEST_HOOKS=1` 时暴露 `POST /api/__shutdown`，与 SIGTERM 共用同一停机函数（TASK §6 如实声明，不冒充信号）。
- **去重批次定为 800 条**：最初小批次下「随机错峰 0–400ms」的规避实现可能靠调度躲过重叠；把 d1/d2 批次拉到 800 后，
  清扫耗时必然超过错峰窗口，错峰规避无法蒙混。
- **内存用例改为 GC 后保留堆**：`startServer` 以 `--expose-gc` 起进程，`/api/notices/stats?gc=1` 先 `gc()` 再读
  `heapUsed`，q4 断言 5,000 条 × 2KB 写入后增量 < 4MB；基线实测 36.7MB（旧轮 22.3MB，随堆分配波动）。
- **q1/q2 记录真实 id**：`notices.id` 是全库共享序列，不能假设是 1..60，从 POST 响应收集 `insertedIds` 再对拍 SQL。
- **判分 HTTP 客户端禁用连接池**（`agent:false`）：排空时服务端关闭空闲 keep-alive 连接，池里的孤儿 socket 会抛
  unhandled ECONNRESET 噪声；独立连接 + 触发请求带 catch 后消除。
- **jsdom 前端用例**（f1/f2）改用 `act()` 同步冲刷 React 18 调度宏任务，否则测试挂死或漏掉状态更新。

## 第 2 轮 · 修复：两套机制不同的正确实现对拍

**参考解（`solution-ref`，补丁通道 `solution/ops.patch`）**：

- `server/src/config.ts`：`NOTICEKIT_DB_URL` 与 `NOTICEKIT_PUBLIC_API_BASE` 改为必填，`requireEnv` 缺失即
  `stderr` 点名变量并 `exit(1)`（fail-fast）。
- `server/src/app.ts`：`/config.json` 由服务端现读 `config.publicApiBase` 生成并 `no-cache`；
  `express.static` 给 index.html 设置 `no-cache`；`/api/healthz` 改为 `SELECT 1` 探库（库挂 503 带 `db:"down"` 与版本串）；
  链首加排空守卫中间件（`isStopping()` 为真时所有新请求 503、不计入在途）。
- `server/src/drain.ts` + `server/src/server.ts`：在途计数器；排空开始先 `closeIdleConnections()`，最后一个在途响应
  `finish` 后 `server.close` 再 `exit(0)`；4.5s 兜底退出；SIGTERM/SIGINT 与 `/api/__shutdown` 共用 `beginDrain`。
- `migrations/002_send_claim.sql`：`notification_sends.notice_id` 唯一索引；`server/src/remind.ts` 与
  `worker/remind.mjs` 改为 `INSERT ... ON CONFLICT (notice_id) DO NOTHING`，`rowCount=0` 即视为被别家认领跳过（落库抢占）。
- `server/src/routes/notices.ts`：删除 `memoryCache`；写入后按 `created_at DESC, id DESC` 只保留最新
  `config.retentionCap` 条（`DELETE ... WHERE id NOT IN (SELECT ... LIMIT $cap)`）。
- 前端：`web/vite.config.ts` 去掉构建期 `define`；新增 `web/src/runtimeConfig.ts` 读同源 `/config.json`（带缓存与重置钩子），
  `web/src/api.ts` 与详情/列表页改为先取运行时配置；删除 `web/public/config.json`。
- 反代：`deploy/nginx.conf` 按 `/api`、`= /config.json`、`/assets/`（`try_files $uri =404`）、`/index.html`、`/`（`try_files $uri /index.html`）
  排序；`scripts/proxy.mjs` 逐条复现同一语义。

**第二正确实现（`alt-ref`，补丁通道 `alt/fix.patch`）**：

- 互斥改用 PostgreSQL 会话级 `pg_try_advisory_lock(917253000 + store_id)`（拿不到锁跳过本轮），启动时先清掉
  「有发送记录但通知 `sended_at IS NULL`」的孤儿行再清扫（at-least-once 对账），唯一索引仍保留作兜底；
- 回退放在应用层：`NOTICEKIT_APP_FALLBACK` 兜底路由只对 GET 且 `Accept` 含 `text/html`、显式排除 `startsWith("/api")`，
  `/assets` 的 404 先于兜底；`nginx.conf` 保持基线透传不动；
- 其余（runtime config、fail-fast、排空、上限裁剪）与参考解同构但独立成文件。

两套实现同跑 26 例全过（`evidence/ledgers/ledger-solution-ref.log`、`ledger-alt-ref.log`），
判分器不依赖任何内部函数名、表名或实现机制。

## 第 3 轮 · 回归：三类规避实现被精确拦下

- **evade-1（hash 路由绕回退）**：基线工程只把前端路由改成 hash 路由，服务端回退与静态语义都没修。
  实测与服务端相关的 s1/s6 与前端首屏 f2 仍红，红集与基线一致——hash 路由只改内部导航，救不了「服务器要能吐深链页面」。
- **evade-2（随机错峰替代落库抢占）**：在参考解上去掉 `ON CONFLICT` 认领并删掉 002 唯一索引迁移，改成
  0–400ms 随机 sleep 后各自全量发送。d1 两 worker 发送记录实测 1248 行（重复 448 条；历史轮 1475 行）、
  d2 同进程并发 1600 行、d3 唯一索引缺失、d4 崩溃重跑重复——恰好红 `{d1,d2,d3,d4}`。
- **evade-3（300ms 延迟退出冒充排空）**：在参考解上把优雅排空换回 `setTimeout(exit, 300)`，不设 503 守卫，
  声明「已留排空窗口」。h1 在途 2s 慢请求被硬切（状态 0）、h3 排空期新请求仍 200——恰好红 `{h1,h3}`。
- **清理竞态修复**：800 条大批次并发下，分步 DELETE 的清理语句曾与在途写入撞外键
  （`violates foreign key`）；现在判分器在所有 worker 退出后按依赖顺序清理（发送记录 → 通知 → 门店，三条 DELETE），
  六分支基础 schema `001_noticekit.sql` 统一为同一哈希（无级联；evade-3 早先带入的一份实验性 `ON DELETE CASCADE`
  在交叉验证轮已对齐回基线并重跑台账），新一轮六分支台账零 FK 噪声。
- **换行归一**：`.gitattributes` 强制 `eol=lf`（`42f366a`）；基线/规避台账里各有 1 条 h3 触发被硬切时的
  unhandled ECONNRESET 噪声，不影响任何用例判定，参考解/第二实现无此噪声。
- 六分支原始台账入 `evidence/ledgers/`，`MANIFEST.sha256` 覆盖 main 全部受控文件，全新空目录 clone 复验一致。

## 第 4 轮 · 交叉验证加固（2026-12-26 深夜，复核后补）

独立复核（全新 clone 复跑矩阵 + 4 个变异探针）确认：两套正确实现 26/26、三个 evade 红集稳定、MANIFEST 与补丁通道
逐字节等价；同时发现**四处判分盲区**——四个「不完整实现」在旧判分器下全部假绿（或漏拦）：

| 探针（补丁在 `evidence/probes/`） | 旧判分器 | 盲区 | 加固后 |
| --- | --- | --- | --- |
| probe1 上限写死 50（忽略环境变量） | 26/26 假绿 | q3 只起上限 50 一档实例 | 恰红 q3（新实例上限 7：`meta.retentionCap` 应为 7） |
| probe2 只对 DB_URL 做 fail-fast | 26/26 假绿 | c4 同时缺两个变量，点名其一即过 | 恰红 c4（只缺 `NOTICEKIT_PUBLIC_API_BASE` 也必须非零退出并点名） |
| probe3 排空守卫只拦 healthz | 26/26 假绿 | h3 只探测 `/api/healthz` | 恰红 h3（排空期列表读取也须 503，写入另断言 503 且零落库） |
| probe4 nginx.conf 只在注释里写修复 | s5 假绿 | s5 整文件 `includes`/`indexOf`，注释也算 | 恰红 s5（先剥注释行再查 `location /api/` 顺序与 `try_files`） |

**修法（不改参考解业务代码、不增减用例数）**：这四条断言都折进既有用例（c4 / h3 / q3 / s5），总数仍 26 例；
六个分支的 verifier 八文件重新同步为同一 blob；重跑六分支台账（本轮实测）：

- `main` **22 红 / 4 绿**（绿：s2,s4,d5,h2；q3 因基线不执行裁剪且不跟随第二档上限 7 由绿转红）；
- `solution-ref` 26/26、`alt-ref` 26/26；`evade-2` 恰红 `{d1,d2,d3,d4}`、`evade-3` 恰红 `{h1,h3}` 不变；
- 四个探针在加固后的判分器上各自 1 红 25 绿（`summary.json` 记有断言原文）。

**同时补齐的文档**：新增本文件 `trajectory.md`（竞标 AC1 承诺、首版遗漏）；`TASK.md` 增 §8「与竞标承诺的偏差」
（目录结构、基线分布、verifier 文件数、停机信号、时间处理、evade-1 靶面、上限默认值 500 与判分两档、
内存口径为 GC 后堆增量、清单在根、加固记录共 11 条）；`EVIDENCE.md` 增 §7 加固记录并重写 §4 实测值；
`SELF-CHECK.md` 的禁词行改为不写字面量的表述（原来自引用禁词逐词触发 grep）。
