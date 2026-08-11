import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ContractError,
  createDirectBrief,
  decideEntryRoute,
  directExecutionAuthorized,
  normalizeEntryRoutingRequest,
  resolveDirectApproval,
  validateDirectApproval,
  validateDirectBrief,
} from "../skills/orchestrate-parallel-work/scripts/graph-core.mjs";

const core = path.resolve("skills/orchestrate-parallel-work/scripts/graphctl.mjs");

function routingRequest(overrides = {}, callerRequestedRoute = "auto") {
  return {
    schema_version: "1.1",
    selected_by: "model",
    caller_requested_route: callerRequestedRoute,
    facts: {
      deliverable_unit_count: 1,
      independent_failure_domain_count: 1,
      genuine_parallelism: false,
      cross_stage_artifacts: false,
      recovery_or_long_term_audit_required: false,
      risk_level: "low",
      risk_assessment: "stable",
      trust_boundary_count: 1,
      irreversible_effects: false,
      public_interface_compatibility: false,
      permission_sensitive: false,
      security_sensitive: false,
      external_writes: false,
      concurrency_or_idempotence: false,
      caller_requested_independent_validator: false,
      ...overrides,
    },
  };
}

function directBriefInput(overrides = {}) {
  return {
    brief_id: "direct-one",
    brief_version: 1,
    control_mode: "approval",
    objective: "修正文档中的一个错字",
    routing_request: routingRequest(),
    risk_notes: ["变更局限于单一文档且可恢复"],
    checks: ["核对目标文字并运行仓库检查"],
    ...overrides,
  };
}

test("single low-risk unit routes direct with self-check", () => {
  const result = decideEntryRoute(routingRequest());
  assert.equal(result.route, "direct");
  assert.equal(result.validator_mode, "self-check");
  assert.deepEqual(result.route_reasons, ["单一交付、单一失败边界、无真实并行或阶段 Artifact，且风险稳定"]);
});

test("every declared Graph boundary fails closed to Graph", () => {
  const partitions = [
    [{ deliverable_unit_count: 2 }, "多个独立交付单元"],
    [{ independent_failure_domain_count: 2 }, "多个独立失败域或重试单元"],
    [{ genuine_parallelism: true }, "存在真实并行或 fan-in"],
    [{ cross_stage_artifacts: true }, "存在跨阶段 Artifact"],
    [{ recovery_or_long_term_audit_required: true }, "需要恢复或长期审计"],
    [{ risk_level: "high" }, "风险等级为高"],
    [{ risk_assessment: "ambiguous-or-changing" }, "风险含糊或仍在变化"],
    [{ trust_boundary_count: 2 }, "跨越多个信任边界"],
    [{ irreversible_effects: true }, "包含不可逆影响"],
  ];
  for (const [facts, reason] of partitions) {
    const result = decideEntryRoute(routingRequest(facts));
    assert.equal(result.route, "graph");
    assert(result.route_reasons.includes(reason));
  }
  assert.equal(decideEntryRoute(routingRequest({}, "graph")).route, "graph");
});

test("callers may upgrade to Graph but cannot request a forced Direct downgrade", () => {
  assert.equal(decideEntryRoute(routingRequest({}, "graph")).route, "graph");
  const invalid = routingRequest();
  invalid.caller_requested_route = "direct";
  assert.throws(() => normalizeEntryRoutingRequest(invalid), /cannot force direct execution/);
});

test("Direct validator policy covers medium and sensitive boundary triggers", () => {
  const triggers = [
    { risk_level: "medium" },
    { public_interface_compatibility: true },
    { permission_sensitive: true },
    { security_sensitive: true },
    { external_writes: true },
    { concurrency_or_idempotence: true },
    { caller_requested_independent_validator: true },
  ];
  for (const facts of triggers) {
    const result = decideEntryRoute(routingRequest(facts));
    assert.equal(result.route, "direct");
    assert.equal(result.validator_mode, "independent");
  }
  const high = decideEntryRoute(routingRequest({ risk_level: "high" }));
  assert.equal(high.route, "graph");
  assert.equal(high.validator_mode, "graph");
});

test("approval Direct Brief has one exact approval and material changes invalidate it", () => {
  const brief = createDirectBrief(directBriefInput());
  assert.equal(brief.status, "awaiting_user_approval");
  assert.equal(validateDirectBrief(brief).valid, true);
  assert.throws(() => resolveDirectApproval("批准。", [brief]), /exact token/);
  const approval = resolveDirectApproval("批准", [brief], { approvedBy: "caller", approvedAt: "2026-08-11T00:00:00Z" });
  assert.equal(validateDirectApproval(approval).valid, true);
  assert.equal(directExecutionAuthorized(brief, approval), true);
  assert.throws(() => resolveDirectApproval("批准", [{ directBrief: brief, approval }]), /only once/);
  const changed = structuredClone(brief);
  changed.objective = "修改另一份文档";
  assert.equal(directExecutionAuthorized(changed, approval), false);
  assert.equal(validateDirectApproval({ ...approval, approved_at: "not-a-time" }).valid, false);
});

test("unattended Direct Brief authorizes without creating an approval record", () => {
  const brief = createDirectBrief(directBriefInput({ control_mode: "unattended" }));
  assert.equal(brief.status, "ready_to_execute");
  assert.equal(directExecutionAuthorized(brief), true);
  assert.throws(() => resolveDirectApproval("批准", [brief]), /does not accept or create/);
});

test("Direct Brief rejects non-Chinese narrative but accepts technical text exemptions", () => {
  assert.throws(() => createDirectBrief(directBriefInput({ objective: "Fix one typo" })), ContractError);
  const brief = createDirectBrief(directBriefInput({ checks: ["npm test"] }));
  assert.equal(validateDirectBrief(brief).valid, true);
});

test("Direct CLI route, Brief, validation, and approval are read-only and create no Graph control plane", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "direct-route-"));
  const requestFile = path.join(directory, "request.json");
  await writeFile(requestFile, `${JSON.stringify(routingRequest())}\n`);
  const before = await readFile(requestFile, "utf8");
  const output = execFileSync(process.execPath, [core, "route-entry", requestFile, "--json"], { cwd: directory, encoding: "utf8" });
  assert.equal(JSON.parse(output).route, "direct");
  const inputFile = path.join(directory, "brief-input.json");
  await writeFile(inputFile, `${JSON.stringify(directBriefInput())}\n`);
  const briefOutput = execFileSync(process.execPath, [core, "direct-brief", inputFile, "--json"], { cwd: directory, encoding: "utf8" });
  const brief = JSON.parse(briefOutput);
  const briefFile = path.join(directory, "brief.json");
  await writeFile(briefFile, `${briefOutput.trim()}\n`);
  const validation = JSON.parse(execFileSync(process.execPath, [core, "validate-direct-brief", briefFile, "--json"], { cwd: directory, encoding: "utf8" }));
  assert.equal(validation.brief_hash, brief.brief_hash);
  const approval = JSON.parse(execFileSync(process.execPath, [core, "resolve-direct-approval", briefFile, "--reply", "批准", "--approved-by", "caller", "--approved-at", "2026-08-11T00:00:00Z"], { cwd: directory, encoding: "utf8" }));
  assert.equal(approval.brief_hash, brief.brief_hash);
  assert.equal(await readFile(requestFile, "utf8"), before);
  await assert.rejects(access(path.join(directory, ".orchestration")));
});
