# EVIDENCE —— p19008 noticekit 全矩阵实测台账

> 所有数字均为当场实测回读，非自称。原始输出（去 ANSI 存档）见 `evidence/ledgers/ledger-<分支>.log`。

## 1. 判分环境

| 项 | 版本 |
| --- | --- |
| Node | v22.23.4（win32-x64） |
| npm | 10.9.9 |
| PostgreSQL | 17.6（127.0.0.1:5433，库 `noticekit` 由 global-setup 每轮重建） |
| vitest | 2.1.8 |
| OS | Windows（Git Bash 判分编排） |

## 2. 复现命令

```bash
npm install && node scripts/migrate.js && node scripts/seed.mjs
npm run build && npm --prefix web run build
npx vitest run --config verifier/vitest.config.ts --reporter=verbose
```

每轮 global-setup 自动：重建 `noticekit` 库 → 应用 migrations → 灌种子（stores=6 templates=40
notices=2400 due=300 sent=350）→ 以构建期哨兵域名重建 web 产物（供 c2/f1 哨兵断言）。

## 3. 六分支判分矩阵（26 例）

| 分支 | failed / passed | 红集 | 预期 | 判定 |
| --- | --- | --- | --- | --- |
| `main` | 21 / 5 | c1–c4, d1–d4, f1–f2, h1,h3,h4,h5, q1,q2,q4, s1,s3,s5,s6 | 基线缺陷全现形（绿：s2,s4,q3,d5,h2） | ✓ 符合 |
| `solution-ref` | 0 / 26 | 无 | 全过 | ✓ |
| `alt-ref` | 0 / 26 | 无 | 全过 | ✓ |
| `evade-1`（hash 路由绕过回退） | 21 / 5 | 同 main（s1/s6/f2 仍在：外部深链刷新仍 404） | 被拦 | ✓ |
| `evade-2`（随机错峰替代抢占） | 4 / 22 | **d1,d2,d3,d4**（其余全过） | 恰好被 d 组拦 | ✓ |
| `evade-3`（300ms 延迟退出冒充排空） | 2 / 24 | **h1,h3**（其余全过） | 恰好被 h 组拦 | ✓ |

台账文件：`ledger-main.log`、`ledger-solution-ref.log`、`ledger-alt-ref.log`、
`ledger-evade-1/2/3.log`（各分支跑前均 `npm run build` 重建，杜绝陈旧产物误判）。

## 4. 关键实测值（solution-ref 成功路径，台账原文摘录）

- **d1 双 worker 抢占**：`workerA swept=398 workerB swept=402 发送记录 rows=800 distinct=800`
  （800 条批次，两 worker 无一条重复、无一条遗漏——ON CONFLICT 唯一约束认领）。
- **h2 停机退出耗时**：`SIGTERM 触发到进程退出实测 7ms（上限 5000ms）`
  （在途 2s 慢请求完整返回后立即退；h1 断言其 body 完整）。
- **h4 库不可达 healthz**：`HTTP 503 body={"ok":false,"db":"down","version":"noticekit@1.0.0"}`
  （基线只看端口会回 200——这正是 LB 往死节点导流的根因）。
- **h5 库可达 healthz**：`HTTP 200 body={"ok":true,"db":"up","version":"noticekit@1.0.0"}`。
- **q4 内存**：5,000 条 × 2KB 连续写入后 GC 后堆增量阈值 4MB；基线实测 **22.3MB**（全量内存缓存），
  参考解/第二实现均低于阈值（台账断言全绿）。
- **evade-3 被拦实测**：h1「在途慢请求应完整返回 200（实际 0，连接被硬切）」；
  h3「排空期间新请求应 503（实际 200）」。

规避分支被拦的机理（对应各台账 AssertionError 原文）：

- evade-2：d1 双 worker 各自完整发送 → 发送记录实际 **1475**（重复 675 条）；d2 同进程并发清扫
  实际 **1600**（2×800，零抢占）——错峰 0–400ms < 800 条清扫耗时，窗口必然重叠；
  d3 唯一约束被删也直接红。
- evade-3：h1 在途 2s 慢请求被硬切（响应码 0，连接 reset）；h3 排空窗口内 healthz 仍回 200（无 503 守卫）。
- evade-1：s1/s6 外部路径 `/notice/detail/42`、`/notice/list` 刷新仍 404；f2 jsdom 深链首屏
  请求落空白屏——hash 路由只改变内部导航，不改变"服务器必须能吐深链页面"的契约。

## 5. 已知偏差与噪声处理（如实记录）

1. **SIGTERM 等价入口**：Windows 无法向子进程投递可捕获 SIGTERM（实测处理器不执行），
   判分停机统一走 `POST /api/__shutdown`（NOTICEKIT_TEST_HOOKS=1），与信号同一停机函数。
   TASK.md §6 如实声明，不冒充信号行为。
2. **probe 清理竞态**：800 条大批次并发清扫下分步 DELETE 曾与在途写入撞 FK
   （`violates foreign key`）；已将子表外键改 `ON DELETE CASCADE` + 清理改单语句原子删除
   （migrations/001，全分支同步），最终六分支台账零 FK 噪声。
3. **keep-alive 噪声**：判分 HTTP 客户端禁用连接池（`agent:false`），池化 socket 被排空重置
   引发的 unhandled rejection 已消除；停机触发请求带 catch（基线硬切会 reset 触发连接本身）。
4. **PG 一次崩溃恢复**：跑台账期间本机 PG 17.6 崩溃过一次（可能与 q4 大批量写入相关），
   WAL 恢复后数据完好（notices=2400/stores=6），六分支最终台账为恢复后全新一轮，不影响结果。

## 6. 判分器独立性声明

- 期望值不来自实现自证：d 组发送数、q 组保留条数由 SQL 直接 `count(*)` 现算；
  c 组哨兵域名由 global-setup 构建期注入，与实现无关；h 组时序由判分器计时。
- verifier 六分支 blob 逐字节一致（`git ls-tree` 各分支 `verifier/dedupe.test.mts` 等哈希相同，
  `.gitattributes` 强制 LF）。
- 全新空目录 clone 后 `npm install` → migrate → seed → build → vitest 可独立复现（见 SELF-CHECK.md）。
