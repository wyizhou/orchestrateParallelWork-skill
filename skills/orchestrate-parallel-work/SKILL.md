---
name: orchestrate-parallel-work
description: 先以类型化事实选择 Direct 或 Graph；低收益单一闭环用一次 Direct Brief 执行，复杂或高风险目标编译为可审批、可追踪的 DAG，并通过相称的事实验证交付。Use when an AI agent runtime must choose between direct execution and multi-part Graph work, especially for dependency graphs, delegated roles, staged artifacts, approval gates, recovery audit, isolated workstreams, or cross-unit validation.
---

# Orchestrate Parallel Work

先用类型化事实决定入口。风险稳定且非高风险的单一闭环任务直接执行；具有独立交付/失败单元、真实并行、跨阶段 Artifact、恢复审计或高风险边界的任务进入经契约编译的有向无环图。两条路径都遵守调用方选择的 `approval` 或 `unattended` 控制模式和相称验证。

## Guardrails

1. 不因拆分扩大用户授权、目标范围、写入面或外部影响。
2. `approval` 模式展示适用的 Graph Plan 或 Direct Brief 后必须停止；没有用户对对应 ID、版本和 hash 的明确批准，不启动执行者或 Validator。只有调用方明确选择并由该合同 hash 绑定 `unattended` 时才省略这道批准门。
3. 不让两个活动 Node 写同一资源；无法隔离时增加依赖并串行。
4. 每个 Node 恰好绑定一个可独立交付、重试和验证的 Task Contract。
5. 每个 Node 交付前必须通过预先声明的测试与 lint 门，或用户随计划批准的等价检查。
6. 不以自检或 Agent 完成声明替代独立验证和整体通过。

## 1. Route the entry

在创建任何 `.orchestration` 文件或启动 Dashboard 前，完整读取 [Direct 与 Graph 入口路由](references/direct-execution.md)，把请求事实写成 `entry-routing-request.schema.json` 所定义的结构，并用 `graphctl.mjs route-entry` 复核符合 `entry-routing.schema.json` 的确定性结果。路由必须由模型依据事实决定，`selected_by` 固定为 `model`；调用方只能用 `caller_requested_route: "graph"` 升级，协议没有强制 `direct` 的值。

- 只有单一交付单元、单一失败/重试边界、无真实并行或 fan-in、无跨阶段 Artifact、无需恢复/长期审计、风险稳定且非高风险、不超过一个信任边界且无不可逆影响时，才允许 `direct`。
- 多个独立交付或失败域、真实并行/fan-in、跨阶段 Artifact、恢复/长期审计、高风险、风险含糊/变化中、多个信任边界、不可逆影响或调用方升级，任一条件都强制 `graph`。
- Direct 的低风险任务默认自检；中风险、公共接口兼容、权限/安全敏感、外部写入、并发/幂等或调用方要求独立验证时，启动一个全新零历史、只读且未参与实现的 Validator。高风险不留在 Direct，必须进入 Graph。

Direct 必须先生成并展示一个 hash 绑定的 `direct-brief.schema.json`，其中目标、路由理由、风险说明、检查说明和 Validator 依据使用中文，命令、路径、URI、hash 和协议标识符仍豁免。`approval` 只接受一次精确 `批准`；路由判断与正常 Validator 不产生第二次批准。`unattended` 展示路由结论后执行且不生成批准记录。材料变化生成新的 Direct Brief version/hash，并按控制模式重新确认。

Direct 路径不得创建 `.orchestration`、DAG、Dashboard 或 Artifact Registry，也不得启动 Graph HTTP 服务；任务自身明确要求的 HTTP 服务不受此限制。完成任务本身及声明检查后直接交付。只有路由结果为 `graph` 时才继续以下章节；新 Graph 把完整 `entry_routing` 证据写入 `graph-plan.json` 并绑定 hash，历史计划缺少该字段时保持原文件和 hash。

## 2. Confirm the operating mode

