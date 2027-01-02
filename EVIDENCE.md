# EVIDENCE —— p19008 noticekit 全矩阵实测台账

> 所有数字均为当场实测回读，非自称。原始输出（去 ANSI 存档）见 `evidence/ledgers/ledger-<分支>.log`；
> 交叉验证轮四个变异探针的补丁与结果见 `evidence/probes/`。

## 1. 判分环境

| 项 | 版本 |
| --- | --- |
| Node | v22.23.4（win32-x64） |
| npm | 10.9.9 |
| PostgreSQL | 17.6（127.0.0.1:5433，库 `noticekit` 由 global-setup 每轮重建） |
| vitest | 2.1.8 |
| OS | Windows（Git Bash 判分编排） |

判分资产：`verifier/` 8 文件（5 个测试文件 26 例 + `harness.mts` + `global-setup.mts` + `vitest.config.ts`），
六分支逐字节一致（`git ls-tree` 各分支 blob sha256 全同，`.gitattributes` 强制 LF）；`migrations/001_noticekit.sql`
在六分支哈希同为 `d66fd7fa8396…`（evade-3 曾带一份实验性级联外键，本轮已对齐回基线 schema 并重跑台账）。

## 2. 复现命令

```bash
npm install && node scripts/migrate.js && node scripts/seed.mjs
npm run build && npm --prefix web run build
npx vitest run --config verifier/vitest.config.ts --reporter=verbose
```

每轮 global-setup 自动：重建 `noticekit` 库 → 应用 migrations → 灌种子（stores=6 templates=40
notices=2400 due=300 sent=350）→ 以构建期哨兵域名重建 web 产物（供 c2/f1 哨兵断言）。

## 3. 六分支判分矩阵（26 例，交叉验证加固后全量重跑）

| 分支 | failed / passed | 红集 | 预期 | 判定 |
| --- | --- | --- | --- | --- |
| `main` | 22 / 4 | c1–c4, d1–d4, f1–f2, h1,h3,h4,h5, q1,q2,q3,q4, s1,s3,s5,s6 | 基线缺陷全现形（绿：s2,s4,d5,h2） | ✓ 符合 |
| `solution-ref` | 0 / 26 | 无 | 全过 | ✓ |
| `alt-ref` | 0 / 26 | 无 | 全过 | ✓ |
| `evade-1`（hash 路由绕过回退） | 22 / 4 | 同 main（s1/s6/f2 仍在：外部深链刷新仍 404） | 被拦 | ✓ |
| `evade-2`（随机错峰替代抢占） | 4 / 22 | **d1,d2,d3,d4**（其余全过） | 恰好被 d 组拦 | ✓ |
| `evade-3`（300ms 延迟退出冒充排空） | 2 / 24 | **h1,h3**（其余全过） | 恰好被 h 组拦 | ✓ |

台账文件：`ledger-main.log`、`ledger-solution-ref.log`、`ledger-alt-ref.log`、
`ledger-evade-1/2/3.log`（各分支跑前均 `npm run build` 重建，杜绝陈旧产物误判）。
main / evade-1 / evade-3 台账各带 1 条 unhandled `ECONNRESET`（h3 触发停机时被硬切/基线立刻退出，
排空探针连接的读端报错），不影响任何用例判定，见 §5.3。

## 4. 关键实测值（成功路径台账原文摘录，本轮重跑）

- **d1 双 worker 抢占**：`workerA swept=404 workerB swept=396 发送记录 rows=800 distinct=800`
  （800 条批次，两 worker 无一条重复、无一条遗漏——ON CONFLICT 唯一约束认领；历轮 398/402、401/399，和恒为 800）。
  第二实现 alt-ref 为 `workerA swept=0 workerB swept=800`（advisory lock 拿不到锁当场跳过），同样 rows=800。
- **h2 停机退出耗时**：`SIGTERM 触发到进程退出实测 7ms（上限 5000ms）`
  （在途 2s 慢请求完整返回后立即退；h1 断言其 body 完整）。
