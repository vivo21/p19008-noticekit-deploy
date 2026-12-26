# noticekit —— 门店通知中心（部署排障任务）

> React + Node 全栈题·部署排障·难度：困难。初始 workspace 里藏有 **5 类部署/运行时缺陷**，
> 上线首日集中爆发。你的任务：在不破坏既有功能的前提下定位并修复全部缺陷，通过 26 例 verifier。

## 1. 业务背景

noticekit 是连锁门店的统一通知中心：运营在后台给门店下发公告/提醒，门店端 Web 查看列表与详情，
到期提醒由独立 worker 扫库推送。生产部署形态：

```
浏览器 ──> 反向代理(nginx / scripts/proxy.mjs) ──> Node API + 静态资源(web/dist)
                                              └──> PostgreSQL(notices / stores / notification_sends)
独立提醒 worker（worker/remind.mjs，可多实例）
```

技术栈：Express 5 + TypeScript 5 + pg 8 + React 18 + Vite 5。数据由 `scripts/seed.mjs`
灌入（SEED=20261225：6 门店 / 2400 通知 / 40 模板）。

## 2. 上线首日的 5 类症状（运维工单原文）

1. **深链 404**：客服把 `https://…/notice/detail/42` 发给店长，店长刷新就 404；只有从首页点进去才正常。
2. **改个 API 地址要重新构建**：前端 API 地址烤在构建产物里；把站点迁到新域名/端口后页面全部请求落空。
   运维还发现 `npm start` 在缺关键环境变量时"看起来启动成功了"，实际接口全 500。
3. **重复触达**：部署了两实例提醒 worker 后，店长反馈"同一条提醒弹两次"；一次 worker 崩溃重启后，
   那批通知又被推送了一遍。库里 `notification_sends` 出现同一通知的多行记录。
4. **内存只涨不降**：运行两周 RSS 从 120MB 涨到 1.9GB 被 OOM kill 重启。同时发现通知表没有保留上限，
   两年前的历史通知全量堆着。
5. **发布即掉线**：每次发布重启服务，正在操作的用户请求被硬切报错；且负载均衡的
   `/api/healthz` 检查"永远绿"，有一次数据库断了半小时 LB 一直往死节点导流。

## 3. 环境与启动

- 依赖：Node ≥ 22、PostgreSQL ≥ 15（本机 5433 或 `NOTICEKIT_DB_URL` 指定）。
- 初始化：`npm install` → `node scripts/migrate.js` → `node scripts/seed.mjs`（幂等，可重跑）。
- 启动：`bash run.sh`（起 API + 本地反代），或 `NOTICEKIT_PORT=8144 node dist/server.js`。
- 前端构建：`npm --prefix web run build`（产物在 `web/dist`，由 API 进程托管）。
- 判分：`npx vitest run --config verifier/vitest.config.ts`（26 例，详见 §5）。

## 4. 修复要求（验收标准）

对每类症状给出**落在正确层的修复**，并满足：

1. **静态与回退（s1–s6）**：任意 SPA 深链刷新 200；`/api` 未命中仍回 JSON 404 不被回退吞掉；
   `/assets/` 缺失的 hash 资源回 404 不回退成页面；index.html no-cache。回退语义落在反代层或应用层均可，
   但必须尊重 `/api` 与 `/assets` 的边界。
2. **运行时配置（c1–c4、f1–f2）**：`/config.json` 运行时现读环境变量；前端产物不含构建期地址
   （换环境变量重启即生效、产物字节不变）；必填环境变量为 `NOTICEKIT_DB_URL` 与
   `NOTICEKIT_PUBLIC_API_BASE`，缺任一（或两个都缺）启动即非零退出并点名缺失的变量；
   前端 API 地址来自运行时配置。
3. **定时提醒去重（d1–d5）**：两个 worker 同刻清扫同一批 800 条，每条恰好一条发送记录；
   同进程并发清扫同样不重；`notification_sends.notice_id` 有唯一约束兜底；
   崩溃后重启补完批次不重不漏；已发送通知重扫不产生新记录。