- 调用方提供的目标、输入、约束、完成条件、功能行为和边界等自然语言描述必须使用中文。Plan/Node/Edge/Task/Artifact ID、Schema 枚举、URI、路径、命令、hash 和其他协议或可执行技术文本明确豁免；不要把自然语言句子伪装为技术标识符。
- 调用方可明确选择 `control_mode: "approval"` 或 `control_mode: "unattended"`。省略、含糊或无法解析的模式按 `approval` 处理；大小写和前后空白变体不是有效的显式选择。新计划把显式模式写入 `graph-plan.json` 并绑定到 canonical hash；历史计划缺少该字段时保持原始文件和 hash，不回填默认值。
- 用户只要求分析或计划时，生成并展示计划，不执行计划。
- 用户要求实现或完成且模式为 `approval` 时，仍先生成计划并进入批准门；初始执行请求不等于批准尚未生成的计划。明确 `unattended` 时，完整计划编译、展示和 Dashboard 复核后可直接进入调度。
- 用户要求继续已批准的运行时，读取实际控制面和批准记录，只继续匹配的未完成版本。
- 小而明确且符合 Direct 全部条件的请求使用上一节的 Direct Brief 协议直接完成，不进入 Graph 控制面。

`approval` 模式批准前只允许在隔离的 `.orchestration/runs/<run-id>/` 中创建控制面文件并启动只读 localhost Dashboard。不要修改目标实现、创建执行 worktree、启动 Worker/Validator，或产生业务外部影响。`unattended` 不扩大用户原始授权，也不代表权限、范围或外部影响获准。

## 3. Compile the graph plan

在编排前读取 [Graph、Task、Artifact 与运行状态契约](references/graph-contracts.md)、[任务交付门与事实型独立验证](references/validation.md)，以及适用的运行时适配。选择执行档位或首次编译因档位、证据、边界字段失败时，读取 [三档执行与契约片段](references/profile-examples.md)；只借用字段结构，不照搬任务拆解或具体分区。

由顶层 Planner/Coordinator：

1. 冻结目标、非目标、权威输入、约束、权限、写入范围、整体验收和终端产物。
2. 由模型根据事实选择并写入恰好一种 `execution_profile`，不询问或让用户挑选档位；在 `selection_basis` 中记录 `selected_by: "model"`、任务规模、非验证 Node 数、信任边界数、风险是否稳定、真实 fan-in 和独立集成失效域。低风险小工作使用 `lightweight`；一般多单元工作使用 `standard`；高风险、多个信任边界或风险含糊/变化中的工作必须使用 `assurance`。轻量模式使用单一 Validator、无专用 Integration Node，并让每个 Node 的测试和 lint 共用一个证据 Artifact；标准模式只为真实 fan-in 或独立集成失效域增加 Integration；保障模式至少使用分别聚焦 `conformance` 与 `boundary` 的两个 Validator。三种档位都必须保留至少一个全新、独立、只读、事实型 Validator。
3. 规划可复用的 Agent Type；必须包含只读、不可修复产物的 Validator 类型。Agent Type 只是无状态的能力、工具、权限和默认范围模板，不是 Agent 身份，不保存或传递会话历史、Node 状态或其他可变运行状态。
4. 建立 DAG。Node 是最小可交付单元；Edge 绑定来源输出端口和目标输入端口，数据身份使用 Artifact Contract 而不是文件名。
5. 为每个 Node 生成一个 Task Contract，并声明输入、输出、功能点、模块、边界维度、测试、lint、验收和失败策略。一个 Node 应只有一个独立重试/失效理由；紧密共享同一不变量的解析、规范化与聚合可以保留为共同基础，能独立交付的接口或写入面必须拆开。逐个功能点扫描数据类型、运算、状态、接口和资源边界，为每个实质风险类别建立 `boundary_dimensions`；聚合有限数值必须单独检查累加溢出/非有限结果，时间戳必须分别考虑日历合法性、受支持精度、相邻值、offset、顺序和 tie。每个维度声明事实型分区、最少样例数和取样策略；精度或排序维度必须使用相邻值或穷举已声明分区。
6. 建立 Artifact Catalog；包含业务产物以及每个 Node 的测试和 lint 证据产物。轻量模式把同一 Node 的两道门合并到一个证据 Artifact；其他模式分开记录。没有实际 fan-in、跨模块集成或独立失效理由时不要创建 Integration Node。
7. 在为 Coordinator 保留一个容量位后，按依赖、写入/外部影响冲突、Agent Type `max_instances` 和 Node ID 字典序计算容量感知的串行、并行或串并行波次。展示波次必须与可实际启动的波次一致。
8. 从本 Skill 目录解析脚本路径，使用 `node <skill-dir>/scripts/graphctl.mjs validate <plan-directory>` 编译并验证完整契约目录。Schema、references 和 `graphctl` 输出是规划接口；除非工具自身失败，不要读取 `graph-core.mjs` 或 Dashboard 实现来推断合同。不要执行未通过编译的 Graph。