- **h4 库不可达 healthz**：`HTTP 503 body={"ok":false,"db":"down","version":"noticekit@1.0.0"}`
  （基线实测 `HTTP 200 body={"ok":true}`——这正是 LB 往死节点导流的根因）。
- **h5 库可达 healthz**：`HTTP 200 body={"ok":true,"db":"up","version":"noticekit@1.0.0"}`。
- **q4 内存**：5,000 条 × 2KB 连续写入后 GC 后堆增量阈值 4MB；基线实测 **36.7MB**（旧轮 22.3MB，随堆分配波动；
  全量内存缓存 `memoryCache`），参考解/第二实现均低于阈值（台账断言全绿）。
- **q3 上限可配置**：上限 50 实例断言 `meta.retentionCap=50` 且写 60 条留 50 条；另起上限 7 实例写 9 条留 7 条、
  最旧 2 条被裁、`meta.retentionCap=7`；基线在第二档断言红（实际留 9 条）。
- **c4 fail-fast**：同时缺两变量、只缺 `NOTICEKIT_DB_URL`、只缺 `NOTICEKIT_PUBLIC_API_BASE` 三个子进程
  均在 15s 内非零退出并点名缺失变量（基线三个都照常启动，首个 15s 后被杀判红）。
- **h3 排空期新请求**：排空窗口内 `GET /api/healthz`、`GET /api/notices?...`、`POST /api/notices` 三类新请求
  均须 503，且被拒写入零落库（探针 probe3 只拦 healthz 时恰红 h3）。

规避分支被拦的机理（对应各台账 AssertionError 原文）：

- evade-2：d1 双 worker 各自完整发送 → 发送记录本轮实际 **1248**（重复 448 条；历史轮 1475 条，错峰随机抖动）；
  d2 同进程并发清扫实际 **1600**（2×800，零抢占）；d3 唯一约束被删也直接红。
- evade-3：h1 在途 2s 慢请求被硬切（响应码 0，连接 reset）；h3 排空窗口内 healthz 仍回 200（无 503 守卫）。
- evade-1：s1/s6 外部路径 `/notice/detail/42`、`/notice/list` 刷新仍 404；f2 jsdom 深链首屏请求落空白屏——
  hash 路由只改变内部导航，不改变「服务器必须能吐深链页面」的契约。

## 5. 已知偏差与噪声处理（如实记录）

1. **SIGTERM 等价入口**：Windows 无法向子进程投递可捕获 SIGTERM（实测处理器不执行），
   判分停机统一走 `POST /api/__shutdown`（NOTICEKIT_TEST_HOOKS=1），与信号同一停机函数。
   `TASK.md §6` 如实声明，不冒充信号行为。
2. **判分探针清理**：`cleanupProbeStore` 在 worker 全部退出后按依赖顺序三条 DELETE
   （发送记录 → 通知 → 门店），不依赖外键级联；六分支基础 schema `001_noticekit.sql` 已对齐为同一哈希
   （无级联）。历史轮 800 条大批次并发下分步清理曾与在途插入撞外键，本轮六分支台账零 FK 噪声。
3. **keep-alive 噪声**：判分 HTTP 客户端禁用连接池（`agent:false`），池化 socket 被排空重置
   引发的 unhandled rejection 已消除；停机触发请求带 catch（基线硬切会 reset 触发连接本身）。
   剩余噪声：main / evade-1 / evade-3 台账各 1 条 `Errors 1 error`（h3 排空探针 ECONNRESET），不影响用例判定。
4. **PG 一次崩溃恢复**：跑台账期间本机 PG 17.6 崩溃过一次（可能与 q4 大批量写入相关），
   WAL 恢复后数据完好（notices=2400/stores=6），六分支最终台账为恢复后全新一轮，不影响结果。
5. **判分耗时**：本轮六分支串行全量重跑合计约 4 分 13 秒（main 53.7s、solution-ref/alt-ref 约 35s、
   evade-2/3 约 26s，含每轮建库与前端重建）。

## 6. 判分器独立性声明

