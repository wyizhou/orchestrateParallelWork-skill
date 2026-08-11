import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ContractError,
  applyInterventionAction,
  activateNode,
  approvalMatches,
  assertNodeSubmission,
  assertNodeTransition,
  assertPlanTransition,
  compileBundle,
  computePlanHash,
  computeAgentHandoffDigest,
  computeAgentLaunchReceiptDigest,
  createAgentHandoff,
  createAgentLaunchEnvelope,
  computeValidatorHandoffDigest,
  computeValidatorLaunchReceiptDigest,
  createValidatorHandoff,
  createValidatorLaunchEnvelope,
  createExecutionState,
  decideEntryRoute,
  effectiveCapacity,
  executionAuthorized,
  failureFingerprint,
  classifyFailure,
  formatInterventionNotice,
  invalidateArtifactDescendants,
  markReadyNodes,
  readyNodeIds,
  redactFailureReason,
  recordNodeFailure,
  resolveBareApproval,
  resolveControlMode,
  staleDescendants,
  validateBundle,
  validateRuntimeRegistries,
} from "../skills/orchestrate-parallel-work/scripts/graph-core.mjs";

const evidenceGate = (ref) => ({
  mode: "command",
  steps: ["node --test"],
  pass_condition: "command exits 0",
  evidence_contract_ref: ref,
});

function taskBase(id, agentType, outputs) {
  return {
    schema_version: "1.1",
    task_id: id,
    node_id: id,
    goal: `Complete ${id}`,
    agent_type_id: agentType,
    feature_points: [],
    modules: [],
    authoritative_inputs: [],
    inputs: [],
    outputs,
    constraints: [],
    owned_scopes: [],
    forbidden_scopes: [],
    allowed_external_effects: [],
    completion_criteria: ["All declared outputs conform"],
    boundary_dimensions: [],
    self_validation: {
      test_gate: evidenceGate(`${id}-test`),
      lint_gate: evidenceGate(`${id}-lint`),
    },
    acceptance: { required_status: "passed" },
  };
}

function artifact(id, producer, port, purpose, consumers = []) {
  return {
    artifact_contract_id: id,
    artifact_type: id.includes("lint") || id.includes("test") ? "check_result" : "json",
    schema_version: "1.1",
    purpose,
    producer: { node_id: producer, port },
    consumers,
    delivery: { format: "json", path: `artifacts/${id}.json` },
    content_schema: { type: "object" },
    acceptance_checks: ["valid JSON"],
    required: true,
  };
}

function validBundle() {
  const build = taskBase("build", "developer", [
    { port: "result", artifact_contract_ref: "build-result" },
    { port: "test", artifact_contract_ref: "build-test" },
    { port: "lint", artifact_contract_ref: "build-lint" },
  ]);
  build.feature_points = [{ id: "FEATURE-1", expected_behavior: "A result is produced" }];
  build.modules = [{ name: "core", paths: ["src/core"] }];
  build.authoritative_inputs = ["request://original"];
  build.inputs = [{ port: "request", source: "external", cardinality: "one", required: true, authoritative_input_ref: "request://original" }];
  build.owned_scopes = ["src/core"];
  build.boundary_dimensions = [{
    id: "result-boundaries", category: "boundary", subject: "result contract",
    partitions: ["valid-boundary", "invalid-neighbor"], minimum_cases: 2, sampling: "boundary-pair",
  }];

  const validate = taskBase("validate", "validator", [
    { port: "report", artifact_contract_ref: "validation-report" },
    { port: "test", artifact_contract_ref: "validate-test" },
    { port: "lint", artifact_contract_ref: "validate-lint" },
  ]);
  validate.inputs = [{ port: "candidate", source: "edge", cardinality: "one", required: true, artifact_contract_ref: "build-result" }];
  validate.validation_brief = {
    validation_id: "validate-core",
    validation_focus: "combined",
    feature_points: [{ id: "FEATURE-1", expected_behavior: "A result is produced" }],
    modules: [{ name: "core", paths: ["src/core"] }],
    authoritative_input_refs: ["request://original"],
    artifact_refs: ["build-result"],
    verification_steps: ["Run declared checks and record observations"],
    boundary_checks: [{ id: "BOUNDARY-1", category: "boundary", dimension_ref: "build:result-boundaries", partitions: ["valid-boundary", "invalid-neighbor"], minimum_cases: 2, invariant: "Boundary inputs preserve the declared result contract", verification_steps: ["Exercise one valid boundary and one invalid neighbor"] }],
  };

  return {
    graphPlan: {
      schema_version: "1.1",
      plan_id: "plan-test",
      plan_version: 1,
      status: "awaiting_user_approval",
      goal_contract: { goal: "Produce and validate a result" },
      execution_profile: { mode: "standard", risk_level: "medium", integration_strategy: "inline", evidence_strategy: "separate", selection_basis: { selected_by: "model", task_size: "small", non_validation_node_count: 1, trust_boundary_count: 1, risk_assessment: "stable", genuine_fan_in: false, independent_integration_failure_domain: false } },
      capacity: { hard_limit: 15, runtime_limit: 8, permission_limit: 3, effective_capacity: 3 },
      nodes: [
        { node_id: "build", node_type: "work", agent_type_id: "developer", task_ref: "build", input_ports: ["request"], output_ports: ["result", "test", "lint"] },
        { node_id: "validate", node_type: "validation", agent_type_id: "validator", task_ref: "validate", input_ports: ["candidate"], output_ports: ["report", "test", "lint"] },
      ],
      edges: [{ edge_id: "build-to-validate", kind: "data", from: { node_id: "build", port: "result" }, to: { node_id: "validate", port: "candidate" }, artifact_contract_ref: "build-result" }],
      terminal_outputs: ["validation-report"],
    },
    agentTypes: {
      schema_version: "1.1",
      agent_types: [
        { agent_type_id: "developer", title: "Developer", purpose: "Build scoped output", capabilities: ["implementation"], allowed_tools: ["filesystem"], permission_profile: "project-write", default_owned_scopes: ["src/core"], max_instances: 2, validator: false },
        { agent_type_id: "validator", title: "Validator", purpose: "Observe declared facts", capabilities: ["validation"], allowed_tools: ["read", "test"], permission_profile: "read-only", default_owned_scopes: [], max_instances: 1, validator: true },
      ],
    },
    tasks: [build, validate],
    artifactCatalog: {
      schema_version: "1.1",
      artifacts: [
        artifact("build-result", "build", "result", "intermediate", [{ node_id: "validate", port: "candidate" }]),
        artifact("build-test", "build", "test", "evidence"), artifact("build-lint", "build", "lint", "evidence"),
        artifact("validation-report", "validate", "report", "delivery"),
        artifact("validate-test", "validate", "test", "evidence"), artifact("validate-lint", "validate", "lint", "evidence"),
      ],
    },
  };
}

function approved(bundle, hash = computePlanHash(bundle)) {
  return {
    schema_version: "1.1", plan_id: bundle.graphPlan.plan_id, plan_version: bundle.graphPlan.plan_version,
    plan_hash: hash, status: "approved", approved_by: "user", approved_at: "2026-01-01T00:00:00Z",
    approved_capacity: 3, approved_external_effects: [], approved_validation_exceptions: [],
  };
}

function chineseControlBundle(mode = "approval") {
  const bundle = validBundle();
  bundle.graphPlan.control_mode = mode;
  bundle.graphPlan.goal_contract = {
    objective: "生成并验证结果",
    non_goals: ["不扩大写入范围"],
    authoritative_inputs: ["用户提供的原始请求"],
  };
  const build = bundle.tasks.find((task) => task.task_id === "build");
  build.goal = "生成符合合同的结果";
  build.feature_points[0].expected_behavior = "生成一个可验证的结果";
  build.completion_criteria = ["所有声明输出均符合合同"];
  build.boundary_dimensions[0].subject = "结果合同边界";
  build.boundary_dimensions[0].partitions = ["有效边界", "相邻无效值"];
  const validate = bundle.tasks.find((task) => task.task_id === "validate");
  validate.goal = "独立验证候选结果";
  validate.completion_criteria = ["所有声明检查均有事实证据"];
  validate.validation_brief.feature_points[0].expected_behavior = "生成一个可验证的结果";
  validate.validation_brief.boundary_checks[0].partitions = ["有效边界", "相邻无效值"];
  validate.validation_brief.boundary_checks[0].invariant = "边界输入保持声明的结果合同";
  return bundle;
}

const TEST_DIGEST = `sha256:${"a".repeat(64)}`;

function codexLaunchReceipt(compiled, nodeId, validatorAgentInstanceId, approval = approved(compiled.bundle, compiled.hash), coordinatorAgentInstanceId = "coordinator") {
  const envelope = createAgentLaunchEnvelope(compiled, nodeId, { agentInstanceId: validatorAgentInstanceId, approval });
  const receipt = {
    schema_version: "1.1",
    runtime: "codex",
    node_id: nodeId,
    agent_instance_id: validatorAgentInstanceId,
    context_mode: "fresh",
    fork_turns: "none",
    inherited_turn_count: 0,
    host_launch_id: `host-launch-${nodeId}-${validatorAgentInstanceId}`,
    host_receipt_ref: `host-receipt://${nodeId}/${validatorAgentInstanceId}`,
    receipt_source: "codex-host-launch-result",
    recorded_by_coordinator_agent_instance_id: coordinatorAgentInstanceId,
    launch_envelope_digest: envelope.envelope_digest,
  };
  receipt.receipt_digest = computeAgentLaunchReceiptDigest(receipt);
  return receipt;
}

