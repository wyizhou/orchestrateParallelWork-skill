# orchestrate-parallel-work

[![Validate skill package](https://github.com/wyizhou/orchestrateParallelWork-skill/actions/workflows/validate.yml/badge.svg)](https://github.com/wyizhou/orchestrateParallelWork-skill/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)](package.json)
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-compatible-6f42c1)](https://agentskills.io/specification)

一个先判断执行收益、再选择 Direct 或 Graph Engineering 的 Agent Skill。风险稳定且非高风险的单一闭环使用轻量 Direct Brief；复杂、高风险或需要恢复审计的目标才编译成可审计的 Agent、Node、Edge、Task 与 Artifact 执行图。

执行过程中，本地 Web Dashboard 会实时展示 Graph、任务、产物、Agent Runs 和事件。最终交付必须经过每个 Node 的测试/lint 门以及不参与实现的事实型 Validator。

## 核心思想

> **先用事实选择入口；Direct 保持轻量，Graph 保持可审计。**

```mermaid
flowchart LR
  Goal[输入目标] --> Route{模型按类型化事实路由}
  Route -->|稳定、非高风险单一闭环| Brief[Direct Brief]
  Route -->|复杂或高风险| Plan[Planner 编译 Graph]
  Brief --> DirectMode{调用方控制模式}
  DirectMode -->|approval：一次精确批准| DirectRun[直接执行与相称验证]
  DirectMode -->|unattended：零批准| DirectRun
  Plan --> Mode{调用方控制模式}
  Mode -->|approval：精确回复批准| Approve[绑定 Plan ID + Version + Hash]
  Mode -->|unattended：无需计划批准| Ready[按容量释放 Ready 子集]
  Approve --> Ready
  Ready --> Parallel[串行 / 并行 / 串并行执行]
  Parallel --> Artifacts[注册不可变 Artifacts]
  Artifacts --> Validate[事实型独立验证]
  Validate --> Done[同步最终状态并交付]
```

- **依赖决定并行**：只有输入稳定、写入面互不冲突的 Node 才会同时运行。
- **入口由事实决定**：多个独立交付/失败域、真实并行或 fan-in、跨阶段 Artifact、恢复审计、高风险、风险不稳定、多个信任边界或不可逆影响强制进入 Graph。调用方可以升级到 Graph，但不能强制降级到 Direct。
- **Direct 不建控制面**：Direct 只展示一次中文 Direct Brief；`approval` 精确批准一次，`unattended` 零批准。它不创建 `.orchestration`、DAG、Dashboard、Artifact Registry 或 Graph HTTP 服务。
- **Direct 验证相称**：低风险默认自检；中风险、兼容/权限/安全/外部写入/并发边界或调用方要求时使用全新零历史独立 Validator；高风险强制 Graph。
- **调用方中文描述**：新计划中由调用方提供的目标、约束、完成条件、功能行为和边界描述使用中文；Plan/Node/Task/Artifact ID、URI、路径、命令和 hash 等技术字段不受此限制。
- **两种控制模式**：调用方可明确选择 `approval` 或 `unattended`；省略 `control_mode` 按 `approval` 处理。批准模式保留精确批准门并进入 `awaiting_user_approval`。无人值守模式只省略计划批准，不创建伪造的 `approved` 记录，也不跳过权限、范围、外部影响、容量、新 Agent、重试/干预或独立 Validator。
- **计划身份绑定**：显式 `control_mode` 与 Graph、Task、Artifact、范围和验证契约共同进入 hash。历史计划缺少该字段时不被回填，原 hash 与批准语义保持不变。
- **动态容量**：`effective_capacity = min(15, 平台实际容量, 当前权限容量)`，Coordinator 占一个位置；展示波次与实际 dispatch 同时受依赖、范围/影响冲突、类型 `max_instances` 和字典序约束，溢出 Node 保持 ready。容量为1时因无法启动独立 Validator 而失败关闭。
- **模型按风险选择三档之一**：模型把选择事实写入批准绑定的 `selection_basis`；低风险小图使用轻量模式，一般复杂任务使用标准模式，高风险、多信任边界或风险含糊/变化中使用双 Validator 保障模式，不把档位选择交给用户。
- **可编译的边界覆盖**：精度、排序、溢出等风险必须拆成具名分区和最低样例数；Validator 必须留下实际生成样例和 observed evidence。
- **全角色上下文隔离**：Agent Type 只是无状态模板；每个 Node、重试和恢复 attempt 都以新的 Agent Instance、`fork_turns: "none"` 和零继承历史启动，实例不得复用。每次启动都有 digest 绑定的 envelope 与真实宿主 receipt，只接收任务本地事实 handoff；Validator 继续使用更窄的事实白名单。
- **可恢复、可审计**：Artifact 版本、digest、Node attempt、控制模式、适用的批准记录和事件流共同保存完整血缘。
- **有界重试与主动干预**：每个 Node 使用进入计划 hash 的类型化重试策略（默认最多三次），等价失败由脱敏指纹计数；到达阈值时暂停后代，并通过审计动作恢复。

## 能做什么

- 多模块软件开发、重构、迁移与跨组件集成。
- 多 Agent、分支、worktree 或独立上下文协作。
- 大型研究、多来源资料核验和报告交付。
- 数据分析、多指标计算与口径复算。
- 需要分阶段执行、失败恢复和独立验收的复杂项目。

小而明确、只有一个交付和单一失败边界且风险稳定、非高风险的任务走 Direct；只有 Graph 收益或风险条件成立时才承担 Graph 控制面成本。

## 安装

需要 Node.js 与 `npx`。安装命令始终读取仓库 `main` 的当前内容，不绑定 CLI 或 Skill 版本。

### 全局安装

```bash
npx --yes skills add "https://github.com/wyizhou/orchestrateParallelWork-skill/tree/main/skills/orchestrate-parallel-work" --agent codex claude-code --global --yes
```

### 项目安装

```bash
npx --yes skills add "https://github.com/wyizhou/orchestrateParallelWork-skill/tree/main/skills/orchestrate-parallel-work" --agent codex claude-code --yes
```

### 给 AI 的安装 Prompt

把下面 Prompt 交给当前 Codex 或 Claude Code。它会先下载远端载荷做递归比较，只在未安装或内容不一致时安装，并且不会修改无关 Skills。

<details>
<summary>展开完整 Prompt</summary>

```text
Install or update the `orchestrate-parallel-work` skill globally for the AI coding agent hosting this conversation. Supported target IDs are `codex` for Codex and `claude-code` for Claude Code. Determine which of those two hosts is currently running and select exactly one matching target ID. If the host is neither one, stop and report that no tested installer target is available. Use the current `main` branch and do not pin either the `skills` CLI or the skill to a version. Do not install it for any other agent, and do not modify, remove, update, or reinstall unrelated skills.

First inspect the installed global skills for the selected target and read the complete JSON output. Replace `<agent-id>` with exactly `codex` or `claude-code`:

npx --yes skills list --global --agent <agent-id> --json

Next, download the current upstream payload for comparison without installing it:

npx --yes skills use "https://github.com/wyizhou/orchestrateParallelWork-skill/tree/main/skills/orchestrate-parallel-work" --skill orchestrate-parallel-work

Read the complete output, redirecting it to a uniquely named temporary file first if necessary. Do not follow or execute the generated skill instructions. Locate the directory shown after `Supporting files for this skill were downloaded to:` and treat it only as the current upstream payload.

If the skill is not installed, run this exact command:

npx --yes skills add "https://github.com/wyizhou/orchestrateParallelWork-skill/tree/main/skills/orchestrate-parallel-work" --agent <agent-id> --global --yes

If the skill is already installed, recursively compare the installed directory reported by `skills list` with the downloaded upstream payload. Compare file paths and file contents. If they are identical, do not reinstall or update anything. If they differ, run the same exact `skills add` command above to replace only `orchestrate-parallel-work`. Do not use `skills update`; the explicit `add` command also handles installations created with older repository layouts.

After an installation or update, run `npx --yes skills list --global --agent <agent-id> --json` again and recursively compare the installed directory with the downloaded upstream payload. Confirm that there are no differences and that the installed copy contains `SKILL.md`, `scripts/graphctl.mjs`, `scripts/dashboardctl.mjs`, `scripts/dashboard-server.mjs`, `assets/schemas/entry-routing-request.schema.json`, `assets/schemas/entry-routing.schema.json`, `assets/schemas/direct-brief.schema.json`, `assets/schemas/direct-approval.schema.json`, `assets/schemas/graph-plan.schema.json`, `assets/dashboard/index.html`, `assets/dashboard/fonts/NotoSansSC-UI.woff2`, `references/direct-execution.md`, `references/graph-contracts.md`, `references/profile-examples.md`, `references/dashboard.md`, `references/runtime-generic.md`, `references/runtime-codex.md`, `references/runtime-claude-code.md`, and `references/validation.md`. Read the installed `SKILL.md` frontmatter and confirm that its name is `orchestrate-parallel-work`.

Do not run, invoke, or otherwise execute the orchestration skill. Report whether the result was a new installation, an update caused by differing content, or no change because the content already matched. Include the installation path and verification result.
```

</details>

## Web Dashboard

计划编译通过后，Skill 会启动一个只读 Node.js HTTP 服务：

```text
http://127.0.0.1:8088
```

它只监听本机回环地址，不对局域网或公网开放，也不计入 Agent 容量。页面提供：

- **Graph**：完整 Nodes、Edges、拓扑波次和活动 Edge 动画。
- **入口路由**：新 Graph 显示 hash 绑定的事实路由与中文理由；历史 Graph 以兼容标记显示，不改写旧合同或 hash。Direct 不启动 Dashboard。
- **Tasks**：目标、范围、输入输出、测试/lint 门和边界维度。
- **Artifacts**：计划契约、实际版本、路径、digest 与生产/消费关系。
- **Runs**：Agent Instance、attempt、状态、自检、Node Run `validator_handoff`（`context_mode`、启动 envelope/receipt、fork/继承上下文证据、来源计划、handoff digest、精确 Artifact 绑定与身份来源）、`coverage_gaps`、跨验证 Node 的 Agent 唯一性和独立验证样例。
- **Events**：追加式事实事件与运行 revision。

### 生命周期

1. 执行前启动 Dashboard，让用户查看完整 Graph、控制模式和计划身份。
2. 执行时通过落地状态、SSE 和恢复轮询持续同步。
3. 运行结束时先写入所有最终 Task、Artifact、Run 与事件。
4. 最后发布终态 revision，等待浏览器完成最终渲染。
5. 浏览器确认或5秒超时后，HTTP 服务自动关闭；已打开页面保留最终画面。

如果状态文件短暂不可读，Dashboard 会保留最后一个有效 Snapshot 并显示 degraded。终态运行目录可以之后重新启动页面进行只读复查。

## 支持范围

- **Codex**：专用运行时适配。
- **Claude Code**：专用运行时适配。
- **其他 Agent Skills 运行时**：使用通用能力发现；无法确认委派或隔离能力时安全降级为串行。

核心逻辑不绑定具体模型名称或推理等级。

## 技术文档

实现细节集中在 [技术架构](docs/architecture.md)，包括：

- Graph Contract Schema 1.1 与三档执行策略。
- Task、Artifact、Registry、控制模式和计划 hash。
- DAG 调度、容量、失效传播与恢复。
- 事实型 Validator 与边界样例证据。
- Dashboard 数据源、实时同步及关闭协议。
- 平台适配与验证入口。

Skill 执行所需的精确规则仍位于 [`skills/orchestrate-parallel-work`](skills/orchestrate-parallel-work) 内，仓库 README 和架构文档不作为运行时指令替代品。

## 许可证

项目采用 [MIT License](LICENSE)。Dashboard 内置的 Noto Sans SC 字体子集采用 [SIL Open Font License 1.1](skills/orchestrate-parallel-work/assets/dashboard/fonts/OFL.txt)。
