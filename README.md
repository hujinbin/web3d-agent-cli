# Web3D Agent CLI

面向 **Three.js 3D 应用与 Python 后端**的编程智能体终端工具。基于 **DeepSeek Harness（DSH）** 的 AgentLoop、模型适配、会话投影和工具运行时，使用 TypeScript 实现终端交互、兼容 OpenAI 的接口、项目规则和工作区工具。

固定使用 DSH 核心插件 `0.2.1-rc.5` 与 Cordis `4.0.5`。通过嵌入核心插件启动运行时，`run`、`chat` 和离线演示均由 DSH 调度模型与工具。[DSH 官方仓库](https://github.com/deepseek-ai/deepseek-harness)

```text
web3d › 检查模型切换后 GPU 内存持续增长的问题，修复并运行现有检查

  模型 → 搜索/读取 → 工具结果 → 模型 → 编辑/验证 → 最终说明
                    ↑ 项目规则、执行权限与文件状态检查 ↑
```

仓库还附带桌面智能体工作台和可选的 Spring Boot 网关，具体组成见下文“仓库结构”。

## 仓库结构

仓库包含四个可独立运行的子项目，共用以目标项目为单位的工作区约定（`web3d-agent.json`、`AGENTS.md`、`.web3d-agent/`）：

```text
web3d-agent-cli/
├── cli/                          # 终端智能体：DSH 运行时、模型适配、工具、规则、会话
│   ├── src/                      # CLI 源码
│   ├── tests/                    # node --test 测试
│   └── scripts/build-cli.mjs     # esbuild 自包含构建脚本
├── agent-service/                # Node HTTP/SSE 服务，复用 cli/src 的运行时
│   └── src/                      # 项目/会话/任务/审批状态，REST + SSE
├── desktop/                      # Tauri 2 + React + Vite 桌面与移动端工作台
│   ├── src-tauri/                # Tauri 2 壳：窗口命令、目录选择、桌面/移动配置
│   └── src/                      # 三栏界面、审批弹窗、代码与预览面板、平台适配
├── spring-boot-agent-gateway/    # Spring Boot 网关骨架（JPA + 审批角色 + SSE 代理）
├── docs/                         # 架构与桌面扩展说明
├── docker-compose.yml            # PostgreSQL + Redis；Milvus 留待 RAG 阶段
├── package.json                  # 根脚本：CLI / Agent 服务 / 桌面
└── tsconfig.json                 # CLI 与 agent-service 的编译范围
```

三条运行路径：

```text
CLI        独立进程，直接读写目标项目
桌面端     Vite / Tauri 2 → Agent 服务(8787) → DSH 运行时 → 目标项目
移动端     Tauri 2 Android/iOS → Agent 服务(8787，局域网或 VITE_API_BASE_URL) → DSH 运行时 → 目标项目
网关模式   Vite / Tauri 2 → Spring Boot(8080) → Agent 服务(8787) → 目标项目
```

## 安装与首次配置

需要 **Node.js 22 或更新版本**。Python 只在目标项目的后端任务需要时使用，CLI 本身不依赖 Python。

发布到 npm 后，用户安装并启动命令。

```powershell
npm install -g web3d-agent-cli
web3d-agent
```

也可以直接运行 `npx web3d-agent-cli`。首次交互启动会打开模型向导，选择服务或自定义 API 地址，隐藏输入 API Key，再从接口返回的列表选择模型。接口提供方决定可用模型，选用支持 `tools` / `tool_calls` 的模型即可开始开发任务。模型列表暂不可用时，可以手动输入提供方的模型 ID。

模型设置保存在用户目录的 `.web3d-agent/config.json`，之后进入其他项目时复用。聊天中可以调整模型和连接。

```text
/model                   从当前接口的模型列表选择
/model your-model-id     直接切换模型 ID
/setup                   修改接口地址和 API Key
```

独立运行 `web3d-agent setup` 也可以完成配置。切换后本轮立即应用，选择会保存为用户默认设置。环境变量和项目中显式指定的字段按下文优先级加载。

密钥按 API 地址绑定存储。Windows 使用当前用户的 DPAPI 加密，macOS 优先使用钥匙串，Linux 优先使用 Secret Service。系统存储不可用时使用 AES-GCM 文件存储，主密钥与密文保存在用户目录并限制文件权限。文件回退的保护能力取决于该用户目录的访问权限。

连接自定义服务时填写 API 根地址，程序会处理 `/chat/completions` 后缀。免认证接口可以留空 API Key。命令行、环境变量和项目配置仍适合脚本调用。

```powershell
web3d-agent init -C E:\github\your-web3d-project
web3d-agent chat -C E:\github\your-web3d-project

# 本地服务也可以直接指定
web3d-agent run "检查场景资源销毁" --base-url http://localhost:11434/v1 --model your-model
```

## 已实现的能力

- DSH 驱动的模型与工具循环，工具串行执行，终止前等待当前执行收敛。
- 交互式对话和单次任务；流式文本输出，工具参数完整组装后才执行。
- 自定义模型、Base URL、密钥环境变量；可切换非流式 JSON。
- 首次启动向导、接口模型列表、用户级默认设置和加密凭据存储，聊天内支持 `/model` 与 `/setup`。
- 会话内斜杠命令：`/init` 生成或补全 `AGENTS.md` 与项目规则并立即重新加载，`/clear` 清空当前会话上下文，`/copy` 复制最近一条助手回复到系统剪贴板。
- DeepSeek 思考内容 `reasoning_content` 的 JSON / SSE 采集、历史回传和会话恢复。
- 14 个内置工具：列目录、读文件、文字搜索、写文件、精确编辑、命令执行、项目启发式检查、只读仓库地图 `repo_map`，以及结构化 Git 工具 `git_status` / `git_diff` / `git_commit` / `git_branch` / `git_pr` / `git_review`。
- Three.js、Python 后端和通用工程三组内置规则，加上目标项目的 `AGENTS.md` 与补充规则。
- `ask`、`auto-edit`、`plan` 模式，文件编辑和命令执行分别授权。
- 文件读取状态与 SHA-256 检查，防止覆盖读取后已变化的内容。
- 项目内会话持久化、恢复与取消，工具调用和结果配对保存。
- 请求超时、命令超时、输出大小、模型调用轮次和上下文字符预算。
- 不需要模型或网络的演示模式，以及本地 HTTP 模拟服务测试。
- `check` / `check --json` 本地项目诊断，以及 `doctor --json` 运行时与配置报告。
- `web3d-agent map [--json]` 在输出预算内生成项目仓库地图：复用根目录清单识别给出技术栈、依赖、脚本、构建配置与约定入口，并按目录与文件类型汇总；`check` 报告与每轮系统提示复用同一份摘要。
- `web3d-agent pr [--base <引用>] [--json]` 生成当前分支相对基线的 PR 描述初稿（建议标题、摘要、变更列表、改动文件、测试说明），只读取 `base...HEAD` 的提交与行数统计，不包含工作区未提交改动。
- `web3d-agent review [--base <引用>] [--json]` 输出代码评审报告初稿：按路径、改动行数与新增行启发式规则给出高/中/低风险发现、文件分级、检查项与测试建议，不执行任何命令。
- plan 模式产出结构化计划文档：web3d-agent plan list/show/approve/reject/execute <ID> 管理待确认状态，计划保存到目标项目 .web3d-agent/plans/（模型工具不可直接读取）；批准后在原会话执行，仍受当前模式与审批边界约束。Agent 服务提供对应的 /api/projects/:id/plans 查询与批准、拒绝、执行接口；桌面工作台右侧“计划”页签可查看计划文档并批准、拒绝或在原会话执行。
- 桌面工作台：Node Agent HTTP/SSE 服务、Tauri 2 + React 三栏界面、远程审批弹窗与实时工具日志、项目文件树与只读预览、写入前 Diff 预演、任务变更 Diff、逐条接受与批量接受/回滚、跨任务按文件分组聚合与按文件接受/回滚、计划文档确认视图。
- 移动端工作台：同一套 React 渲染层与 Tauri 2 壳，Android/iOS 复用相同界面；平台适配层在移动端隐藏桌面窗口控制与自绘菜单、三栏转为纵向滚动，并默认连接 `http://10.0.2.2:8787`（Android 模拟器访问宿主机）以便通过 `VITE_API_BASE_URL` 指向局域网 Agent 服务。
- 可选 Spring Boot 网关骨架：JPA 持久化、审批角色与 Agent 服务代理。

## 检查项目与 DSH 配置

```powershell
# 直接检查现有 Three.js / Python 源码
web3d-agent check -C E:\github\your-web3d-project
web3d-agent check -C E:\github\your-web3d-project --json

# 输出预算内的仓库地图（Markdown 或 JSON）
web3d-agent map -C E:\github\your-web3d-project
web3d-agent map -C E:\github\your-web3d-project --json

# 查看实际安装的 DSH 版本、接口配置和规则来源
web3d-agent doctor -C E:\github\your-web3d-project --json

# 生成当前分支相对基线的 PR 描述初稿（Markdown 或 JSON）
web3d-agent pr -C E:\github\your-web3d-project --base main
web3d-agent pr -C E:\github\your-web3d-project --base main --json

# 输出基于已提交变更的代码评审报告初稿
web3d-agent review -C E:\github\your-web3d-project --base main
web3d-agent review -C E:\github\your-web3d-project --base main --json

# 规划模式生成待确认计划，再查看、批准并在原会话执行（演示模式）
web3d-agent run "规划场景销毁逻辑的修改步骤" --mode plan --demo -C E:\github\your-web3d-project --json
web3d-agent plan list -C E:\github\your-web3d-project
web3d-agent plan show <计划ID> -C E:\github\your-web3d-project
web3d-agent plan approve <计划ID> -C E:\github\your-web3d-project
web3d-agent plan execute <计划ID> -C E:\github\your-web3d-project --demo --json
web3d-agent plan reject <计划ID> -C E:\github\your-web3d-project

# 使用 DSH 和离线脚本体验工具执行
web3d-agent run "检查项目结构和前后端隐患" -C E:\github\your-web3d-project --demo --json
```

`check` 可以直接运行。报告包括实际读取的源码数量、跳过原因、采样上限、仓库地图摘要，以及带有 `code`、`file`、`line`、`evidence` 的检查建议（JSON 中的 `repoMap` 字段与 `map --json` 结构一致）。例如 `threejs.cleanup-review` 对每个含动画调用的 Three.js 文件核查显式清理线索，`python.async-blocking-review` 提示同一文件内的异步定义与阻塞调用。

`map` 与只读工具 `repo_map` 使用同一份有界启发式地图：最多枚举 1500 个文件（深度 5），汇总根目录依赖清单、依赖与脚本、构建配置、入口文件候选、目录与文件类型统计，上限分别为 40 个依赖、20 个目录、12 个入口与 8 类文件类型，最终 JSON 不超过 24,000 字符。超出上限时会裁剪明细并在 `coverage` 与 `truncated` 中标记；它不解析跨文件引用、不运行构建或网络查询，也不替代对具体文件的读取。任务运行时每轮会重新生成摘要并注入系统提示，供模型定位入口与命令。

诊断的 `level` 为 `review`，需要结合资源所有权、框架生命周期和实际调用路径判断。`limits` 与 `coverage` 说明扫描范围，`truncated` 标记被省略的明细。`doctor --json` 返回 DSH 版本、Node 版本、模型地址、密钥是否已设置和规则来源。

`pr` 默认基线优先取 `origin` 默认分支，其次检查 `main`、`master`，都没有时需要用 `--base` 指定；模型也可通过只读工具 `git_pr` 调用同一逻辑。描述仅统计 `base...HEAD` 已提交内容，单提交以提交说明作标题，多提交以分支名作标题建议；提交超过 30 条或文件超过 40 个会截断并给出提示。测试说明固定提示需人工补充实际执行的检查，不会虚构测试结果。

`review` 与只读工具 `git_review` 使用同一基线规则，按文件扫描 `--unified=0` 的新增行，最多读取 25 个文本文件的 diff、每个文件最多扫描 400 条新增行，超过上限或二进制文件只按路径与行数分级并在报告中标注未扫描。规则覆盖凭据文件、迁移与 SQL、构建/部署脚本、锁文件、大改动/大删除、硬编码凭据、动态代码执行、HTML 注入点、`shell: true`、疑似 SQL 拼接、测试跳过标记、`debugger` 与 TODO/FIXME；发现按高/中/低排序，单文件与单规则展示数量有上限并给出省略计数。报告不会执行测试或虚构通过结果，仅作人工评审线索。

`--mode plan` 完成只读规划后，CLI 与 Agent 服务会把规划回复按本地规则抽取为结构化计划文档（目标、步骤、涉及文件、验证、风险），不调用模型二次扩写；缺少对应小节时回退到编号列表或原文，涉及文件字段只保留工作区内的常规路径。计划保存在目标项目 `.web3d-agent/plans/<UUID>.json`，模型工具不能直接读取计划目录。状态流转为 `pending` → `approved` 或 `rejected`，仅 `approved` 计划可以 `execute`；执行会在计划原会话中继续对话并仍遵守当前模式与审批，不能通过 `plan execute --mode plan` 绕过。执行完成标记为 `executed`，失败或未完成则保留 `approved` 以便重试。`--json` 输出 `plan_created` 与 `plan_updated` 事件；`plan list/show/approve/reject/execute` 均支持 `--json`，`--resume` 不能覆盖计划绑定的会话。

依赖通过 `overrides.zod = "4.6.7"` 覆盖 DSH 预览包固定的旧版本。`package-lock.json` 锁定开发环境，构建时使用 esbuild 将 DSH 与修复后的 Zod 编入 CLI 入口。发布后的命令通过 Node.js 执行，构建验证包含独立目录运行。

## 任务示例

```powershell
# 先只读分析场景与后端架构
web3d-agent run "梳理场景对象和 Python API 的数据流，列出改进计划" --mode plan

# 允许文件修改；每条命令仍单独询问
web3d-agent run "修复 Three.js resize 和资源销毁逻辑，补充相关测试" --mode auto-edit

# 明确允许本次运行中的命令，适合已信任项目的自动验证
web3d-agent run "为模型列表 API 补充输入验证，运行已有测试" --mode auto-edit --allow-run

# 让模型维护前后端契约
web3d-agent run "检查场景模型字段与 Python 响应模型是否一致，修复类型和空值处理"

# 自动化集成，每行一个 JSON 事件，无法询问时拒绝未授权动作
web3d-agent run "检查当前项目" --mode plan --json

# 接口不支持 SSE 时
web3d-agent run "解释场景初始化流程" --no-stream
```

`run_command` 使用独立的 `command` 与 `args` 数组，不自动解释管道、重定向或 shell 字符串。Windows 下拒绝隐式执行 `.cmd/.bat` 和 npm 包装命令：可以明确调用 `powershell.exe`，或用 `node` 运行包管理器的实际 JS 入口。显式 shell 命令同样需要命令授权。

`git_status` 与 `git_diff` 为只读工具，分别返回可解析的分支/上游/改动列表和关闭颜色、外部 diff 与 textconv 的统一 diff 文本；`git_commit` 与 `git_branch` 属于命令类工具，需要命令授权，分别支持提交指定路径或全部改动、创建/切换/安全删除分支。四个工具都复用工作区路径边界（拒绝越界、`.git` 与凭据文件）、超时和 24,000 字符输出上限；桌面服务与 Java 网关白名单同步放行，并对 `files` 路径做受保护目录检查。

## 项目规则

`web3d-agent init` 或聊天内 `/init` 创建以下文件，**保留已有内容**。`AGENTS.md` 会根据根目录的 `package.json`、Python 依赖清单、Go/Java/Rust 清单等自动填充技术栈、常用脚本与环境提示，作为初稿供人工继续修改：

```text
your-project/
├── web3d-agent.json
├── AGENTS.md                       # 初始化生成的技术栈与命令初稿，可修改
└── .web3d-agent/
    ├── rules/
    │   ├── project.md              # 初始化创建的补充规则
    │   └── api-contract.md         # 可以自行增加
    └── sessions/                   # 本地历史，建议加入 .gitignore
```

内置规则与项目补充规则一起提供给模型。项目规则用于表达开发约束，不能撤销运行时的路径、审批和只读模式限制。规则在进程启动时加载；会话内 `/init` 会立即重新加载，其他外部修改后重新启动 CLI。

可以把实际项目约定写进 `project.md`：

```markdown
# 项目规则

- 前端沿用现有 Vue 3 与 Three.js，后端沿用 FastAPI，不迁移框架。
- 世界坐标使用米，Y 轴朝上；场景元数据存储在既有数据库。
- 贴图和 GLB 统一经过现有资源服务加载，不硬编码本机路径。
- 前端和后端分别使用现有 API 类型与 Pydantic 模型，字段调整要同步。
- 场景卸载必须清理事件和非共享 GPU 资源。
- Python 路由声明旁添加中文用途说明，异步请求中不直接使用阻塞客户端。
- 验证使用项目已有的构建与测试脚本；未执行 WebGL 验证时明确说明。
```

规则是模型的开发指引；路径检查、审批和文件状态检查由代码强制执行。`check_project` 只对有限文件给出线索，例如“同一 Python 文件中出现 async 与同步请求”。它不运行类型检查、不能证明存在漏洞或内存泄漏，也不能代替浏览器与 GPU 验证。

## 配置

`web3d-agent.json` 的完整格式：

```json
{
  "baseUrl": "https://your-provider.example/v1",
  "model": "your-tool-calling-model",
  "apiKeyEnv": "WEB3D_API_KEY",
  "maxSteps": 20,
  "contextChars": 100000,
  "maxOutputTokens": 4096,
  "requestTimeoutMs": 120000,
  "stream": true
}
```

优先级为 **命令行 > `WEB3D_MODEL` / `WEB3D_BASE_URL` > 项目配置 > 用户默认设置 > 内置默认值**。密钥优先读取 `apiKeyEnv` 指定变量和 `OPENAI_API_KEY`，随后读取当前 API 地址绑定的保存凭据。`doctor --json` 会显示模型与接口配置的来源。

新初始化的 `web3d-agent.json` 内容为 `{}`，需要项目专用设置时再添加字段。旧版初始化生成的完整默认模板会继承用户设置，并保留用户改过的项目参数。自动化环境可以通过 `WEB3D_CONFIG_DIR` 指定独立的用户配置目录。

`contextChars` 是当前请求的字符预算，不是精确 token 数。超过预算时只移出较早的完整用户轮次，保留本地原始历史；被移出的轮次会按用户目标、工具操作与助手结论抽取为本地增量摘要，并随会话保存摘要锚点，后续请求只对新增被移出前缀追加，提示中会注明摘要内容并提醒需要旧细节时重新读取文件。摘要由本地规则抽取，不调用模型扩写，也不替代原始会话记录。当前单个任务超过预算时会停止，避免破坏工具调用配对。可缩小任务、开始新会话或调整预算。

规则读取限制为单文件 16 KiB、项目规则总计 64 KiB、最多 32 个项目文件。文件工具处理 UTF-8 文本，单文件最多 1 MiB，单次输出最多约 24,000 字符；目录和搜索也有范围上限。

大文件可以根据 `read_file` 返回的 `nextOffset` 继续分页。`partial` 表示当前返回值不是全文件，`fullyRead` 表示当前进程已累计观察到同一版本的全部行；只有 `fullyRead` 才允许覆盖。文件变化会清空分页证据。单行内容若无法放入输出预算会明确报错，不能通过截断读取取得覆盖权限；大量分页仍受当前任务的上下文预算限制。

## 模式与执行边界

| 模式 | 读取和检查 | 文件修改 | 执行命令 |
| --- | --- | --- | --- |
| `ask`（默认） | 直接执行 | 每次询问 | 每次询问 |
| `auto-edit` | 直接执行 | 自动批准 | 每次询问 |
| `plan` | 直接执行 | 拒绝 | 拒绝 |

`--allow-run` 允许当前进程中的命令调用，仍不能覆盖 `plan`。非交互环境和 `--json` 模式不会阻塞等待输入，未授权动作作为工具错误返回模型。

文件工具限制在目标工作区内，拒绝越界和指向工作区外的链接，过滤 `.git`、会话目录和常见凭据文件；允许 `.env.example` 等示例文件。固定跳过依赖、构建目录，不完整解析项目 `.gitignore`。

**外部命令不是操作系统沙箱**：批准后的程序拥有当前用户的文件和网络权限。文件工具的路径过滤不能限制该程序。工具也不提供跨进程文件锁；其他程序同时改动文件时仍需检查最终差异。

会话可能包含项目代码、用户输入和命令输出，应按项目敏感资料处理。建议在目标项目的 `.gitignore` 中加入 `.web3d-agent/sessions/`。CLI 不会自动修改目标项目的 Git 配置。

## 会话命令

```text
/help                       查看会话命令
/model                      从当前接口选择模型
/model <模型ID>             切换并保存默认模型
/setup                      配置 API 地址和密钥
/rules                      查看已加载规则来源
/init                       生成或补全项目配置、AGENTS.md 与规则并重新加载
/status                     查看模型、模式和会话 ID
/sessions                   列出本工作区会话
/resume <ID|latest>          恢复会话
/new                        开始新会话
/clear                      清空当前会话上下文，保留会话 ID
/copy                       复制最近一条助手回复到系统剪贴板
/mode <ask|auto-edit|plan>   切换模式
/exit                       退出
```

也可以用 `web3d-agent chat --resume latest` 或 `web3d-agent run "继续任务" --resume <ID>`。恢复后文件读取缓存不会沿用，覆盖前需要重新读取。Ctrl+C 取消当前任务；已经完成的文件修改保留，不自动回滚。

退出码：`0` 表示循环正常结束，`1` 表示配置或运行错误，`2` 表示达到轮次上限，`130` 表示取消。正常结束只代表执行循环结束，是否通过测试应以实际工具输出为准。

## 环境准备

| 子项目 | 运行时 | 说明 |
| --- | --- | --- |
| CLI / Agent 服务 | Node.js 22+ | CLI 本身不依赖 Python |
| 桌面 / 移动工作台 | Node.js 22+ + Rust（Tauri 2） | Vite 渲染层 + Tauri 2 外壳，Android/iOS 需系统 WebView 与对应构建工具 |
| Spring Boot 网关 | JDK 17 + Maven 3.9+ | 可选，仅网关模式需要 |
| PostgreSQL / Redis | Docker Compose | 可选，仅网关模式需要 |

在仓库根目录安装根依赖和桌面端依赖：

```powershell
cd E:\github\web3d-agent-cli
npm ci
npm ci --prefix desktop
```

根 `package.json` 提供的脚本：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 用 tsx 直接运行 CLI 源码 |
| `npm run build` | `tsc` 编译 CLI 与 agent-service，再由 esbuild 打包自包含 CLI |
| `npm start` | 运行构建产物 `dist/cli/src/cli.js` |
| `npm run typecheck` / `npm test` | 类型检查 / 构建后运行测试 |
| `npm run dev:service` | 用 tsx 启动 Agent 服务（`127.0.0.1:8787`） |
| `npm run start:service` | 运行 `dist/agent-service/src/index.js` |
| `npm run dev:desktop` | 启动桌面端 Vite 开发服务器（`127.0.0.1:5173`） |
| `npm run build:desktop` | 类型检查并构建桌面端渲染层到 `desktop/dist` |
| `npm --prefix desktop run tauri:dev` / `tauri:build` | 开发 / 打包 Tauri 2 桌面应用 |
| `npm --prefix desktop run android:dev` / `android:build` | 开发 / 打包 Android 移动应用 |
| `npm --prefix desktop run ios:dev` / `ios:build` | 开发 / 打包 iOS 移动应用 |

`npm run typecheck` 覆盖 `cli/src`、`cli/tests` 和 `agent-service/src`；桌面端使用自己的 `desktop/tsconfig.json`，在 `build:desktop` 中执行类型检查。

## 各子项目启动与打包

### 1. CLI 终端智能体

```powershell
# 开发运行
npm run dev -- --help
npm run dev -- chat -C E:\github\your-web3d-project

# 构建与运行
npm run build          # 产出 dist/cli/src/cli.js（DSH 与 Zod 已内嵌的单文件）
npm start              # 等价于 node dist/cli/src/cli.js
```

打包发布：

```powershell
npm pack --dry-run     # 预览发布文件清单
npm pack               # 生成 web3d-agent-cli-0.1.0.tgz
npm install -g .\web3d-agent-cli-0.1.0.tgz   # 本机安装验证
web3d-agent --help
```

`prepack` 会自动执行 `npm run build`；`package.json` 的 `files` 只包含 `dist/cli/src`、`docs`、README、许可与第三方声明。发布到 npm 后即为 `npm install -g web3d-agent-cli` / `npx web3d-agent-cli`。

### 2. Agent 服务（Node HTTP/SSE）

Agent 服务复用 `cli/src` 的 `runAgent`、会话、工具与规则，为桌面端和网关提供 REST + SSE。默认只监听本机回环地址 `127.0.0.1:8787`。

```powershell
# 开发
npm run dev:service

# 构建与运行
npm run build           # tsc 输出 dist/agent-service
npm run start:service
```

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `WEB3D_AGENT_SERVICE_PORT` | `8787` | 监听端口 |
| `WEB3D_AGENT_SERVICE_DATA` | `~/.web3d-agent-desktop/state.json` | 项目、会话、任务、审批状态落盘位置 |
| `WEB3D_AGENT_SERVICE_CORS_ORIGIN` | `*` | 允许的前端来源 |
| `WEB3D_APPROVAL_TIMEOUT_MS` | `600000` | 审批等待上限，超时自动拒绝 |

服务同时提供计划接口：`GET /api/projects/:id/plans` 列出项目计划，`POST /api/projects/:id/plans/:planId/approve|reject|execute` 分别批准、拒绝与在原会话发起执行（执行请求默认 `ask` 模式，可传 `mode: "auto-edit"` 与 `demo`）；未批准计划执行返回 409。任务 SSE 事件包含 `plan_created` 与 `plan_updated`。

真实任务需要模型配置：先在 CLI 执行 `web3d-agent setup` 或会话内 `/setup`，或在目标项目写入 `web3d-agent.json`。桌面端勾选“离线演示”可在没有模型接口的情况下验证工具调用与审批链路。

### 3. 桌面 / 移动工作台（Tauri 2 + React + Vite）

桌面端需要 **Rust 工具链**（`rustup` + Tauri 2 依赖）以及 Windows 上的 MSVC Build Tools。移动端还需要 Android SDK/NDK + JDK（Android）或 Xcode（iOS，仅 macOS）。

按依赖顺序启动 Agent 服务与 Tauri 开发窗口：

```powershell
# 终端 1：Agent 服务
npm run dev:service

# 终端 2：Tauri 桌面开发窗口（自动启动 Vite 开发服务器）
npm --prefix desktop run tauri:dev
```

打包桌面应用：

```powershell
npm --prefix desktop run tauri:build   # 产出安装包到 desktop/src-tauri/target/release/bundle
```

移动端：

```powershell
# Android：初始化平台工程后开发/打包（需 Android SDK、NDK、JDK）
npm --prefix desktop run android:init
npm --prefix desktop run android:dev
npm --prefix desktop run android:build

# iOS：需 macOS + Xcode
npm --prefix desktop run ios:init
npm --prefix desktop run ios:dev
```

Tauri 2 壳通过 `desktop/src-tauri/tauri.conf.json` 配置（`decorations: false` 保持自绘标题栏，`beforeDevCommand` 启动 Vite），移动端通过 `src-tauri/tauri.android.conf.json` 覆盖窗口配置并声明最低 SDK 24。前端平台适配集中在 `desktop/src/platform.ts`：窗口控制与目录选择使用 Tauri 注入的 `window.__TAURI__`，纯浏览器下后退到提示输入路径；目录选择后端命令为 `choose_directory`（`tauri-plugin-dialog`）。移动端默认 API 基址为 `http://10.0.2.2:8787`，可通过 `VITE_API_BASE_URL` 指向局域网内的 Agent 服务；移动端无桌面窗口控制按钮，界面在窄屏下改为纵向滚动布局。

前端构建时可指定连接地址：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `VITE_API_BASE_URL` | 桌面 `http://127.0.0.1:8787` / 移动 `http://10.0.2.2:8787` | Node Agent 服务地址；网关模式下改为 `http://127.0.0.1:8080` |
| `VITE_API_USERNAME` / `VITE_API_PASSWORD` | 空 | 连接 Spring Boot 网关时使用的 Basic 凭据 |

### 4. Spring Boot 网关（可选）

网关提供 JPA 持久化、审批角色与 SSE 代理，Agent 内核仍由 Node 服务执行。需要 JDK 17 和 Maven。

```powershell
# 1. 启动 PostgreSQL 5432 与 Redis 6379
docker compose up -d

# 2. 启动 Agent 服务（保持运行）
npm run dev:service

# 3. 启动网关，默认 http://127.0.0.1:8080
cd spring-boot-agent-gateway
mvn spring-boot:run
```

打包与运行：

```powershell
cd spring-boot-agent-gateway
mvn clean package                       # 产出 target/agent-gateway-0.1.0.jar
java -jar target/agent-gateway-0.1.0.jar
```

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_PORT` | `8080` | 网关端口 |
| `GATEWAY_DB_URL` / `GATEWAY_DB_USER` / `GATEWAY_DB_PASSWORD` | `jdbc:postgresql://localhost:5432/web3d_agent` / `web3d` / `web3d` | 与 docker-compose 一致 |
| `GATEWAY_REDIS_HOST` / `GATEWAY_REDIS_PORT` | `localhost` / `6379` | Redis 地址 |
| `AGENT_SERVICE_URL` | `http://127.0.0.1:8787` | Node Agent 服务地址 |
| `GATEWAY_USER` / `GATEWAY_PASSWORD` | `admin` / `change-me` | 普通登录用户 |
| `GATEWAY_APPROVER` / `GATEWAY_APPROVER_PASSWORD` | `approver` / `change-me` | 审批用户（`APPROVER` 角色） |

连接网关的桌面端配置：

```powershell
$env:VITE_API_BASE_URL = "http://127.0.0.1:8080"
$env:VITE_API_USERNAME = "admin"
$env:VITE_API_PASSWORD = "change-me"
npm run build:desktop
```

默认口令仅用于本地开发，部署前必须修改。阶段 1 中审批的权威状态仍在 Node 服务，网关只在拉取审批列表时写入 PostgreSQL 镜像并转发决策。网关骨架尚未在本仓库环境编译验证，需在具备 JDK/Maven 的环境执行 `mvn test` 确认。

### 启动组合参考

| 目标 | 需要启动的进程 |
| --- | --- |
| 只用终端 | CLI |
| 桌面 + Node 服务 | Agent 服务 + Vite（+ Tauri 2） |
| 桌面 + 网关 | Docker（PostgreSQL/Redis）+ Agent 服务 + 网关 + Vite/Tauri 2 |

## 测试与验证

`npm test` 覆盖真实 DSH 运行时中的工具调用配对、审批、取消、上下文边界，以及 SSE 工具参数分片、思考内容回传、接口截断、路径边界、文件过期、规则加载、会话恢复与 CLI 贯通。API 测试使用本机 HTTP 假服务。Windows 中创建文件符号链接需要权限，相应测试无法创建时明确跳过。目录 junction 边界另有测试。

模型配置还验证了首次向导、模型切换、隐藏输入与取消后的恢复。Windows DPAPI 已在本机使用假密钥实际读写。macOS 钥匙串和 Linux Secret Service 的命令协议使用模拟执行器验证，对应系统实测待补充。

本次挂载的 DSH 服务负责 Agent 循环、LLM、会话、投影、系统提示词和工具。终端可以通过批准后的命令运行目标项目自己的构建与测试。浏览器、WebGL 画面等验证以实际工具执行结果为准。

CLI 源码位于 `cli/src/`，测试位于 `cli/tests/`，构建脚本位于 `cli/scripts/`；Agent 服务位于 `agent-service/src/`；桌面工作台位于 `desktop/`；网关位于 `spring-boot-agent-gateway/`。架构说明见 [docs/architecture.md](docs/architecture.md)，桌面工作台与网关的审批链路见 [docs/desktop-extension.md](docs/desktop-extension.md)，产品能力规划与分期见 [docs/product-roadmap.md](docs/product-roadmap.md)。

协议与领域规则参考：[Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[Three.js 资源清理](https://threejs.org/manual/#en/cleanup)、[FastAPI 异步边界](https://fastapi.tiangolo.com/async/)。