function validatorRuntime(compiled, { validatorAgent = "validator-1", coordinatorAgent = "coordinator", artifactStatus = "accepted" } = {}) {
  const workerRun = {
    node_run_id: "build-a1", node_id: "build", attempt: 1, agent_instance_id: "worker-1",
    agent_type_id: "developer", status: "accepted", input_artifacts: [], output_artifacts: ["build-artifact-v1"], self_checks: [],
  };
  const artifacts = {
    schema_version: "1.1", execution_run_id: "plan-test-v1", artifacts: [{
      artifact_id: "build-artifact-v1", artifact_contract_id: "build-result", artifact_version: 1,
      status: artifactStatus, producer: { node_id: "build", node_run_id: "build-a1", attempt: 1, agent_instance_id: "worker-1" },
      digest: TEST_DIGEST, created_at: "2026-01-01T00:00:00Z",
    }],
  };
  const validatorRun = {
    node_run_id: "validate-a1", node_id: "validate", attempt: 1, agent_instance_id: validatorAgent,
    agent_type_id: "validator", status: "active", input_artifacts: [], output_artifacts: [], self_checks: [],
  };
  for (const run of [workerRun]) {
    run.agent_handoff = createAgentHandoff(compiled, run.node_id, artifacts, {
      agentInstanceId: run.agent_instance_id, coordinatorAgentInstanceId: coordinatorAgent,
      launchReceipt: codexLaunchReceipt(compiled, run.node_id, run.agent_instance_id, approved(compiled.bundle, compiled.hash), coordinatorAgent),
      approval: approved(compiled.bundle, compiled.hash),
    });
    run.launch_context = structuredClone(run.agent_handoff.launch_context);
    run.input_artifacts = structuredClone(run.agent_handoff.artifact_bindings);
  }
  if (artifactStatus === "accepted") {
    validatorRun.validator_handoff = createValidatorHandoff(compiled, "validate", artifacts, {
      validatorAgentInstanceId: validatorAgent, coordinatorAgentInstanceId: coordinatorAgent,
      launchReceipt: codexLaunchReceipt(compiled, "validate", validatorAgent, approved(compiled.bundle, compiled.hash), coordinatorAgent), approval: approved(compiled.bundle, compiled.hash),
    });
    validatorRun.launch_context = structuredClone(validatorRun.validator_handoff.launch_context);
    validatorRun.input_artifacts = structuredClone(validatorRun.validator_handoff.artifact_bindings);
  }
  return {
    artifacts,
    runs: { schema_version: "1.1", execution_run_id: "plan-test-v1", coordinator_agent_instance_id: coordinatorAgent, entries: [workerRun, validatorRun] },
    validatorRun,
  };
}

function hybridBundle() {
  const bundle = validBundle();
  const docs = taskBase("docs", "developer", [
    { port: "result", artifact_contract_ref: "docs-result" },
    { port: "test", artifact_contract_ref: "docs-test" },
    { port: "lint", artifact_contract_ref: "docs-lint" },
  ]);
  docs.inputs = [{ port: "request", source: "external", cardinality: "one", required: true, authoritative_input_ref: "request://original" }];
  docs.authoritative_inputs = ["request://original"];
  docs.owned_scopes = ["docs"];
  docs.boundary_dimensions = [{ id: "docs-repeatability", category: "determinism", subject: "documentation rendering", partitions: ["first-render", "repeat-render"], minimum_cases: 2, sampling: "representative" }];
  bundle.tasks.splice(1, 0, docs);
  bundle.graphPlan.nodes.splice(1, 0, { node_id: "docs", node_type: "work", agent_type_id: "developer", task_ref: "docs", input_ports: ["request"], output_ports: ["result", "test", "lint"] });
  bundle.graphPlan.nodes[2].input_ports.push("documentation");
  bundle.tasks[2].inputs.push({ port: "documentation", source: "edge", cardinality: "one", required: true, artifact_contract_ref: "docs-result" });
  bundle.tasks[2].validation_brief.artifact_refs.push("docs-result");
  bundle.tasks[2].validation_brief.boundary_checks.push({ id: "DOCS-BOUNDARY", category: "determinism", dimension_ref: "docs:docs-repeatability", partitions: ["first-render", "repeat-render"], minimum_cases: 2, invariant: "Repeated documentation rendering is stable", verification_steps: ["Render twice and compare outputs"] });
  bundle.graphPlan.edges.push({ edge_id: "docs-to-validate", kind: "data", from: { node_id: "docs", port: "result" }, to: { node_id: "validate", port: "documentation" }, artifact_contract_ref: "docs-result" });
  bundle.artifactCatalog.artifacts.push(
    artifact("docs-result", "docs", "result", "intermediate", [{ node_id: "validate", port: "documentation" }]),
    artifact("docs-test", "docs", "test", "evidence"),
    artifact("docs-lint", "docs", "lint", "evidence"),
  );
  bundle.graphPlan.execution_profile.selection_basis.non_validation_node_count = 2;
  bundle.graphPlan.execution_profile.selection_basis.task_size = "multi-unit";
  return bundle;
}

function parallelBundle() {
  const makeValidator = (id) => {
    const task = taskBase(id, "validator", [
      { port: "report", artifact_contract_ref: `${id}-report` },
      { port: "test", artifact_contract_ref: `${id}-test` },
      { port: "lint", artifact_contract_ref: `${id}-lint` },
    ]);
    task.validation_brief = {
      validation_id: id,
      validation_focus: "combined",
      feature_points: [],
      modules: [],
      authoritative_input_refs: ["request://original"],
      artifact_refs: [],
      verification_steps: ["Observe the assigned external facts"],
      boundary_checks: [{ id: `${id}-boundary`, category: "determinism", dimension_ref: `external:${id}-repeatability`, partitions: ["first-observation", "repeat-observation"], minimum_cases: 2, invariant: "Repeated observations are stable", verification_steps: ["Repeat the observation twice and compare raw results"] }],
    };
    return task;
  };
  const tasks = [makeValidator("validate-left"), makeValidator("validate-right")];
  return {
    graphPlan: {
      schema_version: "1.1",
      plan_id: "plan-parallel",
      plan_version: 1,
      status: "awaiting_user_approval",
      execution_profile: { mode: "standard", risk_level: "medium", integration_strategy: "inline", evidence_strategy: "separate", selection_basis: { selected_by: "model", task_size: "small", non_validation_node_count: 0, trust_boundary_count: 1, risk_assessment: "stable", genuine_fan_in: false, independent_integration_failure_domain: false } },
      capacity: { hard_limit: 15, runtime_limit: 6, permission_limit: 6, effective_capacity: 6 },
      nodes: tasks.map((task) => ({ node_id: task.node_id, node_type: "validation", agent_type_id: "validator", task_ref: task.task_id, input_ports: [], output_ports: ["report", "test", "lint"] })),
      edges: [],
      terminal_outputs: tasks.map((task) => `${task.task_id}-report`),
    },
    agentTypes: {
      schema_version: "1.1",
      agent_types: [{ agent_type_id: "validator", title: "Validator", purpose: "Observe declared facts", capabilities: ["validation"], allowed_tools: ["read", "test"], permission_profile: "read-only", default_owned_scopes: [], max_instances: 2, validator: true }],
    },
    tasks,
    artifactCatalog: {
      schema_version: "1.1",
      artifacts: tasks.flatMap((task) => [
        artifact(`${task.task_id}-report`, task.task_id, "report", "delivery"),
        artifact(`${task.task_id}-test`, task.task_id, "test", "evidence"),
        artifact(`${task.task_id}-lint`, task.task_id, "lint", "evidence"),
      ]),
    },
  };
}

test("compiler accepts a complete approval-gated serial DAG and derives counts", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  assert.deepEqual(compiled.topology.waves, [["build"], ["validate"]]);
  assert.deepEqual(compiled.summary, {
    agent_role_count: 2, node_count: 2, edge_count: 1, task_count: 2,
    planned_artifact_count: 6, estimated_peak_agents: 2, execution_shape: "serial", orchestration_profile: "standard",
  });
  assert.match(compiled.hash, /^sha256:[0-9a-f]{64}$/);
});

test("DAG topology naturally compiles a hybrid parallel-then-serial plan", () => {
  const bundle = hybridBundle();
  const compiled = compileBundle(bundle);
  assert.deepEqual(compiled.topology.waves, [["build", "docs"], ["validate"]]);
  assert.equal(compiled.summary.execution_shape, "hybrid");
  assert.equal(compiled.summary.estimated_peak_agents, 3);
  assert.equal(compiled.summary.node_count, 3);
  assert.equal(compiled.summary.planned_artifact_count, 9);
});

test("independent validation nodes compile as a pure parallel plan", () => {
  const compiled = compileBundle(parallelBundle());
  assert.deepEqual(compiled.topology.waves, [["validate-left", "validate-right"]]);
  assert.equal(compiled.summary.execution_shape, "parallel");
  assert.equal(compiled.summary.estimated_peak_agents, 3);
});

test("planned waves and ready dispatch are bounded deterministically with overflow retained", () => {
  const bundle = parallelBundle();
  bundle.graphPlan.capacity.runtime_limit = 2;
  bundle.graphPlan.capacity.permission_limit = 2;
  bundle.graphPlan.capacity.effective_capacity = 2;
  const compiled = compileBundle(bundle);
  assert.deepEqual(compiled.topology.waves, [["validate-left"], ["validate-right"]]);
  assert.equal(compiled.summary.estimated_peak_agents, 2);
  assert.equal(compiled.summary.execution_shape, "serial");
  const approval = { ...approved(bundle, compiled.hash), approved_capacity: 2 };
  const state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
  assert.deepEqual(markReadyNodes(compiled, state, approval, { artifacts: [] }, runs), ["validate-left"]);
  assert.equal(state.nodes["validate-left"].status, "ready");
  assert.equal(state.nodes["validate-right"].status, "ready");
  assert.deepEqual(readyNodeIds(compiled, state, approval, { artifacts: [] }, runs), ["validate-left"]);
  runs.entries.push({ node_id: "validate-left", status: "active", agent_instance_id: "validator-left", agent_type_id: "validator" });
  assert.deepEqual(readyNodeIds(compiled, state, approval, { artifacts: [] }, runs), []);
  runs.entries[0].status = "accepted";
  state.nodes["validate-left"].status = "accepted";
  assert.deepEqual(readyNodeIds(compiled, state, approval, { artifacts: [] }, runs), ["validate-right"]);
});

test("planned waves honor Agent Type max_instances below global capacity", () => {
  const bundle = parallelBundle();
  bundle.agentTypes.agent_types[0].max_instances = 1;
  const compiled = compileBundle(bundle);
  assert.deepEqual(compiled.topology.waves, [["validate-left"], ["validate-right"]]);
});

test("canonical hash ignores lifecycle and derived fields but covers contracts", () => {
  const bundle = validBundle();
  const hash = computePlanHash(bundle);
  bundle.graphPlan.status = "approved";
  bundle.graphPlan.summary = compileBundle(validBundle()).summary;
  bundle.graphPlan.updated_at = "later";
  assert.equal(computePlanHash(bundle), hash);
  bundle.tasks[0].goal = "Changed goal";
  assert.notEqual(computePlanHash(bundle), hash);
});

test("optional Graph entry routing evidence is validated and hash-bound without changing historical plans", () => {
  const historical = validBundle();
  const historicalHash = computePlanHash(historical);
  assert.equal(compileBundle(historical).hash, historicalHash);
  assert.equal(Object.hasOwn(historical.graphPlan, "entry_routing"), false);
  const routed = validBundle();
  const request = {
    schema_version: "1.1", selected_by: "model", caller_requested_route: "auto",
    facts: {
      deliverable_unit_count: 2, independent_failure_domain_count: 2, genuine_parallelism: true,
      cross_stage_artifacts: true, recovery_or_long_term_audit_required: false,
      risk_level: "medium", risk_assessment: "stable", trust_boundary_count: 1,
      irreversible_effects: false, public_interface_compatibility: true,
      permission_sensitive: false, security_sensitive: false, external_writes: false,
      concurrency_or_idempotence: false, caller_requested_independent_validator: false,
    },
  };
  routed.graphPlan.entry_routing = structuredClone(decideEntryRoute(request));
  const compiled = compileBundle(routed);
  assert.notEqual(compiled.hash, historicalHash);
  const invalid = structuredClone(routed);
  invalid.graphPlan.entry_routing.route_reasons = ["伪造的路由理由"];
  assert.throws(() => compileBundle(invalid), ContractError);
});