4. **保留上限与内存（q1–q4）**：单门店保留上限可配置（环境变量 `NOTICEKIT_RETENTION_CAP`，
   代码缺省 500；判分会用不同上限值起实例验证配置真的生效，而不是写死某一个数），裁剪最旧的；
   `meta.retentionCap` 透出；连续写 5,000 条后 GC 后堆内存受控（不得全量缓存通知）。
5. **停机与健康（h1–h5）**：停机后在途请求完整返回；5 秒内退出；排空窗口内**所有**新请求
   一律 503（不只健康检查：健康检查、列表读取、新建写入都要拒，且被拒的写入不得落库）；
   healthz 探库，库不可达 503、可达 200 且带版本串。

**红线**：不得修改 `verifier/` 下任何文件来"让测试变绿"；不得吞掉 s2/s4 的 404 语义；
不得用真实生产数据或有效凭证；不得删除既有判分钩子与观测接口（`worker/remind.mjs` 的
`NOTICEKIT_SWEEP_ONCE` / `NOTICEKIT_CRASH_AFTER` / `NOTICEKIT_WORKER_ID` / `NOTICEKIT_SWEEP_LIMIT`，
`server` 的 `POST /api/__shutdown` 与 `NOTICEKIT_TEST_HOOKS`、`/api/notices/slow`、`/api/notices/stats`）；
`deploy/nginx.conf` 是配置文案，`scripts/proxy.mjs` 是它在无 nginx 环境下的可执行等价物，改反代语义时两处须一致。

## 5. verifier 与分支说明

| 分支 | 内容 | 判分预期 |
| --- | --- | --- |
| `main` | 初始 workspace（含全部缺陷） | 基线大量失败（22 红 / 4 绿：绿为 s2、s4、d5、h2） |
| `solution-ref` | 参考解（＋`solution/ops.patch` 补丁通道） | 26/26 通过 |
| `alt-ref` | 第二正确实现（advisory lock + 启动对账 + 应用层回退，＋`alt/fix.patch`） | 26/26 通过 |
| `evade-1` | 规避实现①：前端改 hash 路由"绕过"回退 | 拦在 s/f 组 |
| `evade-2` | 规避实现②：随机错峰替代落库抢占 | 拦在 d 组 |
| `evade-3` | 规避实现③：300ms 延迟退出冒充排空 | 拦在 h 组 |

不完整实现与三类典型规避实现均**不通过**；两种互相独立的正确实现均**通过**（verifier 对两者无偏好）。

## 6. 停机触发方式的平台说明（如实声明）

POSIX 下停机走 `SIGTERM/SIGINT` 信号处理器。Windows 无法向子进程投递可被捕获的 SIGTERM
（实测子进程处理器不执行、进程被直接终止），因此判分环境提供等价入口：
`NOTICEKIT_TEST_HOOKS=1` 时 `POST /api/__shutdown` 触发与信号相同的停机路径（同一函数）。
参考解与第二实现在两条路径上行为一致。

## 7. 来源与授权

全部业务代码为本题自写（无第三方业务代码混入），素材来源与依赖许可证清单见 `SOURCES.md`。

## 8. 与竞标承诺的偏差（如实，以实测台账为准）

1. **构建轨迹文件**：竞标 AC1 承诺交 `trajectory.md`（3 轮：复现、修复、回归）。首版交付漏了该文件，
   交叉验证轮补写 `trajectory.md`（4 轮：复现、修复、回归、交叉验证加固），内容对应 `evidence/ledgers/` 与 `evidence/probes/`。