V1 只允许 DAG。显式声明的 `retry_policy` 进入计划 hash；历史计划省略该字段时保持原合同 hash，运行时仍规范化为 `max_attempts: 3`、`consecutive_equivalent_failure_limit: 2`并强制执行。用新 attempt 表示重试，用新计划版本表示结构、范围或契约变化；不要用任意循环隐藏终止条件。

## 4. Materialize and show the control plane

在运行目录落地 Graph、Agent Type、Task 和 Artifact 契约，用 `graphctl.mjs summary <plan-directory> --json`复核派生统计，并按 [localhost Dashboard](references/dashboard.md) 使用 `<skill-dir>/scripts/dashboardctl.mjs start` 启动可跨 Agent 回合存活的只读页面，再以 `dashboardctl.mjs status` 验证健康和计划身份。Dashboard 默认绑定 `127.0.0.1:8088`；它不是 Agent，不占用 Agent 容量。不要直接以前台 `dashboard-server.mjs` 作为普通编排启动方式，也不要在未复核状态时声称页面仍在线。

向用户同时交付聊天摘要和 Dashboard 地址。摘要必须包含：

```text
Plan ID / Version / Hash:
Agent 角色类型数 / 预计峰值 Agents:
编排档位 / 风险等级 / 集成与证据策略:
Node 数 / Edge 数:
Task 数:
计划 Artifact 数（交付 / 证据） / 已生成 Artifact 数（执行前必须为 0）:
有效容量与预计峰值:
执行形态与拓扑波次:
测试、lint 等价检查或其他批准例外:
写入范围与外部影响:
Dashboard URL:
```

Graph 视图必须显示每个 Node 和 Edge；Edge 标出传递的 Artifact，并显示控制模式。`approval` 把计划状态设为 `awaiting_user_approval`，停止并请求批准这个确定版本；`unattended` 记录“无需计划批准”而不是制造 `approved` 批准记录，并继续进入容量与安全检查。

## 5. Enforce control mode, approval and capacity

`approval` 只接受与当前 `plan_id`、`plan_version` 和规范化内容 `plan_hash` 完全匹配的明确批准。完整计划展示后，若且唯若当前只有一个不可变计划处于 `awaiting_user_approval`，用户的精确回复 `批准`（不做 trim、不接受标点、空白、同义词或其他话语）可解析到该计划；Coordinator 随即把解析出的 Plan ID、版本和 canonical hash 原样写入批准记录。没有候选、多个候选、身份/hash 已变、非等待状态、已拒绝/撤销/取代时一律失败关闭。

`unattended` 的授权只来自调用方明确选择且 canonical hash 绑定的 `control_mode`；不要生成或声称存在 `approved` 记录。它只跳过上段的计划批准：宿主权限与沙箱、owned/forbidden scope、用户原始授权、外部影响、有效容量、Agent Type `max_instances`、每个 Node 的全新零历史 Agent、测试/lint 门、有界重试与明确干预、Artifact 血缘以及独立 Validator 全部保持。角色、Node、Edge、Task、Artifact、范围、外部影响、验证例外或并发上限发生材料变化时，两种模式都必须递增版本、重算 hash 并重新展示；无人值守选择不授权新增范围或影响。

运行时容量降低只会缩小波次或转为串行；告知用户但不改变任务契约。每次调度计算：

```text
effective_capacity = min(15, runtime_capacity, permission_capacity)
```