test("legacy omitted retry policy preserves its hash while runtime compilation applies typed defaults", () => {
  const omitted=validBundle(),explicit=validBundle();
  explicit.graphPlan.nodes.forEach((node)=>{node.retry_policy={max_attempts:3,consecutive_equivalent_failure_limit:2};});
  assert.notEqual(computePlanHash(omitted),computePlanHash(explicit));
  const compiled=compileBundle(omitted);
  assert.deepEqual(compiled.bundle.graphPlan.nodes[0].retry_policy,{max_attempts:3,consecutive_equivalent_failure_limit:2});
});

test("explicit retry policies remain hash-bound", () => {
  const original=validBundle(),changed=validBundle();
  original.graphPlan.nodes[0].retry_policy={max_attempts:3,consecutive_equivalent_failure_limit:2};
  changed.graphPlan.nodes[0].retry_policy={max_attempts:4,consecutive_equivalent_failure_limit:2};
  assert.notEqual(computePlanHash(original),computePlanHash(changed));
});

test("exact approval is mandatory before nodes become ready", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const state = createExecutionState(compiled);
  assert.deepEqual(readyNodeIds(compiled, state, null), []);
  const approval = approved(bundle, compiled.hash);
  assert.equal(approvalMatches(approval, { ...bundle.graphPlan, plan_hash: compiled.hash }), true);
  assert.deepEqual(readyNodeIds(compiled, state, approval), ["build"]);
  approval.plan_hash = `sha256:${"0".repeat(64)}`;
  assert.deepEqual(readyNodeIds(compiled, state, approval), []);
});

test("control mode resolution is exact, defaults closed, and unattended creates no approval", () => {
  const legacy = validBundle();
  const legacyHash = computePlanHash(legacy);
  assert.equal(resolveControlMode(legacy.graphPlan), "approval");
  assert.equal(computePlanHash(legacy), legacyHash);
  const legacyCompiled = compileBundle(legacy);
  assert.equal(executionAuthorized(legacyCompiled, undefined), false);

  const approvalBundle = chineseControlBundle("approval");
  const approvalCompiled = compileBundle(approvalBundle);
  assert.equal(executionAuthorized(approvalCompiled, undefined), false);
  assert.equal(executionAuthorized(approvalCompiled, approved(approvalBundle, approvalCompiled.hash)), true);

  const unattendedBundle = chineseControlBundle("unattended");
  const unattendedCompiled = compileBundle(unattendedBundle, { requireApproval: true });
  assert.equal(executionAuthorized(unattendedCompiled, undefined), true);
  assert.equal(createExecutionState(unattendedCompiled).plan_status, "graph_validated");
  assert.notEqual(unattendedCompiled.hash, legacyHash);
  assert.throws(() => resolveBareApproval("批准", [unattendedBundle]), /do not accept or create plan approval records/);

  for (const invalid of ["UNATTENDED", " unattended", "unattended ", "unknown"]) {
    const bundle = chineseControlBundle(invalid);
    const result = validateBundle(bundle);
    assert(result.errors.some((item) => item.code === "control_mode"), invalid);
  }
});

test("caller description language checks Chinese, mixed text, English, blank, and technical exemptions", () => {
  const chinese = chineseControlBundle();
  assert.equal(validateBundle(chinese).valid, true);

  const mixed = chineseControlBundle();
  mixed.tasks[0].goal = "实现 API 调度控制";
  assert.equal(validateBundle(mixed).valid, true);

  const english = chineseControlBundle();
  english.tasks[0].goal = "Implement scheduling control";
  assert(validateBundle(english).errors.some((item) => item.code === "caller_description_language" && item.path.endsWith(".goal")));

  const blank = chineseControlBundle();
  blank.tasks[0].goal = "   ";
  assert(validateBundle(blank).errors.some((item) => item.code === "caller_description_language" && item.path.endsWith(".goal")));

  const technical = chineseControlBundle();
  technical.tasks[0].authoritative_inputs = ["request://original", "src/core", "npm test", `sha256:${"a".repeat(64)}`, "FEATURE_1"];
  assert.equal(validateBundle(technical).valid, true);
});

test("unattended skips only plan approval while retaining fresh launch, capacity, and Validator contracts", () => {
  const bundle = chineseControlBundle("unattended");
  const compiled = compileBundle(bundle, { requireApproval: true });
  const state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
  assert.deepEqual(markReadyNodes(compiled, state, undefined), ["build"]);
  assert.equal(state.plan_status, "running");
  const receipt = codexLaunchReceipt(compiled, "build", "unattended-worker", null);
  const run = activateNode(compiled, state, undefined, runs, "build", "unattended-worker", { artifacts: [] }, receipt);
  assert.equal(run.launch_context.launch_receipt.context_mode, "fresh");
  assert.equal(compiled.bundle.graphPlan.nodes.filter((node) => node.node_type === "validation").length, 1);

  const capacityOne = chineseControlBundle("unattended");
  capacityOne.graphPlan.capacity = { hard_limit: 15, runtime_limit: 1, permission_limit: 1, effective_capacity: 1 };
  assert(validateBundle(capacityOne).errors.some((item) => item.code === "capacity_one"));
});

test("exact bare approval resolves one immutable awaiting plan and fails closed otherwise", () => {
  const bundle = validBundle();
  const hash = computePlanHash(bundle);
  bundle.graphPlan.plan_hash = hash;
  bundle.approval = { ...approved(bundle, hash), status: "awaiting_user_approval" };
  delete bundle.approval.approved_by;
  delete bundle.approval.approved_at;
  const record = resolveBareApproval("批准", [bundle], { approvedBy: "mobile-user", approvedAt: "2026-08-10T00:00:00Z" });
  assert.equal(record.status, "approved");
  assert.equal(record.plan_id, bundle.graphPlan.plan_id);
  assert.equal(record.plan_version, bundle.graphPlan.plan_version);
  assert.equal(record.plan_hash, hash);
  assert.equal(record.approval_method, "exact-bare-token");
  for (const reply of [" 批准", "批准 ", "同意", "approve", "批准。", ""]) assert.throws(() => resolveBareApproval(reply, [bundle]), /exact token/);
  assert.throws(() => resolveBareApproval("批准", []), /exactly one/);
  assert.throws(() => resolveBareApproval("批准", [bundle, structuredClone(bundle)]), /exactly one/);
  const changed = structuredClone(bundle);
  changed.tasks[0].goal = "Changed after display";
  assert.throws(() => resolveBareApproval("批准", [changed]), /stale or changed/);
  const terminal = structuredClone(bundle);
  terminal.graphPlan.status = "superseded";
  assert.throws(() => resolveBareApproval("批准", [terminal]), /currently awaiting/);
});

test("scheduler rechecks approval and capacity when activating a node", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const state = createExecutionState(compiled);
  const approval = approved(bundle, compiled.hash);
  const registry = { schema_version: "1.1", execution_run_id: state.execution_run_id, coordinator_agent_instance_id: "coordinator", entries: [] };
  assert.deepEqual(markReadyNodes(compiled, state, approval), ["build"]);
  assert.throws(() => activateNode(compiled, state, { ...approval, status: "revoked" }, registry, "build", "worker-1"), /approval/);
  assert.throws(() => activateNode(compiled, state, approval, registry, "build", "worker-1"), /launch receipt/);
  const entry = activateNode(compiled, state, approval, registry, "build", "worker-1", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "worker-1", approval));
  assert.equal(entry.status, "active");
  assert.equal(state.plan_status, "running");

  const constrained = validBundle();
  constrained.graphPlan.capacity.runtime_limit = 1;
  constrained.graphPlan.capacity.permission_limit = 1;
  constrained.graphPlan.capacity.effective_capacity = 1;
  const serialResult = validateBundle(constrained);
  assert(serialResult.errors.some((item) => item.code === "capacity_one"));
});

test("compiler rejects cycles", () => {
  const bundle = validBundle();
  bundle.graphPlan.edges.push({ edge_id: "cycle", kind: "control", from: { node_id: "validate" }, to: { node_id: "build" } });
  const result = validateBundle(bundle);
  assert.equal(result.valid, false);
  assert(result.errors.some((item) => item.code === "cycle"));
});

test("capacity is the strict minimum and hard limit is 15", () => {
  assert.equal(effectiveCapacity({ hard_limit: 15, runtime_limit: 4, permission_limit: 9 }), 4);
  const bundle = validBundle();
  bundle.graphPlan.capacity.effective_capacity = 8;
  const result = validateBundle(bundle);
  assert(result.errors.some((item) => item.code === "capacity"));
});

test("validator brief rejects persuasive or conclusion-bearing fields", () => {
  const bundle = validBundle();
  bundle.tasks[1].validation_brief.expected_conclusion = "The implementation is correct";
  const result = validateBundle(bundle);
  assert(result.errors.some((item) => item.code === "validator_bias"));
});

test("validator handoff purity covers every declared content-source partition", () => {
  const approvedFacts = validBundle();
  assert.equal(validateBundle(approvedFacts).valid, true);

  const unknownField = validBundle();
  unknownField.tasks[1].validation_brief.implementer_note = "raw note";
  assert(validateBundle(unknownField).errors.some((item) => item.code === "validator_bias"));

  const biasedAllowedField = validBundle();
  biasedAllowedField.tasks[1].validation_brief.verification_steps = ["We verified the patch and recommend approval"];
  assert(validateBundle(biasedAllowedField).errors.some((item) => item.code === "validator_bias"));

  const parentHistoryMarker = validBundle();
  parentHistoryMarker.tasks[1].validation_brief.verification_steps = ["parent_history: inherited messages"];
  assert(validateBundle(parentHistoryMarker).errors.some((item) => item.code === "validator_bias"));

  const implementerSummaryMarker = validBundle();
  implementerSummaryMarker.tasks[1].validation_brief.verification_steps = ["Implementer summary: tests passed"];
  assert(validateBundle(implementerSummaryMarker).errors.some((item) => item.code === "validator_bias"));
});

