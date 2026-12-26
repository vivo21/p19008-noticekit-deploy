# 来源与授权说明（SOURCES）

## 1. 业务代码来源

- 本题全部业务代码（`server/`、`worker/`、`web/src/`、`migrations/`、`scripts/`、`verifier/`、
  `deploy/`、`run.sh`）为**本题自写**，不含任何第三方业务代码、教程代码片段或竞赛题内容。
- 场景为虚构的连锁门店通知中心，**不含真实生产数据、有效凭证或个人隐私**：
  - 种子数据全部由 `scripts/seed.mjs` 以固定种子（SEED=20261225）程序化生成；
    门店名为合成名（"星光广场店"等虚构名），通知内容为模板化合成的运营公告文本。
  - 数据库连接默认指向本机 PostgreSQL，无任何外部服务地址或真实密钥。
- 代码中不含真实 API 密钥、令牌、内网域名；`NOTICEKIT_TEST_HOOKS` 停机钩子仅用于判分环境，
  生产形态下不开启（见 TASK.md §6）。

## 2. 依赖清单与许可证

| 包 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| express | 5.1.0 | MIT | API 服务框架 |
| pg | 8.13.1 | MIT | PostgreSQL 驱动 |
| typescript | 5.7.2 | Apache-2.0 | 编译 |
| vitest | 2.1.8 | MIT | 判分框架（内置 esbuild 直跑 TS 用例） |
| jsdom | 25.0.1 | MIT | 前端用例 DOM 环境 |
| @types/express、@types/node、@types/pg | — | MIT | 类型声明 |
| react / react-dom | 18.3.1 | MIT | 前端框架 |
| vite | 5.4.11 | MIT | 前端构建 |
| @vitejs/plugin-react | 4.3.4 | MIT | Vite React 插件 |
| @types/react、@types/react-dom | — | MIT | 类型声明 |

以上均为 npm 公共包，其许可证均允许在评测/训练场景中分发、改写与加工。
`npm install` 产生的完整依赖树（含传递依赖）以 `package-lock.json` 锁定版本为准；
其许可证以各包 `package.json` 的 `license` 字段为准（MIT / Apache-2.0 / ISC 类宽松许可）。

## 3. 授权范围

作者确认：本交付物（含全部自写代码与文档）授权平台用于 AI 模型训练与评测，并允许改写加工；
不侵犯任何第三方权利。种子数据为程序合成内容，不存在数据主体。
