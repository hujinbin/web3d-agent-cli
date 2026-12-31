# Web3D Agent CLI 架构

CLI 基于 DeepSeek Harness 的核心插件组合，使用兼容 OpenAI 的 Chat Completions 协议接入模型。固定依赖 DSH `0.2.1-rc.5` 与 Cordis `4.0.5`，版本通过 `package-lock.json` 锁定。

CLI 源码位于 `cli/src/`，测试位于 `cli/tests/`，构建脚本位于 `cli/scripts/`。

```text
cli/src/cli.ts
  ├─ config.ts             配置优先级与参数校验
  ├─ setup.ts              模型发现与首次配置向导
  ├─ terminal.ts           终端提问、隐藏输入与历史处理
  ├─ credentials.ts        按接口地址绑定的本机凭据
  ├─ rules/index.ts        内置规则 + 项目规则 → system prompt（复用清单识别）
  ├─ context/              仓库地图与上下文索引
  │   ├─ manifests.ts      根目录依赖清单、入口与构建配置识别
  │   ├─ languages.ts      源码文件类型与语言标签
  │   ├─ repoMap.ts        有界仓库地图构建与预算裁剪
  │   ├─ compaction.ts     上下文增量摘要、锚点与配对保护裁剪
  │   └─ render.ts         地图 Markdown 与系统提示摘要渲染
  ├─ storage.ts            私有状态目录的安全创建与链接校验
  ├─ plans.ts              计划文档解析、存储与状态流转
  ├─ session.ts            用户轮次与配对工具消息的本地存储
  ├─ tools/project.ts      本地 check 与 check_project 的共享诊断
  ├─ tools/repoMap.ts      只读 repo_map 工具入口
  └─ runtime/dsh.ts        DSH 运行时与接口桥接
       ├─ Cordis Context
       ├─ DSH AgentRegistry / AgentLoop
       ├─ DSH LlmRuntime → providers/openai.ts 或 DemoProvider
       ├─ DSH SessionStore / SessionProjectionRegistry
       ├─ DSH SystemPrompt
       └─ DSH ToolRuntime → 审批与 tools/index.ts
                                └─ tools/workspace.ts
```

## 一次任务如何执行

启动时按命令行、环境、项目、用户与内置默认值的顺序解析配置。交互环境缺少模型时先运行设置向导，再创建普通聊天任务。`/model` 和 `/setup` 在 CLI 层处理，设置输入直接交给用户配置及凭据模块。DSH 收到的是用户提交的开发任务。

普通模型设置写入用户目录的 `.web3d-agent/config.json`，凭据使用规范化的最终 Chat Completions 地址绑定。Windows DPAPI、macOS 钥匙串和 Linux Secret Service 为系统存储路径，系统存储不可用时使用用户目录中的 AES-GCM 加密文件。密钥经标准输入交给系统进程。终端通过统一的 readline 输出通道隐藏输入，并在 history 事件中恢复输入前的历史。

1. 创建本次任务的 Cordis Context，挂载 DSH 的模型、会话、投影、系统提示词、工具和 AgentLoop 服务。
2. 将既有 Session v1 历史保留为请求前缀，当前任务通过 DSH 的 `followup()` 提交。
3. DSH AgentLoop 生成模型请求，适配层按完整用户轮次应用字符预算，并交给既有 Provider。
4. Provider 完整校验工具调用和结束原因后，映射为 DSH 的文本、思考和工具调用内容块。
5. DSH ToolRuntime 按顺序调度工具，工作区工具的执行入口检查模式和审批，并使用原有文件读取证据与路径检查。
6. 将 DSH 当前任务的消息投影到 Session v1，保留思考协议字段、原始工具参数和配对结果，保存后进入下一步。
7. 达到模型调用轮次限制、取消或发生错误时，等待 DSH 执行收敛，补齐工具结果并保存，随后释放 Context。

`maxParallelToolCalls` 设置为 `1`，保持编辑顺序与文件状态一致。流式输出期间只显示普通文本，工具参数在完整响应通过校验后进入 DSH。`cli/src/agent.ts` 的 `runAgent()` 保留原有接口并委托 DSH 运行时，预算和结果大小处理在此共享。

## 规则与权限

领域规则描述质量要求：Three.js 资源所有权、动画、相机与性能，以及 Python API 契约、异步边界、持久化与验证。规则不会自动把项目改造成特定框架。

运行时权限独立于自然语言规则。修改与命令分别决策；`plan` 拒绝任何写入与命令。文件工具拒绝常见私密路径与工作区外访问。命令工具需要单独授权，批准后没有操作系统层面的隔离。

## 状态与恢复