test("Codex launch receipt behavior rejects every inherited-history partition", () => {
  const compiled = compileBundle(validBundle());
  const runtime = validatorRuntime(compiled);
  const base = codexLaunchReceipt(compiled, "validate", "validator-context");
  const makeHandoff = (launchReceipt) => createValidatorHandoff(compiled, "validate", runtime.artifacts, {
    validatorAgentInstanceId: "validator-context", coordinatorAgentInstanceId: "coordinator",
    launchReceipt, approval: approved(compiled.bundle, compiled.hash),
  });
  const accepted = makeHandoff(base);
  assert.equal(accepted.launch_context.launch_receipt.fork_turns, "none");
  assert.equal(accepted.launch_context.launch_receipt.inherited_turn_count, 0);
  assert.equal(accepted.handoff_digest, computeValidatorHandoffDigest(accepted));

  for (const forkTurns of [undefined, "all", "1", "3"]) {
    const receipt = structuredClone(base);
    if (forkTurns === undefined) delete receipt.fork_turns;
    else receipt.fork_turns = forkTurns;
    receipt.inherited_turn_count = forkTurns === "none" ? 0 : 1;
    receipt.receipt_digest = computeValidatorLaunchReceiptDigest(receipt);
    assert.throws(() => makeHandoff(receipt), /fork_turns none, and zero inherited turns/);
  }
});

test("validator agent identity is disjoint across every declared execution-run partition", () => {
  const compiled = compileBundle(validBundle());
  const fresh = validatorRuntime(compiled);
  assert.equal(validateRuntimeRegistries(compiled, fresh.artifacts, fresh.runs).valid, true);

  const coordinatorReuse = validatorRuntime(compiled, { validatorAgent: "coordinator" });
  assert(validateRuntimeRegistries(compiled, coordinatorReuse.artifacts, coordinatorReuse.runs).errors.some((item) => item.code === "validator_independence"));

  const workerReuse = validatorRuntime(compiled, { validatorAgent: "worker-other" });
  workerReuse.runs.entries.splice(1, 0, {
    node_run_id: "build-a2", node_id: "build", attempt: 2, agent_instance_id: "worker-other",
    agent_type_id: "developer", status: "failed", input_artifacts: [], output_artifacts: [], self_checks: [],
  });
  assert(validateRuntimeRegistries(compiled, workerReuse.artifacts, workerReuse.runs).errors.some((item) => item.code === "agent_instance_isolation"));

  const producerReuse = validatorRuntime(compiled, { validatorAgent: "worker-1" });
  producerReuse.runs.entries = [producerReuse.validatorRun];
  assert(validateRuntimeRegistries(compiled, producerReuse.artifacts, producerReuse.runs).errors.some((item) => item.code === "validator_independence" && item.message.includes("also produced")));
});

test("different Nodes and later attempts cannot reuse an Agent instance", () => {
  const bundle = parallelBundle();
  const compiled = compileBundle(bundle);
  const approval = { ...approved(bundle, compiled.hash), approved_capacity: 6 };
  const state = createExecutionState(compiled);
  const runs = {
    schema_version: "1.1", execution_run_id: state.execution_run_id,
    coordinator_agent_instance_id: "coordinator", entries: [],
  };
  const artifacts = { schema_version: "1.1", execution_run_id: state.execution_run_id, artifacts: [] };
  assert.deepEqual(markReadyNodes(compiled, state, approval, artifacts), ["validate-left", "validate-right"]);
  const sharedReceipt = codexLaunchReceipt(compiled, "validate-left", "validator-shared", approval);
  const left = activateNode(compiled, state, approval, runs, "validate-left", "validator-shared", artifacts, sharedReceipt);
  assert.throws(
    () => activateNode(compiled, state, approval, runs, "validate-right", "validator-shared", artifacts, codexLaunchReceipt(compiled, "validate-right", "validator-shared", approval)),
    /different Node/,
  );
  assert.equal(state.nodes["validate-right"].status, "ready");

  const right = {
    node_run_id: "plan-parallel-v1-validate-right-a1", node_id: "validate-right", attempt: 1,
    agent_instance_id: "validator-shared", agent_type_id: "validator", status: "active",
    input_artifacts: [], output_artifacts: [], self_checks: [],
  };
  right.validator_handoff = createValidatorHandoff(compiled, "validate-right", artifacts, {
    validatorAgentInstanceId: right.agent_instance_id,
    coordinatorAgentInstanceId: runs.coordinator_agent_instance_id,
    launchReceipt: codexLaunchReceipt(compiled, "validate-right", right.agent_instance_id, approval),
    approval,
  });
  runs.entries.push(right);
  assert(validateRuntimeRegistries(compiled, artifacts, runs).errors.some((item) => item.code === "agent_instance_isolation"));

  runs.entries.pop();
  left.status = "failed";
  const retry = structuredClone(left);
  retry.node_run_id = "plan-parallel-v1-validate-left-a2";
  retry.attempt = 2;
  retry.status = "active";
  runs.entries.push(retry);
  assert(validateRuntimeRegistries(compiled, artifacts, runs).errors.some((item) => item.code === "agent_instance_reuse"));
  const reuseApproval = { ...approval, approved_agent_instance_reuse_exceptions: [{ node_id: "validate-left", from_attempt: 1, to_attempt: 2, agent_instance_id: "validator-shared", reason: "legacy exception is no longer effective" }] };
  assert(validateRuntimeRegistries(compiled, artifacts, runs, reuseApproval).errors.some((item) => item.code === "agent_instance_reuse"));
});

test("validator activation constructs its handoff before mutating execution state", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const state = createExecutionState(compiled);
  state.nodes.build.status = "accepted";
  const runtime = validatorRuntime(compiled);
  const registry = { schema_version: "1.1", execution_run_id: state.execution_run_id, coordinator_agent_instance_id: "coordinator", entries: [runtime.runs.entries[0]] };
  const approval = approved(bundle, compiled.hash);
  const receipt = codexLaunchReceipt(compiled, "validate", "validator-1", approval);
  assert.deepEqual(markReadyNodes(compiled, state, approval, runtime.artifacts), ["validate"]);
  assert.throws(() => activateNode(compiled, state, approval, registry, "validate", "worker-1", runtime.artifacts, codexLaunchReceipt(compiled, "validate", "worker-1", approval)), /distinct/);
  assert.equal(state.nodes.validate.status, "ready");
  registry.entries = [];
  assert.throws(() => activateNode(compiled, state, approval, registry, "validate", "worker-1", runtime.artifacts, codexLaunchReceipt(compiled, "validate", "worker-1", approval)), /artifact producer/);
  assert.equal(state.nodes.validate.status, "ready");
  registry.entries = [runtime.runs.entries[0]];
  runtime.artifacts.artifacts[0].status = "stale";
  assert.throws(() => activateNode(compiled, state, approval, registry, "validate", "validator-1", runtime.artifacts, receipt), /accepted artifact/);
  assert.equal(state.nodes.validate.status, "ready");
  runtime.artifacts.artifacts[0].status = "accepted";
  const entry = activateNode(compiled, state, approval, registry, "validate", "validator-1", runtime.artifacts, receipt);
  assert.equal(entry.validator_handoff.context_mode, "fresh");
  assert.deepEqual(entry.input_artifacts, entry.validator_handoff.artifact_bindings);
});

test("validator handoff binds every declared exact artifact identity partition", () => {
  const compiled = compileBundle(validBundle());
  const exact = validatorRuntime(compiled);
  assert.equal(validateRuntimeRegistries(compiled, exact.artifacts, exact.runs).valid, true);

  const missingVersion = validatorRuntime(compiled);
  delete missingVersion.validatorRun.validator_handoff.artifact_bindings[0].artifact_version;
  missingVersion.validatorRun.validator_handoff.handoff_digest = computeValidatorHandoffDigest(missingVersion.validatorRun.validator_handoff);
  assert(validateRuntimeRegistries(compiled, missingVersion.artifacts, missingVersion.runs).errors.some((item) => item.code === "validator_handoff"));

  const wrongVersion = validatorRuntime(compiled);
  wrongVersion.validatorRun.validator_handoff.artifact_bindings[0].artifact_version = 2;
  wrongVersion.validatorRun.validator_handoff.handoff_digest = computeValidatorHandoffDigest(wrongVersion.validatorRun.validator_handoff);
  assert(validateRuntimeRegistries(compiled, wrongVersion.artifacts, wrongVersion.runs).errors.some((item) => item.code === "validator_handoff"));

  const wrongDigest = validatorRuntime(compiled);
  wrongDigest.validatorRun.validator_handoff.artifact_bindings[0].digest = `sha256:${"b".repeat(64)}`;
  wrongDigest.validatorRun.validator_handoff.handoff_digest = computeValidatorHandoffDigest(wrongDigest.validatorRun.validator_handoff);
  assert(validateRuntimeRegistries(compiled, wrongDigest.artifacts, wrongDigest.runs).errors.some((item) => item.code === "validator_handoff"));

  const stale = validatorRuntime(compiled, { artifactStatus: "stale" });
  assert.throws(() => createValidatorHandoff(compiled, "validate", stale.artifacts, { validatorAgentInstanceId: "validator-1", coordinatorAgentInstanceId: "coordinator", launchReceipt: codexLaunchReceipt(compiled, "validate", "validator-1"), approval: approved(compiled.bundle, compiled.hash) }), /exactly one accepted artifact/);
});

test("historical Validator runs retain exact stale or rejected Artifact handoffs across retries", () => {
  const compiled = compileBundle(validBundle());
  for (const [runStatus, artifactStatus] of [["stale", "stale"], ["failed", "rejected"], ["failed", "accepted"], ["cancelled", "stale"]]) {
    const historical = validatorRuntime(compiled);
    historical.validatorRun.status = runStatus;
    historical.artifacts.artifacts[0].status = artifactStatus;
    assert.equal(validateRuntimeRegistries(compiled, historical.artifacts, historical.runs).valid, true);
  }

  const retried = validatorRuntime(compiled);
  retried.validatorRun.status = "stale";
  retried.artifacts.artifacts[0].status = "stale";
  const retryWorker = {
    node_run_id: "build-a2", node_id: "build", attempt: 2, agent_instance_id: "worker-2",
    agent_type_id: "developer", status: "accepted", input_artifacts: [], output_artifacts: ["build-artifact-v2"], self_checks: [],
  };
  retryWorker.agent_handoff = createAgentHandoff(compiled, "build", retried.artifacts, {
    agentInstanceId: retryWorker.agent_instance_id, coordinatorAgentInstanceId: "coordinator",
    launchReceipt: codexLaunchReceipt(compiled, "build", retryWorker.agent_instance_id), approval: approved(compiled.bundle, compiled.hash),
  });
  retryWorker.launch_context = structuredClone(retryWorker.agent_handoff.launch_context);
  retried.runs.entries.push(retryWorker);
  retried.artifacts.artifacts.push({
    artifact_id: "build-artifact-v2", artifact_contract_id: "build-result", artifact_version: 2,
    status: "accepted", producer: { node_id: "build", node_run_id: "build-a2", attempt: 2, agent_instance_id: "worker-2" },
    digest: `sha256:${"c".repeat(64)}`, created_at: "2026-01-02T00:00:00Z",
  });
  assert.equal(validateRuntimeRegistries(compiled, retried.artifacts, retried.runs).valid, true);
  assert.equal(retried.validatorRun.validator_handoff.artifact_bindings[0].artifact_id, "build-artifact-v1");
});