容量包含顶层 Planner/Coordinator、活动 Worker 和 Validator；Dashboard 进程不计入。未知容量不得按15推断：发现实际能力，无法验证时串行协调或报告限制。每次 scheduler tick 先把所有依赖和 Artifact 已满足的 Node 留在 `ready`，再按 Node ID 字典序只释放能装入剩余全局容量、Agent Type `max_instances` 且无范围/影响冲突的子集；溢出 Node 保持 `ready` 等待后续 tick。有效容量为1时没有可供全新独立 Node Agent 使用的槽位；由于每个档位都要求与 Coordinator 不同的 Validator，本版本失败关闭并禁止生成启动 envelope、启动 Agent 或声称 Coordinator-local/委派执行。每次启动前还必须按 Agent Type 统计该类型当前 `active` 的 Agent Instance；达到 `max_instances` 时不得启动或进入 `active`，即使仍有全局容量。

## 6. Execute approved nodes

在每次 scheduler tick 检查当前计划仍由其 hash 绑定的控制模式授权；`approval` 还要复核批准仍有效。只有所有前置 Node 已 `accepted`、必需 Artifact 版本和 digest 已固定、写入面可隔离且有容量时，Node 才从 `blocked` 进入 `ready`。

只由顶层 Coordinator 创建、跟进或终止执行者；执行者和 Validator 不得嵌套委派。每次 Node activation，无论角色是 Worker、研究者、Integration 还是 Validator，都必须启动一个与 Coordinator 及本次运行中所有其他 Node 不同的全新 Agent Instance；同一 Agent Type 可以复用模板，但不同 Node 永不复用 Agent Instance。每次启动都必须显式使用宿主适配器定义的全新零历史模式，并记录 `context_mode: "fresh"` 和 `inherited_turn_count: 0`；不得继承父级或其他 Node 的对话历史。

启动前由 Coordinator 为该 Node 建立 digest 绑定的 launch envelope，调用真实宿主 Agent 工具后记录 host launch receipt，并把两者保存为 Node Run 的启动证据。仓库脚本可以生成、规范化或校验证据，但不能调用、模拟或冒充宿主启动。只向 Agent 传递任务本地的事实 handoff：完整 Task Contract、权威输入、精确绑定的已接受上游 Artifact、允许和禁止范围、测试/lint 门及已批准外部影响；不得依靠隐藏会话历史补足任务。Validator 仍适用第8节更窄的事实白名单。

每次重试（含用户恢复后的 attempt）必须创建新的 Agent Instance、宿主适配器定义的全新零历史上下文和新的启动证据；不允许身份复用。代码工作使用独立分支/worktree；非代码工作隔离文件、章节、查询、证据或外部影响。

要求每个 Node 返回实际产物及原始证据。测试或 lint 未运行、失败或缺少证据时，Node 不得进入 `submitted`、不得注册 accepted Artifact、不得释放下游。只接受计划中已批准的等价检查；执行者不能临时豁免。

状态使用：

```text
blocked → ready → active → submitted → accepted → integrated
```

并使用 `failed`、`stale`、`skipped`、`cancelled` 表示旁路状态。上游 Artifact 版本或 digest 改变时，把所有传递依赖者标记为 `stale`，隔离活动后代并用新 attempt 重验。

失败必须先归类为 `retryable`、`non-retryable` 或 `user-action-required`。运行时用脱敏后的类别、错误代码、步骤和简短原因计算规范 SHA-256 指纹；只有 retryable 且最大 attempt 与连续等价失败阈值均未触达时才自动进入新 attempt。其他情况把 Node 和 Plan 置为 `user_intervention_required`，暂停传递后代，保留所有 Artifact 历史，并输出确定性的简短通知。

用户干预只接受明确的 `continue`、`revise`、`cancel` 或 `corrective-input` 审计记录；含糊输入失败关闭。`continue` 必须记录阻塞条件已变化，只能恢复同一 plan ID/version/hash，随后用全新 Agent 启动新 attempt。范围或合同变化必须 `revise` 并生成新 Plan version；`approval` 重新批准，`unattended` 重新绑定和展示模式但不得借此扩大原授权。Validator 的独立、只读、事实白名单规则保持不变。

## 7. Register artifacts and integrate

Artifact Catalog 是执行前的计划契约；Artifact Registry 只登记实际版本、生产 Node/run/attempt/Agent、相对 URI、文件、digest、状态和验证证据。重试创建新版本，不覆盖已接受历史。

