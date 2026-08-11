# Generic runtime, context, and isolation rules

Read this reference immediately before creating an executor or Validator, choosing an executor configuration or context strategy, creating an isolation boundary, or launching a wave.

## Resolve policy and capabilities first

1. Discover every instruction source that applies to the coordinator and the unit's exact work location. Follow the host runtime's precedence rules and the most specific applicable project rules.
2. Inspect the capabilities actually exposed in the current session: delegated agents or sessions, context handoff modes, executor configuration, concurrency limits, permissions, background execution, filesystem isolation, and Node.js availability for the local Dashboard.
3. Record the discovered capabilities, controlling instructions, and any missing capability in the unit contract. Do not assume a feature or parameter from another runtime exists.

## Choose the least-heavy sufficient execution path

Prefer the parent runtime configuration when it can satisfy the unit contract. Override a model, effort, reasoning, tool, permission, or sandbox setting only when the current host explicitly supports that field, applicable policy allows it, and the override materially improves reliability or cost.

When no safe override exists, inherit the parent. When delegation, concurrency, or isolation is unavailable, return a plan or report the limitation; never impersonate a required fresh independent Node with the Coordinator or pretend that parallel work occurred.

For every scheduler tick, set `effective_capacity = min(15, runtime_capacity, permission_capacity)`. Count the top-level Planner/Coordinator and every active Worker or Validator. Do not count the localhost Dashboard process. Reserve the Coordinator slot, enforce Agent Type limits and scope/effect conflicts, dispatch the Node-ID-lexical capacity-fitting subset, and leave overflow Nodes ready. Treat an unknown limit as unverified rather than as 15; reduce or serialize until the actual limit is known. Effective capacity one fails closed because no fresh Node Agent distinct from the Coordinator can launch. Separately count each Agent Type's concurrently `active` instances and refuse a launch or `active` transition that would exceed its approved `max_instances`.

For every launch, record:

```text
Host runtime and applicable instruction sources:
Available delegation, context, isolation, and concurrency capabilities:
Chosen executor configuration or parent inheritance:
Why this is the least-heavy sufficient execution path:
Context handoff and isolation boundary:
Capacity and permissions checked:
Exact branch, workdir, or owned non-code scope:
```

## Launch fresh instances with task-local context

Treat an Agent Type only as a stateless reusable capability and permission template. For every Node activation and every role, create a new Agent Instance identity distinct from the Coordinator and every other Node in the execution run. Explicitly select the host adapter's fresh zero-history mode and normalize the evidence as `context_mode: "fresh"` and `inherited_turn_count: 0`; never pass parent, sibling, or prior-Node conversation history. If the host cannot guarantee zero inherited history, do not launch the Node and report the capability gap.

Before the real host call, create a canonical launch envelope bound to the control-mode-authorized plan, Node, Agent Type, new Agent Instance, task-local input identities, and zero-history settings. After the host returns, record its actual launch identity and result in a host receipt bound to the envelope digest and Coordinator recorder identity. Repository utilities may prepare, normalize, or validate this evidence, but they do not call, simulate, or impersonate the host Agent tool. Missing or mismatched envelope/receipt evidence blocks `active` and acceptance for every role.

Give every Agent only a self-contained, task-local factual handoff: its Task Contract; authoritative inputs; exact accepted upstream Artifact bindings including versions and digests; owned and forbidden scopes; required test/lint or equivalent gates; and approved external effects. Do not use hidden history to supply requirements or conclusions. Keep research and analysis inputs factual and scoped. The Validator handoff below is intentionally stricter than this general allowlist.

Construct one deterministic factual handoff manifest from approved contracts. It contains only `schema_version`; `validation_id`; `node_id`; `context_mode: "fresh"`; `validator_agent_instance_id` and `coordinator_agent_instance_id`; exact source `plan_id`, `plan_version`, and `plan_hash`; canonical pre-launch envelope and actual host receipt evidence in `launch_context`; feature point facts; modules; authoritative input references; exact accepted `artifact_bindings` (contract ID, Artifact ID, version, and SHA-256 digest); reproducible conformance steps; factual `boundary_checks`; and the canonical `handoff_digest`. Do not include implementer or Coordinator narrative, summaries, self-assessments, rationale, recommendations, expected conclusions, known results or defects, repair framing, claimed test status, or conversation history.

Generate the Validator launch envelope before calling the actual host Agent tool, then record its receipt under the all-role launch policy above. Deterministically serialize the complete manifest, compute its SHA-256 `handoff_digest`, and verify every Artifact binding against the accepted Artifact Registry. Store the manifest as Node Run `validator_handoff`, and copy its exact Artifact bindings into the validation Node's `input_artifacts`. A reused Coordinator, non-validation, producer, or distinct-validation-Node Agent identity; inherited history; a stale or mismatched Artifact; or missing launch/audit evidence blocks activation and acceptance.

Retries and user-resumed attempts create a new Agent Instance and new zero-history launch evidence for every role; reuse is rejected. Automatic activation is allowed only for retryable failures below both approved limits. Intervention pauses descendants, preserves immutable Artifact versions, and requires one explicit audited action. A Validator remains fact-only, read-only, fresh, and isolated from every other validation Node.

## Isolate work safely

For code work, resolve the accepted baseline before starting a unit. Use a native isolated checkout, a dedicated branch and worktree, or another verified mechanism that prevents concurrent writes to the same checkout. Assign one owner per write surface and require all commands to run inside that boundary.

For non-code work, isolate owned files or sections, frozen data or evidence snapshots, queries, and external effects. If two ready units cannot be isolated, serialize them.

Only the top-level coordinator launches, steers, waits for, or stops executors. Unit executors and Validators do not create nested workers. Before each wave, confirm that every requested launch fits the hash-bound control mode, current capacity, permission constraints, scopes, and external-effect authorization; reduce the wave or serialize when it does not. Unattended mode removes only plan approval and never any of these checks.

On capability, context, permission, capacity, or isolation failure, do not invent a substitute. Update the contract, inherit supported parent behavior, reduce or serialize the work, or surface the blocker.