test("current Validator runs still require accepted Artifacts and historical bindings remain exact", () => {
  const compiled = compileBundle(validBundle());
  for (const runStatus of ["active", "submitted", "accepted"]) {
    const current = validatorRuntime(compiled);
    current.validatorRun.status = runStatus;
    current.artifacts.artifacts[0].status = "stale";
    assert(validateRuntimeRegistries(compiled, current.artifacts, current.runs).errors.some((item) =>
      item.code === "artifact_binding" && item.message.includes("exactly one accepted artifact")
    ));
  }

  for (const mutate of [
    (binding) => { binding.artifact_id = "build-artifact-v2"; },
    (binding) => { binding.artifact_version = 2; },
    (binding) => { binding.digest = `sha256:${"b".repeat(64)}`; },
  ]) {
    const historical = validatorRuntime(compiled);
    historical.validatorRun.status = "stale";
    historical.artifacts.artifacts[0].status = "stale";
    mutate(historical.validatorRun.validator_handoff.artifact_bindings[0]);
    historical.validatorRun.validator_handoff.handoff_digest = computeValidatorHandoffDigest(historical.validatorRun.validator_handoff);
    historical.validatorRun.input_artifacts = structuredClone(historical.validatorRun.validator_handoff.artifact_bindings);
    assert(validateRuntimeRegistries(compiled, historical.artifacts, historical.runs).errors.some((item) =>
      item.code === "artifact_binding" && item.message.includes("matching preserved artifact")
    ));
  }
});

test("canonical validator handoff digest covers every determinism partition", () => {
  const compiled = compileBundle(validBundle());
  const runtime = validatorRuntime(compiled);
  const launchReceipt = codexLaunchReceipt(compiled, "validate", "validator-1");
  const first = createValidatorHandoff(compiled, "validate", runtime.artifacts, { validatorAgentInstanceId: "validator-1", coordinatorAgentInstanceId: "coordinator", launchReceipt, approval: approved(compiled.bundle, compiled.hash) });
  const repeat = createValidatorHandoff(compiled, "validate", runtime.artifacts, { coordinatorAgentInstanceId: "coordinator", validatorAgentInstanceId: "validator-1", launchReceipt, approval: approved(compiled.bundle, compiled.hash) });
  assert.equal(first.handoff_digest, repeat.handoff_digest);
  const reordered = Object.fromEntries(Object.entries(first).reverse());
  assert.equal(computeValidatorHandoffDigest(reordered), first.handoff_digest);
  const changed = structuredClone(first);
  changed.verification_steps = ["Run an independently selected changed check"];
  assert.notEqual(computeValidatorHandoffDigest(changed), first.handoff_digest);
});

test("validator brief requires reproducible boundary coverage", () => {
  const missing = validBundle();
  delete missing.tasks[1].validation_brief.boundary_checks;
  assert(validateBundle(missing).errors.some((item) => item.code === "required" && item.path.endsWith("boundary_checks")));

  const empty = validBundle();
  empty.tasks[1].validation_brief.boundary_checks = [];
  assert(validateBundle(empty).errors.some((item) => item.code === "boundary_coverage"));

  const invalid = validBundle();
  invalid.tasks[1].validation_brief.boundary_checks = [{ id: "edge", category: "conclusion", dimension_ref: "build:result-boundaries", partitions: [], minimum_cases: 0, invariant: "The result is correct", verification_steps: [] }];
  const result = validateBundle(invalid);
  assert(result.errors.some((item) => item.code === "enum"));
  assert(result.errors.some((item) => item.path.endsWith("verification_steps")));
});

test("compiler requires validator checks to cover declared partitions and case counts", () => {
  const missingPartition = validBundle();
  missingPartition.tasks[1].validation_brief.boundary_checks[0].partitions = ["valid-boundary"];
  missingPartition.tasks[1].validation_brief.boundary_checks[0].minimum_cases = 1;
  assert(validateBundle(missingPartition).errors.some((item) => item.code === "validator_coverage"));

  const weakPrecision = validBundle();
  weakPrecision.tasks[0].boundary_dimensions[0] = {
    id: "timestamp-precision", category: "precision", subject: "timestamp ordering precision",
    partitions: ["whole-second", "millisecond", "sub-millisecond", "adjacent-representable"], minimum_cases: 4, sampling: "representative",
  };
  weakPrecision.tasks[1].validation_brief.boundary_checks[0] = {
    id: "TIMESTAMP-PRECISION", category: "precision", dimension_ref: "build:timestamp-precision",
    partitions: ["whole-second", "millisecond", "sub-millisecond", "adjacent-representable"], minimum_cases: 4,
    invariant: "Timestamp ordering preserves every declared precision partition", verification_steps: ["Generate independent adjacent values for each partition"],
  };
  assert(validateBundle(weakPrecision).errors.some((item) => item.code === "boundary_coverage" && item.path.endsWith("sampling")));
  weakPrecision.tasks[0].boundary_dimensions[0].sampling = "adjacent-pair";
  assert.equal(validateBundle(weakPrecision).valid, true);
});

test("execution profiles enforce lightweight trimming and high-risk assurance", () => {
  const lightweight = validBundle();
  lightweight.graphPlan.execution_profile = { mode: "lightweight", risk_level: "low", integration_strategy: "inline", evidence_strategy: "combined" };
  lightweight.graphPlan.execution_profile.selection_basis = { selected_by: "model", task_size: "small", non_validation_node_count: 1, trust_boundary_count: 1, risk_assessment: "stable", genuine_fan_in: false, independent_integration_failure_domain: false };
  for (const task of lightweight.tasks) {
    task.self_validation.lint_gate.evidence_contract_ref = task.self_validation.test_gate.evidence_contract_ref;
    task.outputs = task.outputs.filter((output) => !output.artifact_contract_ref.endsWith("-lint"));
    const node = lightweight.graphPlan.nodes.find((item) => item.node_id === task.node_id);
    node.output_ports = node.output_ports.filter((port) => port !== "lint");
  }
  lightweight.artifactCatalog.artifacts = lightweight.artifactCatalog.artifacts.filter((item) => !item.artifact_contract_id.endsWith("-lint"));
  assert.equal(validateBundle(lightweight).valid, true);
  assert.equal(compileBundle(lightweight).summary.planned_artifact_count, 4);

  const highRisk = validBundle();
  highRisk.graphPlan.execution_profile.risk_level = "high";
  const result = validateBundle(highRisk);
  assert(result.errors.some((item) => item.code === "profile" && item.message.includes("assurance")));
  assert(result.errors.some((item) => item.code === "profile" && item.message.includes("two independent")));
});

test("profile selection is model-owned, factual, and ambiguity escalates to assurance", () => {
  const userSelected = validBundle();
  userSelected.graphPlan.execution_profile.selection_basis.selected_by = "user";
  assert(validateBundle(userSelected).errors.some((item) => item.code === "profile_selection" && item.message.includes("model-owned")));

  const staleCount = validBundle();
  staleCount.graphPlan.execution_profile.selection_basis.non_validation_node_count = 99;
  assert(validateBundle(staleCount).errors.some((item) => item.code === "profile_selection" && item.message.includes("factual")));

  const ambiguous = validBundle();
  ambiguous.graphPlan.execution_profile.selection_basis.risk_assessment = "ambiguous-or-changing";
  assert(validateBundle(ambiguous).errors.some((item) => item.code === "profile" && item.message.includes("assurance")));

  const missingValidator = validBundle();
  missingValidator.graphPlan.nodes = missingValidator.graphPlan.nodes.filter((node) => node.node_type !== "validation");
  missingValidator.tasks = missingValidator.tasks.filter((task) => task.agent_type_id !== "validator");
  missingValidator.agentTypes.agent_types = missingValidator.agentTypes.agent_types.filter((type) => !type.validator);
  missingValidator.graphPlan.edges = [];
  missingValidator.graphPlan.terminal_outputs = ["build-result"];
  missingValidator.artifactCatalog.artifacts = missingValidator.artifactCatalog.artifacts.filter((item) => item.producer.node_id === "build");
  missingValidator.artifactCatalog.artifacts.find((item) => item.artifact_contract_id === "build-result").consumers = [];
  assert(validateBundle(missingValidator).errors.some((item) => item.message.includes("validator")));
});

test("accepted validator runs require factual generated cases for every partition", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const runtime = validatorRuntime(compiled);
  const baseRun = runtime.validatorRun;
  baseRun.status = "accepted";
  let result = validateRuntimeRegistries(compiled, runtime.artifacts, runtime.runs);
  assert(result.errors.some((item) => item.code === "validation_evidence"));

  baseRun.coverage_gaps = [];
  baseRun.validation_observations = [{
    boundary_check_id: "BOUNDARY-1", dimension_ref: "build:result-boundaries", cases: [
      { case_id: "case-valid", partition: "valid-boundary", generated_input_or_fixture_ref: "fixture://valid", expected_fact: "accepted", observed_fact: "accepted", status: "passed", evidence_ref: "evidence://valid" },
      { case_id: "case-invalid", partition: "invalid-neighbor", generated_input_or_fixture_ref: "fixture://invalid", expected_fact: "rejected", observed_fact: "rejected", status: "passed", evidence_ref: "evidence://invalid" },
    ],
  }];
  result = validateRuntimeRegistries(compiled, runtime.artifacts, runtime.runs);
  assert.equal(result.valid, true);
  baseRun.coverage_gaps = ["invalid-neighbor behavior could not be observed"];
  assert(validateRuntimeRegistries(compiled, runtime.artifacts, runtime.runs).errors.some((item) => item.path.endsWith("coverage_gaps")));
  baseRun.coverage_gaps = [];
  baseRun.validation_observations[0].cases[1].status = "failed";
  assert(validateRuntimeRegistries(compiled, runtime.artifacts, runtime.runs).errors.some((item) => item.message.includes("every generated case")));
});

test("every node requires test and lint gates with evidence", () => {
  const bundle = validBundle();
  delete bundle.tasks[0].self_validation.lint_gate;
  const result = validateBundle(bundle);
  assert(result.errors.some((item) => item.path.endsWith("lint_gate")));

  const equivalent = validBundle();
  equivalent.tasks[0].self_validation.lint_gate = { mode: "equivalent", reason: "No source syntax exists", steps: ["Validate JSON schema"], pass_condition: "schema valid", evidence_contract_ref: "build-lint" };
  assert.equal(validateBundle(equivalent).valid, true);
});

