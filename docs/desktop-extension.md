# 桌面智能体工作台扩展（阶段 1）

本仓库原有的 CLI 是 **TypeScript + DeepSeek Harness（DSH）** 实现，不是 Python LangGraph，因此阶段 1 把 CLI 核心直接封装成 Node Agent 服务，而不是另写一套 Python Agent。Spring Boot 网关作为独立骨架提供，后续可替换 Node 服务中的项目/审批持久化职责。

## 新增结构

```text
cli/                              # 原 CLI 源码、测试与构建脚本（src / tests / scripts）
agent-service/                    # Node HTTP/SSE 服务，复用 cli/src 的 runAgent / session / tools / rules
  src/store.ts                    # 项目、会话、任务、审批的内存状态与原子落盘
  src/runner.ts                   # 远程 approve 回调：暂停等待人工决策后恢复 DSH 循环
  src/policy.ts                   # 工具白名单、高危命令拦截
  src/http.ts                     # REST + SSE 接口
desktop/                          # Tauri 2 + React + TypeScript + Vite 工作台（支持桌面与移动端）
  src-tauri/                      # Tauri 2 壳、窗口配置与目录选择命令
  src/platform.ts                 # 平台适配：窗口控制与目录选择，浏览器降级路径
  src/components/                 # 侧栏、对话、审批弹窗、右侧多面板
spring-boot-agent-gateway/        # Spring Boot 网关骨架（JPA/审批角色/SSE 代理/工具策略）
docker-compose.yml                # PostgreSQL + Redis；Milvus 留待 RAG 阶段
```

## 本地启动

```powershell
# 1. 依赖与原有 CLI 测试
npm ci
npm test

# 2. Agent 服务（默认 127.0.0.1:8787）
npm run dev:service

# 3. 安装桌面端依赖后启动 Tauri 桌面窗口（自动拉起 Vite 开发服务器，需 Rust 工具链）
npm install --prefix desktop
npm --prefix desktop run tauri:dev

# 4. 打包桌面安装包
npm --prefix desktop run tauri:build

# 5. 移动端（Android 需 Android SDK/NDK/JDK；iOS 需 macOS + Xcode）
npm --prefix desktop run android:dev
npm --prefix desktop run ios:dev
```

首次运行在左侧点击“新建项目”选择目标项目目录，再新建会话。勾选“离线演示”可在没有模型接口的情况下验证工具调用与审批链路；真实任务需先在 CLI 中完成 `/setup` 或配置 `web3d-agent.json`。

## 审批链路

1. `POST /api/tasks` 创建任务，SSE 从 `GET /api/tasks/:id/events?after=<seq>` 推送事件。
2. DSH 执行到写文件或命令工具（包括 `git_commit`、`git_branch`）时，`runner.ts` 的 `approve` 回调写入待审批记录并暂停。
3. 前端收到 `approval_required` 后弹出审批卡片；调用 `POST /api/approvals/:id/decide`。
4. `approve` 对应 `approve/reject`，`modify` 会把填写的反馈作为后续用户轮次自动续跑（最多 3 轮）。
5. 审批超时（默认 10 分钟，可用 `WEB3D_APPROVAL_TIMEOUT_MS` 调整）自动拒绝，避免 Agent 永久挂起。

服务端状态文件默认在 `~/.web3d-agent-desktop/state.json`，CLI 会话正文仍在目标项目的 `.web3d-agent/sessions/`。可用 `WEB3D_AGENT_SERVICE_DATA`、`WEB3D_AGENT_SERVICE_PORT`、`WEB3D_AGENT_SERVICE_CORS_ORIGIN` 覆盖。

## 切换到 Spring Boot 网关

```powershell
docker compose up -d
cd spring-boot-agent-gateway
mvn spring-boot:run
```

前端构建时指定：

```powershell
$env:VITE_API_BASE_URL = "http://127.0.0.1:8080"
$env:VITE_API_USERNAME = "admin"
$env:VITE_API_PASSWORD = "change-me"
```

网关的审批接口要求 `APPROVER` 角色，默认用户 `approver` / `change-me`，通过 `GATEWAY_APPROVER*` 环境变量修改。阶段 1 中审批的**权威状态仍在 Node 服务**，网关只在拉取审批列表时写入 PostgreSQL 镜像并转发决策；工具执行策略目前由 `agent-service/src/policy.ts` 强制，`ToolPolicy.java` 预留给后续 MCP Server 统一接入。

> 本机未安装 JDK/Maven，Spring Boot 骨架**未在本环境编译验证**，需要在你的开发环境执行 `mvn test` 确认。

## 当前边界

- 右侧文件树只读预览项目文件，变更页签展示任务写入快照的 diff；支持「当前任务」与「整个项目」两种范围，项目范围按文件分组聚合跨任务写入并支持按文件接受/回滚。支持逐条接受与单条/批量回滚，回滚按写入时间倒序执行、遇冲突立即停止（快照不完整或文件内容已被后续改动时不回滚），单文件快照上限 128k 字符、变更日志保留 200 条。
- 网页预览通过 iframe 加载本地地址；写入前的预览依据服务端只读文件接口在本地推算，不额外落盘。
- 终端面板展示实时工具日志，不是完整交互式 shell；真实命令仍由 CLI 的 `run_command` 在审批后执行，Git 提交与分支操作经 `git_commit` / `git_branch` 走同一命令审批。
- 未实现多租户、自动更新、打包签名与 RAG；这些属于阶段 2/3。