由 Coordinator 作为控制面的单一写入者原子更新 Registry、Node Run Registry、批准记录和事件。执行者只写其隔离交付面。按拓扑顺序集成已接受 Node；每一波后运行相关集成检查。

## 8. Validate facts independently

每个功能点和模块至少映射到一个未参与其实现的 Validator。每次 Validator activation 都遵守第6节的全新 Agent Instance、零继承历史和启动证据规则；此外，其第一轮只接收由控制模式授权的事实合同确定性生成的结构化 handoff manifest：验证与 Node ID、源计划身份、Validator/Coordinator 身份、功能点及预期行为、模块及路径、权威输入引用、精确 Artifact 绑定（contract ID、Artifact ID、版本和 SHA-256 digest）、可复现一致性步骤，以及非空的事实型 `boundary_checks`。每个检查必须引用上游 `task_id:boundary_dimension_id`，覆盖其全部分区和最低样例数；Validator 自行生成具体输入，不接收实现者样例。现有测试通过不能替代独立生成的边界输入。

不要向 Validator 提供实现者或 Coordinator 总结、自评、论证、推荐结论、预期结论、已知结果或缺陷导向、修复叙事，或任何继承的会话内容。Validator 默认只读，只输出 expected/observed、命令或步骤、退出码、状态、证据和覆盖缺口；不得修改产物。

调用真实宿主 Agent 工具前，先生成确定性的启动 envelope；仓库脚本只生成和校验审计面，不伪装成宿主调用。宿主返回后，由 Coordinator 把实际 launch ID、宿主 receipt 引用、Coordinator 身份、零继承上下文观测和 envelope digest 写入 receipt，再把两者纳入 `validator_handoff.launch_context`。随后按确定性序列化规则计算覆盖完整启动证据的 `handoff_digest`，并记录 `context_mode: "fresh"`、源计划 ID/version/hash、每项精确 Artifact 绑定及 Validator/Coordinator Agent 身份；验证 Node 的 `input_artifacts` 必须复制相同绑定。上下文不是全新、启动 receipt 缺失、digest 或绑定不匹配、Agent Instance 曾承担 Coordinator/非验证工作、生产待验证 Artifact 或服务另一验证 Node 时，不得进入 active 或 accepted。Validator 重试也必须使用全新实例，保持事实白名单和只读。宿主适配器必须把零历史要求映射为每次 Validator 启动的明确参数；省略上下文设置、完整历史或任何 bounded history 均不合规。

Validator 必须把每个声明检查的实际 `case_id`、分区、生成输入或 fixture 引用、expected/observed、状态和证据写入 Node Run 的 `validation_observations`，并明确 `coverage_gaps`。缺少分区、样例数不足、存在失败样例或仍有覆盖缺口时，Validator Run 不得接受。

高风险或跨多个信任边界的交付使用两个独立 Validator Node，分别执行合同一致性和边界/属性探测；小型任务可由同一 Validator 执行两部分。Validator 未通过时由 Coordinator 创建修复 attempt，并在修复后进行定向复验。独立性不可用时，必须在计划中作为例外获得批准并在最终交付披露。

## 9. Report and close

保持 Dashboard 与落地的 Graph、Task、Artifact、Registry 和事件同步；每个波次和最终写入前用 `dashboardctl.mjs status` 复核，非终态意外退出时检查日志并恢复。只有终端产物集成且独立验证通过，计划才能标记 `completed`。

结束时先原子写入全部最终 Task、Artifact、Registry、Node Run 和事实事件，再把 `state.json` 作为最后一次写入递增 revision 并设置 `completed`、`failed`、`cancelled` 或其他实际终态。不要在最终 revision 落地前停止 Dashboard。服务检测到终态后会发布最终 Snapshot，等待已连接浏览器完成渲染确认，并在5秒超时兜底后自动关闭；当前页面保留最终画面且停止重连，持久化运行目录可供以后重新启动 Dashboard 检查。Coordinator 不得提前强制终止该进程。

最终报告批准版本、实际波次与峰值、Node 状态、Artifact 版本、测试/lint/集成/独立验证证据、边界检查覆盖与缺口、偏差、未解决风险、最终 Dashboard revision 和经实际健康检查确认的服务状态。不得仅因计划内检查通过就声称“没有未解决风险”。