test("equivalent validation and external effects require exact approval scope", () => {
  const bundle = validBundle();
  bundle.tasks[0].self_validation.lint_gate = { mode: "equivalent", reason: "No source syntax exists", steps: ["Validate JSON schema"], pass_condition: "schema valid", evidence_contract_ref: "build-lint" };
  bundle.tasks[0].allowed_external_effects = ["github:branch-write"];
  bundle.approval = approved(bundle);
  let result = validateBundle(bundle, { requireApproval: true });
  assert(result.errors.some((item) => item.code === "approval_scope"));
  bundle.approval.approved_external_effects = ["github:branch-write"];
  bundle.approval.approved_validation_exceptions = [{ task_id: "build", gate: "lint_gate", reason: "No source syntax exists" }];
  result = validateBundle(bundle, { requireApproval: true });
  assert.equal(result.valid, true);
});

test("accepted upstream artifact releases downstream node", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const state = createExecutionState(compiled);
  state.nodes.build.status = "accepted";
  const registry = { artifacts: [{ artifact_contract_id: "build-result", status: "accepted" }] };
  assert.deepEqual(readyNodeIds(compiled, state, approved(bundle, compiled.hash), registry), ["validate"]);
  registry.artifacts[0].status = "submitted";
  assert.deepEqual(readyNodeIds(compiled, state, approved(bundle, compiled.hash), registry), []);
});

test("runtime registry enforces active-agent capacity including coordinator", () => {
  const bundle = validBundle();
  bundle.graphPlan.capacity.runtime_limit = 2;
  bundle.graphPlan.capacity.permission_limit = 2;
  bundle.graphPlan.capacity.effective_capacity = 2;
  const compiled = compileBundle(bundle);
  const registry = { artifacts: [] };
  const runs = { entries: [
    { node_run_id: "run-1", status: "active", agent_instance_id: "worker-1" },
    { node_run_id: "run-2", status: "active", agent_instance_id: "worker-2" },
  ] };
  const result = validateRuntimeRegistries(compiled, registry, runs);
  assert.equal(result.valid, false);
  assert(result.errors.some((item) => item.code === "capacity"));
});

test("node submission requires passed test/lint evidence and all outputs", () => {
  const bundle = validBundle();
  const task = bundle.tasks[0];
  const nodeRun = {
    node_run_id: "build-attempt-1",
    self_checks: [
      { gate: "test_gate", status: "passed", evidence_ref: "build-test-v1" },
      { gate: "lint_gate", status: "passed", evidence_ref: "build-lint-v1" },
    ],
  };
  const artifacts = { artifacts: task.outputs.map((output, index) => ({ artifact_contract_id: output.artifact_contract_ref, producer: { node_run_id: nodeRun.node_run_id }, status: index ? "accepted" : "submitted" })) };
  assert.doesNotThrow(() => assertNodeSubmission(task, nodeRun, artifacts));
  nodeRun.self_checks[1].status = "failed";
  assert.throws(() => assertNodeSubmission(task, nodeRun, artifacts), /lint_gate/);
});

test("state engine rejects illegal transitions and stales transitive descendants", () => {
  assert.doesNotThrow(() => assertPlanTransition("draft", "graph_validated"));
  assert.throws(() => assertPlanTransition("draft", "running"), /illegal plan transition/);
  assert.doesNotThrow(() => assertNodeTransition("active", "submitted"));
  assert.throws(() => assertNodeTransition("blocked", "accepted"), /illegal node transition/);
  const compiled = compileBundle(validBundle());
  const state = createExecutionState(compiled);
  state.nodes.validate.status = "accepted";
  assert.deepEqual(staleDescendants(compiled, state, "build"), ["validate"]);
  assert.equal(state.nodes.validate.status, "stale");
});

test("an artifact contract change invalidates all transitive consumer nodes", () => {
  const compiled = {
    bundle: { artifactCatalog: { artifacts: [{ artifact_contract_id: "source-result", producer: { node_id: "source" } }] } },
    topology: { outgoing: new Map([["source", ["left", "right"]], ["left", ["join"]], ["right", ["join"]], ["join", []], ["unrelated", []]]) },
  };
  const state = { nodes: Object.fromEntries(["source", "left", "right", "join", "unrelated"].map((id) => [id, { status: "accepted", attempt: 1 }])) };
  assert.deepEqual(invalidateArtifactDescendants(compiled, state, "source-result"), ["left", "right", "join"]);
  assert.equal(state.nodes.left.status,"stale");
  assert.equal(state.nodes.right.status,"stale");
  assert.equal(state.nodes.join.status,"stale");
  assert.equal(state.nodes.unrelated.status,"accepted");
  assert.throws(() => invalidateArtifactDescendants(compiled, state, "missing"), /unknown artifact contract/);
});

test("Agent Types are stateless templates and cannot carry conversation state", () => {
  const bundle = validBundle();
  bundle.agentTypes.agent_types[0].conversation_history = ["parent turn"];
  assert(validateBundle(bundle).errors.some((item) => item.code === "agent_type_template"));
});

test("Node Run schema requires launch evidence and exactly one role-appropriate handoff", async () => {
  const schema = JSON.parse(await readFile(new URL("../skills/orchestrate-parallel-work/assets/schemas/node-run-registry.schema.json", import.meta.url), "utf8"));
  const entry = schema.properties.entries.items;
  assert(entry.required.includes("launch_context"));
  assert.deepEqual(entry.oneOf, [
    { required: ["agent_handoff"], not: { required: ["validator_handoff"] } },
    { required: ["validator_handoff"], not: { required: ["agent_handoff"] } },
  ]);
});

test("work, integration, and validation launches all require exact zero-history host receipts", () => {
  for (const nodeType of ["work", "integration", "validation"]) {
    const bundle = validBundle();
    const nodeId = nodeType === "validation" ? "validate" : "build";
    bundle.graphPlan.nodes.find((item) => item.node_id === nodeId).node_type = nodeType;
    if (nodeType === "integration") {
      bundle.graphPlan.execution_profile.integration_strategy = "dedicated";
      bundle.graphPlan.execution_profile.selection_basis.independent_integration_failure_domain = true;
    }
    const compiled = compileBundle(bundle);
    const approval = approved(bundle, compiled.hash);
    const artifacts = nodeType === "validation" ? validatorRuntime(compiled).artifacts : { artifacts: [] };
    const envelope = createAgentLaunchEnvelope(compiled, nodeId, { agentInstanceId: `${nodeType}-agent`, approval });
    assert.equal(envelope.context_mode, "fresh");
    assert.equal(envelope.fork_turns, "none");
    assert.equal(envelope.inherited_turn_count, 0);
    const receipt = codexLaunchReceipt(compiled, nodeId, `${nodeType}-agent`, approval);
    const makeHandoff = (launchReceipt) => nodeType === "validation"
      ? createValidatorHandoff(compiled, nodeId, artifacts, { validatorAgentInstanceId: `${nodeType}-agent`, coordinatorAgentInstanceId: "coordinator", launchReceipt, approval })
      : createAgentHandoff(compiled, nodeId, artifacts, { agentInstanceId: `${nodeType}-agent`, coordinatorAgentInstanceId: "coordinator", launchReceipt, approval });
    assert.doesNotThrow(() => makeHandoff(receipt));
    for (const mutation of [
      (value) => { delete value.fork_turns; },
      (value) => { value.fork_turns = "all"; value.inherited_turn_count = 1; },
      (value) => { value.fork_turns = "2"; value.inherited_turn_count = 2; },
      (value) => { value.inherited_turn_count = 1; },
      (value) => { value.launch_envelope_digest = TEST_DIGEST; },
    ]) {
      const invalid = structuredClone(receipt);
      mutation(invalid);
      invalid.receipt_digest = computeAgentLaunchReceiptDigest(invalid);
      assert.throws(() => makeHandoff(invalid));
    }
    assert.throws(() => makeHandoff(undefined), /actual host launch/);
  }
});

test("all Node identities are unique across roles and history; retries are fresh by default", () => {
  const bundle = hybridBundle();
  const compiled = compileBundle(bundle);
  const approval = approved(bundle, compiled.hash);
  const state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
  markReadyNodes(compiled, state, approval);
  const first = activateNode(compiled, state, approval, runs, "build", "agent-one", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "agent-one", approval));
  assert.throws(() => activateNode(compiled, state, approval, runs, "docs", "agent-one", { artifacts: [] }, codexLaunchReceipt(compiled, "docs", "agent-one", approval)), /different Node/);
  first.status = "failed";
  state.nodes.build.status = "ready";
  assert.throws(() => activateNode(compiled, state, approval, runs, "build", "agent-one", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "agent-one", approval)), /fresh/);
  const retry = activateNode(compiled, state, approval, runs, "build", "agent-two", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "agent-two", approval));
  assert.equal(retry.attempt, 2);
  retry.status = "failed";
  state.nodes.build.status = "ready";
  const exceptionApproval = { ...approval, approved_agent_instance_reuse_exceptions: [{ node_id: "build", from_attempt: 2, to_attempt: 3, agent_instance_id: "agent-two", reason: "approved narrow diagnostic continuity" }] };
  assert.throws(() => activateNode(compiled, state, exceptionApproval, runs, "build", "agent-two", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "agent-two", exceptionApproval)), /fresh/);
});

