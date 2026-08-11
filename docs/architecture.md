# 技术架构

本文面向希望理解、维护或审查 `orchestrate-parallel-work` 的开发者。使用与安装请先阅读项目根目录的 [README](../README.md)。

## 1. 系统边界

项目由五层组成：

1. **入口路由层**：模型把请求归一化为类型化事实，纯函数选择 Direct 或 Graph。
2. **Skill 指令层**：`SKILL.md` 规定 Direct Brief 或 Graph 规划执行规则。
3. **契约与编译层**：JSON Schema 和 `graphctl.mjs` 校验 Direct Brief、Graph、Task、Artifact、控制模式、适用的批准记录及运行状态。
4. **执行控制面**：仅 Graph 路径由 Coordinator 按 DAG 释放 Node，登记不可变 Artifact，并维护状态与事件。
5. **可视化层**：仅 Graph 路径启动只读 localhost Dashboard，从落地控制面生成实时页面。

`graphctl` 不替 Planner 做任务拆解。它提供确定性入口路由、Direct Brief 构造/校验和 Graph 合同校验；所有命令只读，不创建控制面或启动服务。

## 2. 入口路由与 Direct Brief

`entry-routing-request.schema.json` 冻结模型选择所依据的事实，`entry-routing.schema.json` 冻结确定性决定。调用方路由字段只允许 `auto` 或升级用的 `graph`，不存在强制 `direct` 的协议值。多个交付或失败域、真实并行/fan-in、跨阶段 Artifact、恢复/长期审计、高风险、风险含糊或变化中、多个信任边界及不可逆影响都会确定性地产生 Graph 路由。

Direct 只适用于风险稳定、非高风险的单一闭环。`direct-brief.schema.json` 绑定目标、控制模式、完整路由事实、中文理由、风险、检查和 Validator 依据。approval 模式只接受一次精确 `批准`；unattended 不创建批准记录。低风险 Direct 默认自检，中风险或兼容、权限、安全、外部写入、并发/幂等边界触发独立零历史只读 Validator，高风险升级 Graph。Direct 不创建本节下方的任何 Graph 控制面资源。

## 3. 控制面目录

每次运行使用独立目录：

```text
.orchestration/runs/<run-id>/
├── graph-plan.json
├── agent-types.json
├── tasks/<task-id>.json
├── artifacts/catalog.json
├── artifact-payloads/<artifact>.json
├── approval.json
├── artifact-registry.json
├── node-runs.json
├── run.json
├── events.ndjson
├── state.json
├── dashboard-runtime.json
└── dashboard.log
```

计划文件参与 canonical hash；运行状态不参与。`events.ndjson` 是追加式事实流，`state.json` 是最后写入的单调 revision 标记。Dashboard 生命周期文件不改变业务计划身份。

## 4. Graph Contract Schema 1.1

### Graph

Graph 是有向无环图：

- Node 对应一个可独立交付、重试和验收的 Task。
- Data Edge 绑定来源输出端口、目标输入端口和 Artifact Contract。
- Control Edge 只表达顺序依赖。
- fan-out 形成并行，fan-in 形成汇合，多层组合形成串并行。

编译器拒绝循环、悬空引用、端口不匹配、重复生产者、孤立 Node、缺失输入以及无序写入冲突。

新计划显式写入 `control_mode: "approval" | "unattended"`，该字段参与 canonical hash。运行时把缺字段解析为 `approval`，但不会把默认值写回历史合同，因此旧 hash 和旧批准仍保持原语义。调用方自然语言描述字段要求包含中文；协议标识符、URI、路径、命令和 hash 等技术字段明确豁免。

新 Graph 还写入可选的 `entry_routing`，编译器复算路由并要求结果为 `graph`；该证据参与 canonical hash。历史 Graph 缺少字段时不回填，继续保持原 hash、三档规则和独立 Validator。

### 执行档位

`execution_profile` 是批准内容的一部分。模型从任务规模、风险稳定性、非验证 Node 数、信任边界、真实 fan-in 和独立集成失效域选择档位，并把事实写入 `selection_basis`；系统不把档位选择交给用户：

