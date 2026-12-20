# triage-agent

面向研发团队内部 Bug 处理的代码库 Agent 平台：从问题提交、工具取证、证据归因，到隔离副本修复、审批和回写工单。

## 能力

- **受控 Agent Loop**：轮数上限、重复动作检测、证据充分性检查、Plan / Execute 模式；模型只负责请求工具，执行权在平台代码。
- **项目作用域**：按项目绑定代码、数据库、日志和 Wiki；工具返回扫描范围、命中位置和失败类型，区分“无匹配”和“工具失败”。
- **LLM Wiki**：场景文档 + `wiki_lookup` + BM25 路由，沉淀业务规则和排查经验；文档与源码冲突时以源码和运行结果为准。
- **评测与观测**：评测集、二元判定、分场景对比、离线回归 + 在线抽检；使用 Langfuse 记录 trace、评分、耗时和 Prompt 版本。
- **权限与审批**：只读调查免审批；数据变更工单必须写清 SQL、目标对象、影响范围和回退方案，人工审批只登记、不代为执行。
- **隔离修复**：Docker 沙箱路径和进程级独立副本降级路径；代码修复编译、测试通过后交付 diff，主仓不动。
- **上下文治理**：原始消息 / 任务记忆 / 旧历史摘要分开保存；摘要只压缩旧历史，保留最近问答与活跃工具证据。
- **在线抽检与发布状态**：按 traceId 稳定抽样进入在线复核队列；发布状态由离线评测、人工签收和抽检结果共同计算。

## 技术栈

TypeScript、Node.js、pi 框架、SSE、Langfuse（OTLP/HTTP）、LLM Gateway、Docker 沙箱、Vitest。

## 快速开始

```bash
npm install --legacy-peer-deps
npm run build
npm test
```

启动分诊台（默认 8790）：

```bash
export GATEWAY_BASE_URL="http://127.0.0.1:8090/v1"
export WEB_PORT="8790"
npm run web
```

### 环境变量

| 变量 | 说明 |
|---|---|
| `GATEWAY_BASE_URL` | 自研 LLM Gateway 的 OpenAI-compatible 地址 |
| `GATEWAY_API_KEY` | Gateway 鉴权 Key（本地演示可自拟） |
| `WEB_PORT` | 分诊台端口，默认 `8790` |
| `TRIAGE_DATA_DIR` | 本地数据目录，默认 `data` |
| `LANGFUSE_BASE_URL` | Langfuse 地址，如 `https://cloud.langfuse.com` |
| `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` | Langfuse 项目 Key；未配置时写本地 `data/langfuse-events.jsonl` |
| `BUDGET_DEMO_AVAILABLE` / `BUDGET_DEMO_REQUIRED` | 本地预算不足演示（可选） |

Langfuse 使用 OTLP `POST /api/public/otel/v1/traces` 上报 trace；未配置 Key 或网络失败时本地 JSONL 保留日志。

## 常用脚本

```bash
npm run web          # 启动分诊台
npm run eval         # 运行评测（需要 fixtures/repos 或 eval/repos）
npm run review:sample    # 在线抽检：从 data/runs.jsonl 抽样到 data/online-review.jsonl
npm run release:check    # 计算发布状态，输出 data/release-status.json
```

## 页面与接口

- `GET /`：分诊台页面
- `POST /api/login`：本地演示登录
- `POST /api/triage`：SSE 分诊请求（`task`、`project`、`mode`、`sessionId`）
- `GET /api/health`：网关、摘要策略、预算演示、Langfuse、发布状态
- `GET /api/approvals` / `POST /api/approvals/:id/approve|deny`：数据工单审批
- `GET /api/tickets` / `GET /api/runs`：工单与运行记录
- `GET /api/release`：发布状态
- `GET /api/review/samples` / `POST /api/review/sample`：在线抽检队列

## 目录

```text
src/
  web-server.ts        Web/SSE 入口与任务状态
  agent-runner.ts      Agent Loop 装配与轨迹
  history-summary.ts   旧历史摘要策略
  loop-guard.ts        轮数 / 重复动作 / 预算控制
  tools/               代码、数据库、日志、Wiki、工单工具
  approval-store.ts    审批状态机
  langfuse.ts          Langfuse OTLP 接入 + 本地兜底
  review-sample.ts     在线抽检
  release-status.ts    发布状态计算
web/                   分诊台前端
tests/                 离线测试
eval/                  评测用例与报告
fixtures/              演示 Wiki / 小项目（大型 repos 未随仓库提交）
```

## 说明

- 仅使用开源项目副本和合成日志做演示，不包含公司真实代码、工单和日志。
- `data/`、`node_modules/`、`dist/` 和大型测试仓库不提交到仓库；首次运行请按本地环境放置测试项目与依赖。
- 本地演示账号和默认配置仅用于开发，不应直接暴露到公网。