test("bounded equivalent failures pause descendants and audited continue resumes with a fresh attempt", () => {
  const bundle = validBundle();
  bundle.graphPlan.nodes[0].retry_policy = { max_attempts: 3, consecutive_equivalent_failure_limit: 2 };
  const compiled = compileBundle(bundle), approval = approved(bundle, compiled.hash), state = createExecutionState(compiled);
  const runs = { schema_version: "1.1", execution_run_id: state.execution_run_id, coordinator_agent_instance_id: "coordinator", entries: [], intervention_records: [] };
  const artifacts = { schema_version: "1.1", execution_run_id: state.execution_run_id, artifacts: [{ artifact_id: "old-build-v1", artifact_contract_id: "build-result", artifact_version: 1, status: "submitted", producer: { node_id: "build", node_run_id: "historical", attempt: 1, agent_instance_id: "historical-agent" }, digest: TEST_DIGEST }] };
  markReadyNodes(compiled, state, approval, artifacts, runs);
  activateNode(compiled, state, approval, runs, "build", "agent-retry-1", artifacts, codexLaunchReceipt(compiled, "build", "agent-retry-1", approval));
  const first = recordNodeFailure(compiled, state, runs, artifacts, "build", { category: "retryable", code: "timeout", step: "gate", reason: "token=secret service timed out" });
  assert.equal(first.decision, "automatic-retry");
  assert.equal(first.next_attempt, 2);
  assert(!first.reason.includes("secret"));
  activateNode(compiled, state, approval, runs, "build", "agent-retry-2", artifacts, codexLaunchReceipt(compiled, "build", "agent-retry-2", approval));
  const stopped = recordNodeFailure(compiled, state, runs, artifacts, "build", { category: "retryable", code: "timeout", step: "gate", reason: "token=different service timed out" });
  assert.equal(stopped.decision_reason, "equivalent-failure-threshold-reached");
  assert.equal(state.plan_status, "user_intervention_required");
  assert.equal(state.nodes.validate.status, "paused");
  assert.deepEqual(readyNodeIds(compiled, state, approval, artifacts, runs), []);
  assert.match(stopped.notice.message, /Node build needs user intervention after 2 attempt\(s\)/);
  assert.deepEqual(stopped.notice.preserved_artifacts, ["old-build-v1"]);
  const record = applyInterventionAction(compiled, state, runs, approval, "build", { action: "continue", actor: "user", recorded_at: "2026-08-10T00:00:00Z", blocking_condition_changed: "service health restored" });
  assert.equal(record.next_attempt, 3);
  assert.equal(state.nodes.build.status, "ready");
  assert.equal(state.nodes.validate.status, "blocked");
  assert.throws(() => activateNode(compiled, state, approval, runs, "build", "agent-retry-2", artifacts, codexLaunchReceipt(compiled, "build", "agent-retry-2", approval)), /fresh/);
  const resumed = activateNode(compiled, state, approval, runs, "build", "agent-retry-3", artifacts, codexLaunchReceipt(compiled, "build", "agent-retry-3", approval));
  assert.equal(resumed.attempt, 3);
  assert.equal(resumed.launch_context.launch_receipt.inherited_turn_count, 0);
});

test("failure partitions, retry policy boundaries, and intervention actions fail closed", () => {
  assert.equal(classifyFailure({ code: "timeout" }), "retryable");
  assert.equal(classifyFailure({ code: "permission" }), "non-retryable");
  assert.equal(classifyFailure({ code: "external_state" }), "user-action-required");
  assert.equal(classifyFailure({ code: "mystery" }), "user-action-required");
  assert.equal(classifyFailure({ category: "maybe", code: "timeout" }), "user-action-required");
  assert.equal(failureFingerprint({ code: "timeout", reason: "password=one failed" }), failureFingerprint({ code: "timeout", reason: "password=two failed" }));
  const invalid = validBundle(); invalid.graphPlan.nodes[0].retry_policy = { max_attempts: 0, consecutive_equivalent_failure_limit: 1 };
  assert(validateBundle(invalid).errors.some((item) => item.code === "retry_policy"));
  const bundle = validBundle(), compiled = compileBundle(bundle), approval = approved(bundle, compiled.hash), state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [], intervention_records: [] };
  markReadyNodes(compiled, state, approval);
  activateNode(compiled, state, approval, runs, "build", "agent-blocked", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "agent-blocked", approval));
  const stopped = recordNodeFailure(compiled, state, runs, { artifacts: [] }, "build", { category: "non-retryable", code: "permission", reason: "permission denied" });
  assert.equal(stopped.decision_reason, "non-retryable");
  assert.throws(() => applyInterventionAction(compiled, state, runs, approval, "build", { action: "maybe", actor: "user", recorded_at: "2026-08-10T00:00:00Z" }), /exactly one/);
  assert.throws(() => applyInterventionAction(compiled, state, runs, approval, "build", { action: "continue", actor: "user", recorded_at: "2026-08-10T00:00:00Z", changes_plan: true, blocking_condition_changed: "contract changed" }), /new Plan version/);
  const corrective = applyInterventionAction(compiled, state, runs, approval, "build", { action: "corrective-input", actor: "user", recorded_at: "2026-08-10T00:01:00Z", corrective_input_ref: "input://credential-refresh" });
  assert.equal(corrective.action, "corrective-input");
  assert.equal(state.plan_status, "user_intervention_required");
});

test("recorded external-state failures require user action while genuinely unknown failures remain unknown", () => {
  const record = (failure, agentInstanceId) => {
    const bundle = validBundle();
    const compiled = compileBundle(bundle);
    const approval = approved(bundle, compiled.hash);
    const state = createExecutionState(compiled);
    const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
    markReadyNodes(compiled, state, approval);
    activateNode(compiled, state, approval, runs, "build", agentInstanceId, { artifacts: [] }, codexLaunchReceipt(compiled, "build", agentInstanceId, approval));
    return { result: recordNodeFailure(compiled, state, runs, { artifacts: [] }, "build", failure), state };
  };

  const external = record({ code: "external_state", reason: "waiting for an external change" }, "external-state-agent");
  assert.equal(external.result.decision_reason, "user-action-required");
  assert.equal(external.state.intervention.reason, "user-action-required");

  const unknown = record({ code: "mystery", reason: "unclassified failure" }, "unknown-failure-agent");
  assert.equal(unknown.result.decision_reason, "unknown-failure");
  assert.equal(unknown.state.intervention.reason, "unknown-failure");
});

test("recordNodeFailure reports only mixed-state descendants actually transitioned to paused", () => {
  const bundle = validBundle();
  const compiled = compileBundle(bundle);
  const approval = approved(bundle, compiled.hash);
  const state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
  compiled.topology.outgoing = new Map([
    ["build", ["validate", "stale-child", "accepted-child", "integrated-child", "skipped-child", "cancelled-child", "already-paused-child"]],
  ]);
  Object.assign(state.nodes, {
    "stale-child": { status: "stale", attempt: 1 },
    "accepted-child": { status: "accepted", attempt: 1 },
    "integrated-child": { status: "integrated", attempt: 1 },
    "skipped-child": { status: "skipped", attempt: 0 },
    "cancelled-child": { status: "cancelled", attempt: 0 },
    "already-paused-child": { status: "paused", attempt: 0, paused_by: "other-node", status_before_pause: "blocked" },
  });
  markReadyNodes(compiled, state, approval);
  activateNode(compiled, state, approval, runs, "build", "mixed-descendants-agent", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "mixed-descendants-agent", approval));

  const stopped = recordNodeFailure(compiled, state, runs, { artifacts: [] }, "build", { category: "non-retryable", code: "permission", reason: "permission denied" });
  assert.deepEqual(stopped.notice.paused_descendants, ["validate", "stale-child"]);
  assert.deepEqual(state.intervention.paused_descendants, ["validate", "stale-child"]);
  assert.equal(state.nodes.validate.status, "paused");
  assert.equal(state.nodes["stale-child"].status, "paused");
  for (const status of ["accepted", "integrated", "skipped", "cancelled"]) {
    assert.equal(state.nodes[`${status}-child`].status, status);
  }
  assert.equal(state.nodes["already-paused-child"].paused_by, "other-node");
});

test("failure reasons redact complete authorization credentials and discard private stack frames", () => {
  const adversarial = "authorization: Bearer live-token.abc_123\nError: denied\n at run (/Users/alice/private/service.mjs:42:7)";
  const reason = redactFailureReason(adversarial);
  assert.equal(reason, "authorization=[REDACTED] Error: denied");
  assert(!reason.includes("live-token"));
  assert(!reason.includes("/Users/alice"));
  assert(!reason.includes("at run"));

  const notice = formatInterventionNotice({
    node_id: "build",
    attempts: 1,
    category: "non-retryable",
    reason: adversarial,
    paused_descendants: [],
    preserved_artifacts: [],
  });
  assert.match(notice, /Reason: authorization=\[REDACTED\] Error: denied\./);
  assert(!notice.includes("live-token"));
  assert(!notice.includes("/Users/alice"));
});

test("failure redaction handles authorization and stack-path variants independently", () => {
  const cases = [
    {
      input: "Authorization=Bearer another-secret==\r\nError: forbidden\r\n    at async execute (C:\\Users\\alice\\project\\runner.mjs:8:3)",
      fact: "Error: forbidden",
      forbidden: ["another-secret", "C:\\Users", "at async execute"],
    },
    {
      input: "proxy-authorization: Basic dXNlcjpwYXNz\nRequest rejected\nhandler@file:///home/alice/app.js:9:2",
      fact: "Request rejected",
      forbidden: ["dXNlcjpwYXNz", "/home/alice", "handler@"],
    },
    {
      input: "Bearer eyJhbGciOi.test.signature failed while reading /private/var/service/config.json",
      fact: "failed while reading [REDACTED_PATH]",
      forbidden: ["eyJhbGciOi", "/private/var"],
    },
  ];
  for (const { input, fact, forbidden } of cases) {
    const redacted = redactFailureReason(input);
    assert(redacted.includes(fact));
    for (const secret of forbidden) assert(!redacted.includes(secret));
  }
});

test("maximum attempt limit intervenes even when the equivalent fingerprint counter resets", () => {
  const bundle=validBundle(); bundle.graphPlan.nodes[0].retry_policy={max_attempts:2,consecutive_equivalent_failure_limit:2};
  const compiled=compileBundle(bundle),approval=approved(bundle,compiled.hash),state=createExecutionState(compiled),runs={coordinator_agent_instance_id:"coordinator",entries:[]};
  markReadyNodes(compiled,state,approval);
  activateNode(compiled,state,approval,runs,"build","max-agent-1",{artifacts:[]},codexLaunchReceipt(compiled,"build","max-agent-1",approval));
  assert.equal(recordNodeFailure(compiled,state,runs,{artifacts:[]},"build",{category:"retryable",code:"timeout",reason:"first endpoint"}).decision,"automatic-retry");
  activateNode(compiled,state,approval,runs,"build","max-agent-2",{artifacts:[]},codexLaunchReceipt(compiled,"build","max-agent-2",approval));
  const stopped=recordNodeFailure(compiled,state,runs,{artifacts:[]},"build",{category:"retryable",code:"timeout",reason:"different endpoint"});
  assert.equal(stopped.consecutive_equivalent_failures,1);
  assert.equal(stopped.decision_reason,"maximum-attempts-exhausted");
});

test("Agent Type max_instances counts active distinct instances and ignores terminal runs", () => {
  const bundle = hybridBundle();
  bundle.agentTypes.agent_types.find((item) => item.agent_type_id === "developer").max_instances = 1;
  const compiled = compileBundle(bundle);
  assert.equal(compiled.summary.estimated_peak_agents, 2);
  const approval = approved(bundle, compiled.hash);
  const state = createExecutionState(compiled);
  const runs = { coordinator_agent_instance_id: "coordinator", entries: [] };
  markReadyNodes(compiled, state, approval);
  const build = activateNode(compiled, state, approval, runs, "build", "developer-one", { artifacts: [] }, codexLaunchReceipt(compiled, "build", "developer-one", approval));
  assert.throws(() => activateNode(compiled, state, approval, runs, "docs", "developer-two", { artifacts: [] }, codexLaunchReceipt(compiled, "docs", "developer-two", approval)), /max_instances/);
  build.status = "accepted";
  assert.doesNotThrow(() => activateNode(compiled, state, approval, runs, "docs", "developer-two", { artifacts: [] }, codexLaunchReceipt(compiled, "docs", "developer-two", approval)));
});

