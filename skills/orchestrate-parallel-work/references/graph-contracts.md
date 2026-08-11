# Graph Engineering contracts

Read this reference before producing, validating, approving, or changing a Graph plan. The JSON Schemas under `assets/schemas/` and `scripts/graphctl.mjs` are authoritative for machine validation; this document defines their operating meaning.

Contract schema `1.1` adds approval-bound execution profiles, declared boundary dimensions, and generated-case validation evidence. Treat `1.0` plans as immutable historical runs; do not silently rewrite or reapprove them as `1.1`.

## Separate plan from runtime state

Use this run-directory layout so the compiler and Dashboard share one control plane:

```text
.orchestration/runs/<run-id>/
├── graph-plan.json
├── agent-types.json
├── tasks/<task-id>.json
├── artifacts/catalog.json
├── artifact-payloads/<optional-structured-payload>.json
├── approval.json                 # approval 模式需要；unattended 不伪造
├── artifact-registry.json
├── node-runs.json
├── run.json
├── events.ndjson
├── state.json
├── dashboard-runtime.json
└── dashboard.log
```

- `graph-plan.json` contains the immutable, approval-bound DAG identity, optional model-owned `entry_routing` evidence, goal, capacity, Nodes, Edges, terminal outputs, and derived summary. Its canonical hash also covers `agent-types.json`, every Task Contract, and `artifacts/catalog.json`.
- `control_mode` is hash-bound as `approval` or `unattended`; omission is interpreted as `approval` only for historical compatibility and is never written back into the old contract.
- New Graph plans include the complete deterministic `entry_routing` decision and Chinese reasons. The compiler recomputes it and requires `route: "graph"`. Historical plans may omit it; omission remains absent from the hash projection.
- `approval.json` records the exact approved plan ID, version, and hash in approval mode. Unattended mode does not create an approved record.
- `node-runs.json` records Agent instances, attempts, state transitions, input/output versions, and self-check evidence.
- `artifact-registry.json` records actual immutable Artifact versions and provenance.
- `events.ndjson` is an append-only factual event stream used by the Dashboard.
- `state.json` is the monotonically increasing revision marker written last after an atomic control-plane update.
- `dashboard-runtime.json` and `dashboard.log` are infrastructure-only lifecycle evidence managed by `dashboardctl.mjs`; they do not participate in plan hashing or orchestration state.

Plan data and runtime state must not overwrite one another. Counts in `summary` are derived and must exactly match the contracts.

## Model roles, Nodes, and Edges

Agent Types are stateless reusable capability, tool, permission, and default-scope templates. They are not identities and never contain mutable conversation history, Node state, attempts, or runtime results. Agent Instances exist only in runtime records. Include a top-level Planner/Coordinator and at least one read-only Validator type. Reject unused role types.

Each Node references exactly one Task Contract, and each Task belongs to exactly one Node. Use `work`, `integration`, or `validation` Node types. A Node is large enough to deliver a useful feature/module result but has exactly one independent reason to retry, invalidate, or reassign. Keep operations together when they enforce one tightly coupled invariant; split independently deliverable interfaces, owners, external effects, or failure domains.

Data Edges bind a producer output port to a consumer input port through one Artifact Contract. Control Edges impose order without carrying an Artifact. Keep filenames in Artifact delivery metadata, not Edge identity. Allow fan-out; require all inputs at fan-in unless the approved contract states another cardinality.

Reject cycles, self-edges, unresolved references, incompatible ports, orphan Nodes, multiple producers for one contract, missing required inputs, and Nodes that cannot reach a terminal output or Validator.

## Compile Task and Artifact contracts

The model chooses exactly one approval-bound execution profile from factual task and risk characteristics before compiling Nodes. Do not ask the user to select a profile. Record the model-owned facts in `execution_profile.selection_basis` (task size, non-validation Node count, trust-boundary count, risk stability, genuine fan-in, and independent integration failure domain):

Current mutable or newly approved schema 1.1 plans require `selection_basis`. A pre-existing schema 1.1 record without it remains historical audit data only: increment the plan version, derive and add the facts, recompute the canonical hash, redisplay, and obtain new approval before execution. Do not silently retrofit or reapprove the old identity. Existing approval records remain readable because the exact-token audit fields are additive.

| Mode | Use | Required trimming / assurance |
| --- | --- | --- |
| `lightweight` | Low-risk work with at most four non-validation Nodes | One Validator; inline integration; one combined test/lint evidence Artifact per Node |
| `standard` | Ordinary low/medium-risk multi-unit work | Dedicated integration only for actual fan-in or an independent integration failure domain; combined or separate evidence as declared |
| `assurance` | High-risk or multi-trust-boundary work | At least two Validator Nodes with separate `conformance` and `boundary` focuses |

Do not use a heavier profile merely because capacity is available. Ambiguous or changing risk selects `assurance` until the facts are stable. Do not use `lightweight` to weaken either self-check gate: it only combines their evidence container and removes unnecessary Integration Nodes or intermediate Artifacts. Every profile retains at least one fresh, zero-history, read-only fact-only Validator distinct from every Coordinator, implementer, producer, and other Node; assurance uses distinct conformance and boundary Validators.