| 档位 | 适用范围 | 约束 |
| --- | --- | --- |
| `lightweight` | 低风险、最多四个非验证 Node | 单 Validator、内联集成、每个 Node 合并测试/lint 证据 |
| `standard` | 一般低/中风险多单元任务 | 仅根据真实 fan-in 或独立集成失效域创建 Integration Node |
| `assurance` | 高风险、多个信任边界或风险含糊/变化中 | 至少两个独立 Validator，分别关注合同一致性与边界探测 |

轻量档位只减少控制面开销，不会取消测试或 lint 门。三种档位都始终保留至少一个与 Coordinator、实现者、Artifact 生产者和其他 Node 不同的全新零历史只读 Validator。

### Task

Task Contract 冻结目标、功能点、模块、输入输出、负责与禁止范围、外部影响、完成条件以及两道自检门。每个非 Validator Task 还声明 `boundary_dimensions`：

- 风险主题与类别；
- 必须覆盖的事实分区；
- 最少独立样例数；
- representative、boundary-pair、adjacent-pair 或 exhaustive-declared 取样策略。

精度和排序维度必须使用相邻值或穷举已声明分区，避免宽泛的“已测试时间排序”掩盖亚毫秒等缺口。

### Agent Type 与 Agent Instance

Agent Type 是无状态的能力、工具、权限和默认范围模板，不承载身份、会话历史、Node 状态或 attempt 结果。每次 Node activation 都创建与 Coordinator 及其他 Node 不同的 Agent Instance；不同 Node 永不共享实例。每次启动统一记录 `context_mode: "fresh"`、`fork_turns: "none"`、`inherited_turn_count: 0`，并只传递 Task Contract、权威输入、精确 accepted Artifact 绑定、范围、门禁和已批准外部影响组成的任务本地事实 handoff。

启动前生成绑定计划、Node、实例和输入身份的 envelope；真实宿主启动后，由 Coordinator 保存绑定 envelope digest 的 host receipt。仓库脚本只生成、规范化和校验审计记录，不调用、模拟或冒充宿主 Agent 工具。每个重试与恢复 attempt 都必须创建新实例，禁止历史继承、跨 Node 或同 Node 身份复用。

### Artifact

Artifact Catalog 是计划，Artifact Registry 是实际交付。每个实际版本记录生产 Node、attempt、Agent、URI、文件、SHA-256 digest 和验证证据。重试创建新版本；已接受输入变化会使传递依赖者进入 `stale`。

每个 Node 的类型化 `retry_policy` 进入批准 hash，缺省值为最多 3 个 attempt 和连续 2 次等价失败。失败先归类，再以脱敏规范事实计算指纹；只有 retryable 且未到两类阈值时才自动重试。其余失败使 Node/Plan 进入 `user_intervention_required` 并暂停后代。continue 只适用于 plan ID/version/hash 不变且已记录阻塞条件改变的情况，并总是创建新 Agent、新 attempt 和零历史启动证据；合同或范围改变必须产生新 Plan version。Artifact 历史不被覆盖。

## 5. 控制模式、批准与调度

规范化 hash 覆盖 `control_mode`、Graph、Agent Types、Tasks、Artifact Catalog、范围、外部影响和验证例外。`approval` 是缺省且失败关闭的模式：只有一个当前不可变计划处于 `awaiting_user_approval` 时，精确回复 `批准` 才会记录匹配的 Plan ID、版本和 hash；空白、标点、同义词、多个候选、陈旧身份或非等待状态都失败关闭。

`unattended` 必须由调用方明确选择并绑定进计划 hash；运行时可以在没有 `approval.json` 的情况下调度，而且不会制造 `approved` 记录。它只省略计划批准：宿主权限、写入/禁止范围、原始授权和外部影响边界、容量、Agent Type 限制、全新零历史 Agent、重试/人工干预、测试/lint 门以及独立 Validator 均继续执行。合同、范围或影响改变仍需新 Plan version；无人值守不会把新范围解释为已授权。

每次调度计算：

```text
effective_capacity = min(15, runtime_capacity, permission_capacity)
```