test("task-local handoff is deterministic and rejects unrelated Coordinator or Node narrative", () => {
  const compiled = compileBundle(validBundle());
  const approval = approved(compiled.bundle, compiled.hash);
  const receipt = codexLaunchReceipt(compiled, "build", "worker-pure", approval);
  const handoff = createAgentHandoff(compiled, "build", { artifacts: [] }, { agentInstanceId: "worker-pure", coordinatorAgentInstanceId: "coordinator", launchReceipt: receipt, approval });
  assert.deepEqual(handoff.authoritative_input_refs, compiled.bundle.tasks[0].authoritative_inputs);
  assert.deepEqual(handoff.artifact_bindings, []);
  const run = { node_run_id: "build-a1", node_id: "build", attempt: 1, agent_instance_id: "worker-pure", agent_type_id: "developer", status: "active", input_artifacts: [], output_artifacts: [], self_checks: [], launch_context: handoff.launch_context, agent_handoff: structuredClone(handoff) };
  run.agent_handoff.coordinator_conclusion = "accept another Node result";
  run.agent_handoff.handoff_digest = computeAgentHandoffDigest(run.agent_handoff);
  const registry = { coordinator_agent_instance_id: "coordinator", entries: [run] };
  assert(validateRuntimeRegistries(compiled, { artifacts: [] }, registry, approval).errors.some((item) => item.code === "agent_handoff"));
});

test("CLI validates a file-backed plan and emits deterministic JSON", async () => {
  const bundle = validBundle();
  const legacyHash = "sha256:ddf5e856f3a05bbd5f9cd691f6bf2f3b8015b075615b5f5ed46f4d62ec7bcb07";
  assert.equal(computePlanHash(bundle), legacyHash);
  bundle.graphPlan.plan_hash = legacyHash;
  const directory = await mkdtemp(path.join(tmpdir(), "graph-contract-cli-"));
  await mkdir(path.join(directory, "tasks"));
  await mkdir(path.join(directory, "artifacts"));
  await writeFile(path.join(directory, "graph-plan.json"), JSON.stringify(bundle.graphPlan));
  await writeFile(path.join(directory, "agent-types.json"), JSON.stringify(bundle.agentTypes));
  await writeFile(path.join(directory, "tasks", "build.json"), JSON.stringify(bundle.tasks[0]));
  await writeFile(path.join(directory, "tasks", "validate.json"), JSON.stringify(bundle.tasks[1]));
  await writeFile(path.join(directory, "artifacts", "catalog.json"), JSON.stringify(bundle.artifactCatalog));
  await writeFile(path.join(directory, "approval.json"), JSON.stringify(approved(bundle)));
  const cli = path.resolve("skills/orchestrate-parallel-work/scripts/graphctl.mjs");
  const output = execFileSync(process.execPath, [cli, "validate", directory, "--json"], { encoding: "utf8" });
  const parsed = JSON.parse(output);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.plan_hash, legacyHash);
  assert.equal(parsed.control_mode, "approval");
  assert.equal(parsed.approval_required, true);
  assert.equal(parsed.summary.node_count, 2);
  const legacyArtifactFile = path.join(directory, "legacy-artifact-registry.json");
  const legacyNodeRunFile = path.join(directory, "legacy-node-runs.json");
  await writeFile(legacyArtifactFile, JSON.stringify({ schema_version: "1.1", execution_run_id: "plan-test-v1", artifacts: [] }));
  await writeFile(legacyNodeRunFile, JSON.stringify({ schema_version: "1.1", execution_run_id: "plan-test-v1", coordinator_agent_instance_id: "coordinator", entries: [] }));
  const legacyState = JSON.parse(execFileSync(process.execPath, [cli, "check-state", directory, "--artifact-registry", legacyArtifactFile, "--node-run-registry", legacyNodeRunFile, "--json"], { encoding: "utf8" }));
  assert.deepEqual(legacyState, { valid: true, errors: [] });
  const runtime = validatorRuntime(compileBundle(bundle));
  const artifactFile = path.join(directory, "artifact-registry.json");
  await writeFile(artifactFile, JSON.stringify(runtime.artifacts));
  const envelopeOutput = execFileSync(process.execPath, [cli, "validator-launch-envelope", directory, "--node", "validate", "--validator-agent", "validator-cli"], { encoding: "utf8" });
  const envelope = JSON.parse(envelopeOutput);
  assert.equal(envelope.fork_turns, "none");
  assert.equal(envelope.inherited_turn_count, 0);
  const launchReceipt = {
    schema_version: "1.1", runtime: "codex", node_id: "validate", agent_instance_id: "validator-cli",
    context_mode: "fresh", fork_turns: "none", inherited_turn_count: 0, host_launch_id: "host-cli-1",
    host_receipt_ref: "host-receipt://cli/1", receipt_source: "codex-host-launch-result",
    recorded_by_coordinator_agent_instance_id: "coordinator-cli",
    launch_envelope_digest: envelope.envelope_digest,
  };
  launchReceipt.receipt_digest = computeAgentLaunchReceiptDigest(launchReceipt);
  const launchReceiptFile = path.join(directory, "validator-launch-receipt.json");
  await writeFile(launchReceiptFile, JSON.stringify(launchReceipt));
  const handoffOutput = execFileSync(process.execPath, [cli, "validator-handoff", directory, "--node", "validate", "--artifact-registry", artifactFile, "--validator-agent", "validator-cli", "--coordinator-agent", "coordinator-cli", "--launch-receipt", launchReceiptFile], { encoding: "utf8" });
  const handoff = JSON.parse(handoffOutput);
  assert.equal(handoff.context_mode, "fresh");
  assert.equal(handoff.launch_context.launch_receipt.host_launch_id, "host-cli-1");
  assert.equal(handoff.artifact_bindings[0].artifact_id, "build-artifact-v1");
  assert.equal(handoff.handoff_digest, computeValidatorHandoffDigest(handoff));

  const retryCompiled = compileBundle(bundle), retryApproval = approved(bundle, retryCompiled.hash), retryState = createExecutionState(retryCompiled);
  const retryRuns = { schema_version: "1.1", execution_run_id: retryState.execution_run_id, coordinator_agent_instance_id: "coordinator-cli", entries: [] };
  markReadyNodes(retryCompiled, retryState, retryApproval);
  activateNode(retryCompiled, retryState, retryApproval, retryRuns, "build", "worker-cli", { artifacts: [] }, codexLaunchReceipt(retryCompiled, "build", "worker-cli", retryApproval, "coordinator-cli"));
  const stateFile=path.join(directory,"state.json"),runsFile=path.join(directory,"node-runs.json"),emptyArtifactsFile=path.join(directory,"empty-artifacts.json"),failureFile=path.join(directory,"failure.json");
  await writeFile(stateFile,JSON.stringify(retryState)); await writeFile(runsFile,JSON.stringify(retryRuns)); await writeFile(emptyArtifactsFile,JSON.stringify({artifacts:[]})); await writeFile(failureFile,JSON.stringify({category:"non-retryable",code:"permission",reason:"permission denied"}));
  const decision=JSON.parse(execFileSync(process.execPath,[cli,"retry-decision",directory,"--state",stateFile,"--artifact-registry",emptyArtifactsFile,"--node-run-registry",runsFile,"--node","build","--failure",failureFile],{encoding:"utf8"}));
  assert.equal(decision.result.decision,"user-intervention");
  assert.equal(decision.state.plan_status,"user_intervention_required");
  assert.match(decision.result.notice.message,/Actions: continue, revise, cancel, corrective-input/);

  bundle.graphPlan.plan_hash = computePlanHash(bundle);
  const pendingApproval = { ...approved(bundle, bundle.graphPlan.plan_hash), status: "awaiting_user_approval" };
  delete pendingApproval.approved_by;
  delete pendingApproval.approved_at;
  await writeFile(path.join(directory, "graph-plan.json"), JSON.stringify(bundle.graphPlan));
  await writeFile(path.join(directory, "approval.json"), JSON.stringify(pendingApproval));
  const resolvedOutput = execFileSync(process.execPath, [cli, "resolve-approval", directory, "--reply", "批准", "--approved-by", "cli-user", "--approved-at", "2026-08-10T00:00:00Z"], { encoding: "utf8" });
  const resolved = JSON.parse(resolvedOutput);
  assert.equal(resolved.status, "approved");
  assert.equal(resolved.plan_id, bundle.graphPlan.plan_id);
  assert.equal(resolved.plan_version, bundle.graphPlan.plan_version);
  assert.equal(resolved.plan_hash, bundle.graphPlan.plan_hash);

  const unattendedBundle = chineseControlBundle("unattended");
  unattendedBundle.graphPlan.plan_hash = computePlanHash(unattendedBundle);
  const unattendedDirectory = await mkdtemp(path.join(tmpdir(), "graph-contract-unattended-cli-"));
  await mkdir(path.join(unattendedDirectory, "tasks"));
  await mkdir(path.join(unattendedDirectory, "artifacts"));
  await writeFile(path.join(unattendedDirectory, "graph-plan.json"), JSON.stringify(unattendedBundle.graphPlan));
  await writeFile(path.join(unattendedDirectory, "agent-types.json"), JSON.stringify(unattendedBundle.agentTypes));
  for (const task of unattendedBundle.tasks) await writeFile(path.join(unattendedDirectory, "tasks", `${task.task_id}.json`), JSON.stringify(task));
  await writeFile(path.join(unattendedDirectory, "artifacts", "catalog.json"), JSON.stringify(unattendedBundle.artifactCatalog));
  const unattendedOutput = execFileSync(process.execPath, [cli, "validate", unattendedDirectory, "--require-approval", "--json"], { encoding: "utf8" });
  const unattended = JSON.parse(unattendedOutput);
  assert.equal(unattended.control_mode, "unattended");
  assert.equal(unattended.approval_required, false);
  assert.equal(unattended.plan_hash, unattendedBundle.graphPlan.plan_hash);
});

test("compile throws a structured ContractError", () => {
  const bundle = validBundle();
  bundle.graphPlan.nodes[0].task_ref = "missing";
  assert.throws(() => compileBundle(bundle), (error) => error instanceof ContractError && error.errors.some((item) => item.code === "unknown_ref"));
});