Every non-Validator Task freezes feature points, modules, authoritative inputs, owned and forbidden scopes, allowed external effects, constraints, completion criteria, output contracts, both delivery gates, and one or more `boundary_dimensions`. A dimension declares its factual subject, category, named partitions, minimum generated case count, and sampling strategy. Precision and ordering require `adjacent-pair` or `exhaustive-declared` sampling so a broad label such as “timestamp ordering” cannot stand in for sub-millisecond or adjacent-value coverage.

Validator Tasks additionally freeze conformance steps and factual boundary checks. Each check references an upstream dimension as `<task_id>:<dimension_id>` and must cover the same category, every declared partition, and at least the declared minimum case count. Overlapping same-wave write or external-effect scopes require a dependency or plan rejection.

Every Node activation creates a fresh Agent Instance that is distinct from the Coordinator and every other Node in the execution run. Different Nodes never share an instance. Every Node Run stores a deterministic pre-launch envelope and the actual host launch receipt bound to its digest, proving `context_mode: "fresh"`, `fork_turns: "none"`, and `inherited_turn_count: 0`. Its task-local factual handoff contains only the Task Contract, authoritative inputs, exact accepted upstream Artifact bindings, scopes, gates, and approved effects; Validator handoffs use the stricter allowlist in `validation.md`. Repository scripts may prepare and validate these records but never invoke, simulate, or impersonate the host launch. Historical runs without current launch evidence remain audit history and cannot satisfy a new activation or acceptance check.

A retry or resumed attempt always creates a fresh Agent Instance and fresh zero-history launch evidence; identity reuse is rejected. Each Node has an approval-bound typed `retry_policy`; omission preserves the historical authored-contract hash while runtime compilation applies the defaults of three maximum attempts and two consecutive equivalent failures. Any explicitly declared retry policy remains part of the plan hash. Validator retries remain subject to the stricter fact-only and read-only rules in `validation.md`.

Failures are classified as `retryable`, `non-retryable`, or `user-action-required` and receive a canonical SHA-256 fingerprint computed only from redacted normalized facts. Threshold or blocking failures place Node and Plan in `user_intervention_required`, pause affected descendants, and disable automatic dispatch. Audited actions are exactly `continue`, `revise`, `cancel`, and `corrective-input`; continue requires a recorded blocking-condition change and unchanged control-mode-authorized plan hash, while scope or contract changes require a new Plan version and re-evaluation under the selected mode.

The Artifact Catalog declares planned business outputs and validation evidence. Every contract has exactly one producer. A zero-consumer Artifact must be a declared terminal output or evidence output. Report total contracts together with separate delivery/evidence counts; before execution, actual Artifact count is zero. In lightweight mode, both gate contracts reference the same evidence output; do not create separate empty wrappers. Do not create an intermediate business Artifact unless an Edge, terminal delivery, recovery boundary, or audit requirement consumes it.

Runtime Artifact versions are immutable. Record the producer Node/run/attempt/Agent, relative URI, file list, digest, status, timestamps, and validation evidence. A retry creates a new version. A changed accepted input version/digest makes transitive dependent results stale.

## Bind control mode and approval to canonical content

Compute `plan_hash` from canonical control mode, Graph, Agent Type, Task, Artifact, scope, effect, validation-exception, and capacity content while excluding timestamps, lifecycle status, and derived summary. A missing historical `control_mode` stays absent from the projection so its original hash remains unchanged.

The caller may select `approval` or `unattended`; omission resolves to the fail-closed approval mode. Approval mode uses the exact current Plan ID/version/hash gate. Explicit unattended mode skips only that plan-approval gate and creates no fake approval record. It never relaxes host permissions, owned/forbidden scopes, external-effect authorization, capacity, fresh Agent identity, bounded retry and intervention, self-check gates, or independent Validators.

For newly compiled plans, caller-provided natural-language goal, constraint, behavior, completion, and boundary descriptions contain Chinese. Protocol IDs, hashes, URIs, paths, commands, and other executable technical text are exempt. Any material content change increments `plan_version` and changes the hash; approval mode returns to `awaiting_user_approval`, while unattended mode retains its hash-bound mode but gains no authority over new scope or effects.

## Schedule deterministically

Compute lexical-tie-broken, capacity-aware topological waves. Reserve one slot for the Coordinator, then bound each wave by remaining global capacity, Agent Type `max_instances`, dependencies, and write/effect conflicts. A Node is dependency-ready only when the plan is authorized by its bound control mode, every predecessor is accepted, and every required input Artifact version/digest is accepted. Keep every such overflow Node in `ready`; on each scheduler tick return only the deterministic capacity-fitting conflict-free subset for dispatch.

Use:

```text
effective_capacity = min(15, runtime_capacity, permission_capacity)
```

Count the Planner/Coordinator, Workers, and Validators; do not count the Dashboard. At every launch and `active` transition, also count concurrently active Agent Instances by `agent_type_id` and reject the transition when it would exceed that type's approved `max_instances`. Effective capacity one has no delegated Agent slot; because every profile requires a Validator distinct from the Coordinator, fail closed before producing a launch envelope or claiming Coordinator-local/delegated execution. Never claim parallelism that did not occur.