会话位于目标项目的 `.web3d-agent/sessions/<UUID>.json`。每次保存使用临时文件和替换，恢复时验证版本、工作目录及工具调用配对。既有 v1 文件可以继续加载，历史中已保存的 `reasoning_content` 会在后续模型请求中回传。用户主动输入和命令输出也属于会话正文。

每个用户任务创建一份进程内 DSH 会话，使用 DSH 的消息投影更新已有会话文件。持久化格式继续采用本项目的 Session v1。下一用户任务从这些历史消息恢复模型上下文，DSH 运行时重新建立。这一实现面向当前文本与工具调用协议。DSH 的其他插件和原生日志扩展需要各自的接入与持久化处理。

文件读取证据仅驻留当前进程。较大文件按完整行分页，最终序列化大小也计入输出预算；同一版本的全部行都被返回后才获得完整读取状态。覆盖前验证当前内容与读取版本的 SHA-256 一致；恢复历史不恢复读取授权。写入保护减少覆盖较新修改的风险，但不提供跨进程锁或完整事务。文件符号链接明确拒绝编辑，避免把重命名写入误用于替换链接本身。

当前版本根据字符数约束请求，超过预算时由 `cli/src/context/compaction.ts` 按完整用户轮次移出旧历史，并从未完成工具调用保护的角度确认切分点前没有待返回调用。被移出的轮次按用户目标、工具操作与助手结论抽取为本地增量摘要，不调用模型扩写；摘要锚点记录已覆盖的会话前缀，随会话保存为可选字段 `compaction`（缺省兼容旧会话），后续请求只对新增被移出前缀追加。摘要提示计入请求预算，剩余空间不足时收缩摘要上限，当前任务超出预算仍会停止，不拆散工具调用与结果。本地原始会话历史始终保留。

## 计划文档与确认执行

`cli/src/plans.ts` 将 `plan` 模式的最终助手回复按本地规则抽取为 `PlanDocument`：识别「目标」「步骤」「验证」「风险与注意事项」Markdown 小节，步骤优先取步骤类小节的列表项，缺失时回退到全文编号列表或原文；涉及文件从步骤与目标中的路径提取，并经 `normalizeProjectPath()` 过滤工作区外与受保护路径。解析不调用模型扩写，缺失内容不虚构。

计划保存到目标项目 `.web3d-agent/plans/<UUID>.json`，与 `session.ts` 共用 `storage.ts` 的私有目录创建逻辑：拒绝符号链接目录、文件采用临时文件替换、限制大小并校验版本、工作目录与字段约束。`.web3d-agent/plans` 与 `sessions` 一样属于内部状态，文件工具拒绝直接读取。

状态流转限定为 `pending` → `approved` 或 `rejected`，仅 `approved` 可执行，完成执行后标记 `executed`。CLI 在 `plan` 模式任务完成后自动保存计划并提示，`plan list/show/approve/reject/execute` 管理状态；`execute` 强制读取计划绑定的会话，在非 `plan` 模式下把执行提示作为新用户任务交给原会话，因此仍经过现有模式权限与审批，完成后才标记 `executed`。Agent 服务在任务完成后发出范围限定的 `plan_created` 事件，提供 `GET /api/projects/:id/plans` 与 `POST .../approve|reject|execute`，执行复用 `startTask` 在计划会话继续对话并发出 `plan_updated`。服务不改变计划会话、项目归属或审批边界。

桌面工作台在 `desktop/src/api.ts` 封装上述计划接口，`store.ts` 按当前项目加载计划并在收到 `plan_created`/`plan_updated` 事件后刷新。右侧“计划”页签（`PlansPanel.tsx`）展示计划列表与详情（目标、步骤、涉及文件、验证、风险与原始规划回复），对待确认计划提供批准与拒绝，对已批准计划在执行前切换到计划绑定的会话并发起执行任务；执行仍沿用当前模式与审批，plan 模式下按 ask 降级，运行中任务未结束时不重复发起。侧边栏“待审批”筛选与标题栏待办计数同时纳入待确认计划。

## 桌面与移动端外壳（Tauri 2）

`desktop/src-tauri/` 是 Tauri 2 外壳：`src/lib.rs` 暴露 `choose_directory` 命令（`tauri-plugin-dialog` 阻塞式文件夹选择）并以 `#[cfg_attr(mobile, tauri::mobile_entry_point)]` 标记移动端入口，`src/main.rs` 只负责调用 `verin_lib::run()`。`tauri.conf.json` 配置 Vite 开发/构建命令与窗口（无边框自绘标题栏）；`capabilities/default.json` 只授予主窗口最小权限（`core:default`、`dialog:allow-open`），业务命令由 Rust invoke handler 注册；`tauri.android.conf.json` 覆盖移动端窗口配置并声明 Android 最低 SDK。