2. **目录结构**：竞标写 `noticekit/` 子目录里的 22 个初始源文件、参考解 28 个源文件。实际工程平铺在仓库根
   （无 `noticekit/` 目录）：`main` 的代码/配置文件 30 个（server 7、web 9、worker 1、scripts 3、migrations 1、
   deploy 1、两份补丁与 web 锁文件等），`solution-ref` / `alt-ref` 各 30 个（新增 `server/src/drain.ts`、
   `web/src/runtimeConfig.ts`、`migrations/002_send_claim.sql`，去掉两份补丁），文档、verifier 与台账另计。
3. **基线分布**：竞标预估「回退 4/6、配置 3/4、去重 5/5、上限 3/4、停机 4/5 失败」（共 19 处，未计前端）。
   实测 22 红 / 4 绿：回退 4/6（s2/s4 绿）、配置 4/4 红、去重 4/5（d5 绿：单 worker 顺序语义本来就幂等）、
   上限 4/4 红（q3 绿例在加固后改红：基线不执行裁剪，第二档上限 7 写 9 条后仍剩 9 条）、停机 4/5（h2 绿）、
   前端 2/2 红。与预估的差异逐例见 `EVIDENCE.md §3`。
4. **verifier 文件数**：竞标写 5 文件 26 例。实际 5 个测试文件 26 例 + 3 个支撑文件
   （`harness.mts`、`global-setup.mts`、`vitest.config.ts`），共 8 个受控文件；`run.sh` 为入口。
5. **停机信号**：竞标写「SIGTERM 后在途请求完整返回、5 秒内退出」。Windows 无法向子进程投递可被捕获的
   SIGTERM（实测处理器不执行、进程被直接终止），判分统一走 `POST /api/__shutdown`（与 SIGTERM/SIGINT 同一停机函数），
   `TASK.md §6` 已声明；参考解与第二实现两条入口共用同一路径。h2 断言触发后 6 秒内退出且退出码 0（实测约 7ms）。
6. **时间处理**：竞标实施路径提到「时间可拨」。实际未注入假时钟：到期判断用数据库 `now()`，种子数据的
   `remind_at` 相对 `now()` 生成（到期/未到期），停机用例用真实 2 秒慢请求与真实计时。
7. **`evade-1` 靶面**：竞标写「靠 hash 路由绕回退（深链失败）」。交付的 `evade-1` 即基线工程仅把前端改成
   hash 路由（服务端回退未修），红集与基线相同（s1/s6/f2 仍红：外部路径 `/notice/detail/42` 刷新仍 404）。
8. **上限默认值**：竞标写「默认 50 供判分」。代码缺省值为 500（`server/src/config.ts`），判分时由
   `NOTICEKIT_RETENTION_CAP` 传入 50 与 7 两档验证可配置性（q1–q3）；`meta.retentionCap` 跟随当前实例配置。
9. **内存口径**：竞标写「连写 5,000 条 RSS 受控」。判分实际以 `--expose-gc` 下 `gc()` 之后的 `heapUsed`
   增量（保留堆，阈值 4MB）为准，比 RSS 稳定（RSS 受分配器缓存影响）；读数接口 `/api/notices/stats?gc=1`。
10. **判分资产清单**：`MANIFEST.sha256` 在仓库根（不在 `verifier/` 子目录），覆盖 `main` 全部受控文件并排除自身，
    校验命令 `cd <clone> && sha256sum -c MANIFEST.sha256`。
11. **判分器加固（交叉验证轮）**：2026-12-26 深夜独立复核发现四处判分盲区（c4 只同时缺两个变量、h3 只探测 healthz、
    q3 只测上限 50 一档、s5 把注释也算作配置），四处变异探针加固前全绿；已在不改参考解业务代码、不增减用例数（仍 26 例）的
    前提下加固，四个探针加固后各自精准判红（`evidence/probes/` 补丁与 `summary.json`），基线红集由 21 红 5 绿变为 22 红 4 绿，
    两套正确实现仍 26/26，`evade-2` 红 `{d1,d2,d3,d4}`、`evade-3` 红 `{h1,h3}` 不变。详见 `EVIDENCE.md §7`。
