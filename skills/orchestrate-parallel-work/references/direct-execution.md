# Direct 与 Graph 入口路由

入口路由发生在任何 Graph 控制面写入之前。它是基于事实的纯决策，不是让调用方选择执行档位，也不能被“简单一点”“不要 Graph”等偏好强制降级。

## 类型化事实

`entry-routing-request.schema.json` 记录输入事实，`entry-routing.schema.json` 记录确定性决定。事实包括交付单元数、独立失败域数、真实并行、跨阶段 Artifact、恢复/长期审计、风险等级与稳定性、信任边界数、不可逆影响，以及兼容、权限、安全、外部写入、并发/幂等和独立验证要求。`selected_by` 必须为 `model`；`caller_requested_route` 只允许 `auto` 或升级用的 `graph`。

`graphctl.mjs route-entry <routing-request-file> --json` 只读取输入并输出决定，不创建目录、Registry 或服务。任何 Graph 强制条件成立时输出 `route: "graph"`；否则输出 `route: "direct"`，并确定 `self-check` 或 `independent` 验证方式。

## Direct Brief

Direct Brief 是直接路径唯一的执行前控制契约。它绑定 Brief ID、版本、控制模式、中文目标、完整路由事实、确定性理由、中文风险说明、中文检查说明、验证方式和中文 Validator 依据。`brief_hash` 排除生命周期状态，但覆盖所有材料内容。

- `approval`：展示一次状态为 `awaiting_user_approval` 的 Brief，只接受一次精确 `批准`，`direct-approval.schema.json` 批准记录绑定 Brief ID、版本和 hash。路由判断与正常 Validator 不再请求批准。
- `unattended`：展示状态为 `ready_to_execute` 的 Brief，不生成批准记录。
- 目标、范围、影响、检查或路由事实发生材料变化时，旧批准因 hash 不匹配自动失效；创建新版本并重新执行适用控制门。

Direct 中的独立 Validator 使用全新零历史实例、只读权限和事实输入，但不需要 DAG、Artifact Registry、Dashboard 或 HTTP。Validator 失败属于任务失败证据，不是新的正常批准门。

## Graph 兼容

新 Graph 把路由决定放在可选的 `graph-plan.json.entry_routing`，编译器复算事实并拒绝伪造理由。该字段进入 canonical hash。历史 Graph 不含此字段时仍按原合同、原 hash、三档执行策略和独立 Validator 规则运行；Dashboard 把它标记为历史 Graph 路由而不修改磁盘文件。