前端平台适配集中在 `desktop/src/platform.ts`：`chooseDirectory()` 与 `windowControls` 使用 Tauri 注入的 `window.__TAURI__`，在纯浏览器下退回提示输入路径与 `window.close()`；`isMobile()` 通过 User-Agent 判断移动端，`TopBar.tsx` 在移动端隐藏自绘窗口控制与菜单栏，`styles.css` 在 `max-width: 820px` 下把三栏改为纵向滚动布局。`api.ts` 对移动端默认使用 `10.0.2.2:8787`（Android 模拟器访问宿主机），仍可由 `VITE_API_BASE_URL` 覆盖以连接局域网内的 Agent 服务。移动端与桌面端共享同一 React 渲染层和 Agent REST/SSE 接口，不改变任何权限、审批或工作区边界。

## 本地项目诊断

`inspectProject()` 同时服务 `check_project` 模型工具与 `web3d-agent check` 命令。检查使用有界文件枚举、源码采样和文本匹配。Three.js 清理线索按文件计算，Python 线索记录匹配行，读取失败与采样限制进入跳过统计。

报告中的 `schemaVersion` 为 `1`，`summary` 提供实际读取数量，`limits` 与 `coverage` 提供覆盖范围，诊断包含稳定代码、路径、行号、证据和 `review` 级别。命令和工具共享现有路径过滤与输出预算。

## 仓库地图与上下文索引

`cli/src/context/` 承载上下文索引，按职责拆分：

- `manifests.ts` 一次性扫描根目录清单（`package.json`、Python 清单、`go.mod`、Java 构建、`Cargo.toml` 等）与常见构建配置，输出技术栈、脚本、依赖和入口候选。`rules/index.ts` 的 `init` 模板与仓库地图共用这一实现，避免两处解析结论不一致；入口路径拒绝绝对路径、盘符、`..` 与受保护文件名。
- `languages.ts` 统一源码扩展名模式与语言标签，供仓库地图文件类型统计与 `review.ts` 复用。
- `repoMap.ts` 的 `buildRepoMap()` 复用 `walkFiles` 有界遍历（深度 5、最多 1500 个文件），统计深度 1–2 的目录与文件类型，合并清单入口（`lstat` 确认普通文件且非链接）与约定入口，按依赖 40、目录 20、入口 12、文件类型 8 等上限裁剪并记录 `coverage`。输出超出 24,000 字符时从末尾明细逐项移除并标记 `outputTrimmed`。`check_project` 把自己的文件枚举传入 `buildRepoMap()`，避免同一轮检查重复遍历。
- `render.ts` 分别渲染人读 Markdown（`map` 命令）与紧凑系统提示摘要。

`map` 命令与只读工具 `repo_map` 调用 `inspectRepoMap()`；`check` 报告内嵌同一份 `repoMap`，任务运行时每轮重新生成摘要并通过 `buildSystemPrompt({ repoMap })` 注入规则之前。地图只读取目录枚举与根目录清单，不解析跨文件引用、不运行构建，也不改变任何路径、审批或只读模式边界。桌面服务与 Java 网关白名单同步放行 `repo_map`。

## 验证分层

- Provider 测试使用本机 HTTP 服务，检查实际请求映射、SSE 分片与错误边界。
- 工具测试使用临时目录，检查路径、过期写入、文字替换、进程超时和取消。
- Agent 测试挂载真实 DSH 核心服务，使用可控模型响应检查审批、结果配对、投影、预算和循环停止。
- CLI 测试启动真实 Node 子进程，贯通初始化、离线工具执行与会话恢复。

离线演示只模拟模型决策，目录检查等工具真实执行。它不证明某个商业模型或网关可以连通。`check_project` 的启发式观察也不等同于 Python 测试、前端构建或 Three.js 实际渲染结果。

DSH 预览包固定的 Zod 版本通过本项目 `overrides` 覆盖为 `4.6.7`。构建先执行 TypeScript 编译，再通过 `cli/scripts/build-cli.mjs` 将 DSH 和 Zod 编入 CLI 入口。DSH 相关包作为构建依赖维护，发布包中的命令使用已构建的运行时。

构建脚本固化 CLI 与 DSH 内部的版本元数据，并验证产物的外部引用全部属于 Node 内建模块。DSH `dsh-llm` 读取版本元数据的位置按固定版本匹配，升级上游包时需重新核对该构建适配。独立目录测试确认入口文件可以单独启动 DSH、模型适配和工具执行。

相关接口见 [DSH 官方源码](https://github.com/deepseek-ai/deepseek-harness) 与 [固定版本 AgentLoop 包](https://www.npmjs.com/package/@deepseek-ai/dsh-agent-loop/v/0.2.1-rc.5)。