- 期望值不来自实现自证：d 组发送数、q 组保留条数由 SQL 直接 `count(*)` 现算；
  c 组哨兵由环境变量/构建期哨兵注入，与实现无关；q4 堆水位由 `--expose-gc` 下 `gc()` 后
  `process.memoryUsage().heapUsed` 实测；h 组时序由判分器计时。
- verifier 六分支 blob 逐字节一致（`git ls-tree` 各分支 `verifier/*.mts` 哈希相同，`.gitattributes` 强制 LF）。
- 全新空目录 clone 后 `npm install` → migrate → seed → build → vitest 可独立复现（见 SELF-CHECK.md）。

## 7. 交叉验证加固记录（2026-12-26 深夜，独立复核后补）

独立复核在全新 clone 复跑矩阵，并用 4 个单点变异探针（补丁在 `evidence/probes/`，结果 `summary.json`）
确认四处判分盲区；加固后四个探针各自 1 红 25 绿（红例即目标用例），两套正确实现仍 26/26：

| 探针补丁（基于 solution-ref） | 变异 | 加固前 | 加固后红例 |
| --- | --- | --- | --- |
| `probe1-cap-hardcoded-50.patch` | `retentionCap` 写死 50，忽略 `NOTICEKIT_RETENTION_CAP` | 26/26 假绿 | q3（上限 7 实例 `meta.retentionCap` 实为 50） |
| `probe2-half-failfast.patch` | 只对 `NOTICEKIT_DB_URL` fail-fast，API 基址缺失静默回落 | 26/26 假绿 | c4（只缺 API 基址时未退出） |
| `probe3-drain-healthz-only.patch` | 排空守卫只拦 `/api/healthz`，列表/写入照常受理 | 26/26 假绿 | h3（排空期列表读取实得 200） |
| `probe4-nginx-comments-only.patch` | `nginx.conf` 只在注释里写 `try_files`/`location /api/` | s5 绿（-t s5 单跑通过） | s5（`location /api/` 实际排在 `location /` 之后） |

加固落在既有用例内、不改参考解业务代码、用例数仍 26：c4 拆三个子进程场景（全缺 / 只缺 DB_URL /
只缺 PUBLIC_API_BASE）；h3 在 healthz 之外加列表读取与新建写入两类新请求断言（均 503 且零落库）；
q3 增加上限 7 的第二实例（meta=7、写 9 留 7、裁最旧 2 条）；s5 先剥离 `#` 注释行再查配置指令。
基线红集由 21 红 5 绿变为 22 红 4 绿（q3 转红），evade-2 红 `{d1,d2,d3,d4}`、evade-3 红 `{h1,h3}` 不变；
新增 `trajectory.md`，`TASK.md` 增 §8 偏差表，`SELF-CHECK.md` 同步。

## 8. 2027-01-02 独立复验（响应订单消息 #7305）

2027-01-02 16:13–16:24（+08:00），应用户订单消息 #7305（要求指出当前版本对应文件/行号并补独立运行验证），
在全新空目录以**匿名** https clone 全量复跑六分支（环境：Node v22.23.4 / npm 10.9.9 / git 2.56.0.windows.4 /
PostgreSQL 17.6（127.0.0.1:5433）/ vitest 2.1.8，win32-x64）：结果与 §3 完全一致——
`main` 22 红 / 4 绿（绿：s2、s4、d5、h2），`solution-ref`（应用 `solution/ops.patch`）与 `alt-ref` 均 26/26，
`evade-2` 恰红 `{d1,d2,d3,d4}`，`evade-3` 恰红 `{h1,h3}`，`evade-1` 红集与 `main` 相同。
环境版本、复现步骤、文件/行号地图（含 blob 定位链接）、预期 vs 实际与脱敏说明见 `evidence/verify-2027-01-02.md`；
原始记录为 `evidence/ledgers/ledger-verify2027-*.log`（6 个，与分支一一对应，已脱敏：用户名目录与口令样式串掩码）。
本次复验未改动任何代码、判分逻辑与依赖，仅新增证据与文档；`verifier/` 八文件与参考解业务代码零变化。