容量包含 Coordinator、Worker 和 Validator，不包含 Dashboard，并为 Coordinator 保留一个位置。编译器展示的波次和运行时 dispatch 都由依赖、写入/影响冲突、剩余全局容量、`agent_type_id.max_instances` 与 Node ID 字典序共同决定。依赖和 Artifact 已满足但本 tick 装不下的 Node 保持 `ready`；启动器只接收确定性的容量适配子集。有效容量为1时没有独立 Node Agent 的位置，而每个档位都要求独立 Validator，因此编译/启动失败关闭，不声称 Coordinator-local 或委派执行。

## 6. 交付与独立验证

每个 Node 必须提交测试与 lint 的原始证据。测试不适用时只能使用计划中已声明并由控制模式授权的等价检查。

Validator 每次 activation 都遵守全角色的新 Agent Instance、零继承历史和启动证据规则。其输入进一步收窄为从控制模式授权的事实合同确定性生成的 manifest，只包含验证与 Node ID、源计划身份、Validator/Coordinator 身份、启动证据、功能点、模块、权威输入、精确 Artifact 绑定（contract ID、Artifact ID、accepted version、SHA-256 digest）、一致性步骤和事实型边界维度；不得包含实现者或 Coordinator 叙事、自评、已知结果/缺陷、修复框架或导向性结论。Codex 适配器要求每次启动精确使用 `fork_turns: "none"` 与 `inherited_turn_count: 0`；省略、`"all"` 和任何正数 bounded history 均被拒绝。

`validator_handoff.launch_context` 保存完整 envelope 和 receipt，`handoff_digest` 覆盖两者。完整 manifest 还记录 `context_mode: "fresh"`、源 `plan_id`/`plan_version`/`plan_hash`、精确 `artifact_bindings` 以及 Validator/Coordinator Agent Instance；验证 Node 的 `input_artifacts` 复制相同的 Artifact contract ID、Artifact ID、version 和 digest。Validator 身份不得与 Coordinator、任何非验证 Agent、待验证 Artifact 生产者或另一验证 Node 相同，且每个重试必须换新实例并保持事实白名单与只读。启动 receipt、绑定、digest、身份或上下文证据缺失或不匹配会阻止 active 和 accepted。旧 Validator Run 若没有新启动证据，只保留为历史审计，必须生成新 attempt 才能通过当前 schema。每个边界检查必须记录实际生成样例：

```text
case_id / partition / generated input or fixture reference
expected fact / observed fact / status / evidence reference
```

缺少分区、样例数不足、存在失败样例或 `coverage_gaps` 非空时，Validator Run 不能进入 accepted。

## 7. Dashboard 与生命周期

Dashboard 使用 Node.js 内置 HTTP 模块，固定绑定 `127.0.0.1`，默认端口 `8088`，不提供远程监听配置。它只读取控制面，不启动 Agent，也不修改计划。

页面包含 Graph、Tasks、Artifacts、Runs 和 Events 五个视图。活动 Node 与传递中的 Edge 使用动画状态；SSE 推送新 revision，轮询作为恢复路径。读取到暂时损坏或部分写入的状态时，页面保留最后一个有效 Snapshot 并显示 degraded。

结束顺序如下：

1. 写入最终 Task、Artifact、Registry、Node Run 和事件；
2. 最后写入终态 `state.json` 并递增 revision；
3. Dashboard 发布最终 Snapshot；
4. 等待已连接浏览器确认渲染，或等待5秒兜底；
5. 自动关闭 HTTP 服务；已打开页面保留最终画面。

终态运行可以以后重新启动 Dashboard 进行只读复查，此时不会再次自动退出。

## 8. 平台适配

通用核心不绑定某个模型或推理等级。运行时适配只负责把能力发现、上下文交接、权限、委派和隔离映射到宿主平台：

- Codex：`references/runtime-codex.md`
- Claude Code：`references/runtime-claude-code.md`
- 其他 Agent Skills 运行时：`references/runtime-generic.md`

无法确认并发或隔离能力时，Skill 安全降级为串行协调。

## 9. 验证入口

```bash
npm test
npm run lint
npm run test:browser
bash tests/test_cli.sh
python3 tests/validate_repository.py
```

GitHub Actions 会执行仓库结构、核心契约、CLI、语法和真实 Chromium Dashboard 回归。
