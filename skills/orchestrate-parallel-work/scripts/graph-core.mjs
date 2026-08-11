import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const SCHEMA_VERSION = "1.1";
export const HARD_AGENT_LIMIT = 15;
export const DEFAULT_RETRY_POLICY = Object.freeze({ max_attempts: 3, consecutive_equivalent_failure_limit: 2 });
export const FAILURE_CATEGORIES = Object.freeze(["retryable", "non-retryable", "user-action-required"]);
export const CONTROL_MODES = Object.freeze(["approval", "unattended"]);
export const ENTRY_ROUTES = Object.freeze(["direct", "graph"]);
export const DIRECT_VALIDATOR_MODES = Object.freeze(["self-check", "independent"]);

export const PLAN_TRANSITIONS = Object.freeze({
  draft: ["graph_validated", "cancelled"],
  graph_validated: ["awaiting_user_approval", "running", "cancelled"],
  awaiting_user_approval: ["approved", "rejected", "revision_requested", "cancelled"],
  approved: ["running", "revoked", "cancelled", "superseded"],
  running: ["validating", "user_intervention_required", "failed", "cancelled", "revoked"],
  validating: ["completed", "running", "user_intervention_required", "failed", "cancelled"],
  user_intervention_required: ["running", "revision_requested", "cancelled"],
  completed: [], rejected: [], revision_requested: ["superseded"], revoked: [],
  failed: [], cancelled: [], superseded: [],
});

export const NODE_TRANSITIONS = Object.freeze({
  blocked: ["ready", "skipped", "cancelled", "stale"],
  ready: ["active", "skipped", "cancelled", "stale"],
  active: ["submitted", "failed", "user_intervention_required", "cancelled", "stale"],
  submitted: ["accepted", "failed", "stale"],
  accepted: ["integrated", "stale"],
  integrated: ["stale"],
  failed: ["ready", "user_intervention_required", "cancelled", "stale"],
  user_intervention_required: ["ready", "cancelled", "stale"],
  paused: ["blocked", "ready", "stale", "cancelled"],
  stale: ["ready", "cancelled"],
  skipped: [], cancelled: [],
});

export class ContractError extends Error {
  constructor(errors) {
    super(errors.map((item) => `${item.path}: ${item.message}`).join("\n"));
    this.name = "ContractError";
    this.errors = errors;
  }
}

const err = (errors, code, at, message) => errors.push({ code, path: at, message });
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
const list = (value) => Array.isArray(value) ? value : [];
const SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;
const HAN_TEXT = /\p{Script=Han}/u;
const TECHNICAL_IDENTIFIER = /^(?:[A-Z][A-Z0-9_:-]*|[a-z][a-z0-9]*(?:[-_.:/@][A-Za-z0-9]+)+)$/;
const TECHNICAL_COMMAND = /^(?:npm|npx|node|git|bash|sh|python3?|pnpm|yarn|deno|bun)\s+[-\w./:@=]+(?:\s+[-\w./:@=]+)*$/;

export function resolveControlMode(plan) {
  const mode = plan?.control_mode;
  if (mode === undefined) return "approval";
  if (!CONTROL_MODES.includes(mode)) throw new TypeError("control_mode must be exactly approval or unattended");
  return mode;
}

function isTechnicalText(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return SHA256_PATTERN.test(text)
    || TECHNICAL_IDENTIFIER.test(text)
    || TECHNICAL_COMMAND.test(text)
    || /^(?:https?|file|input|request|artifact|host-receipt):\/\//.test(text);
}

function validateChineseDescription(value, at, errors) {
  if (!isNonEmpty(value)) return err(errors, "caller_description_language", at, "调用方自然语言描述不能为空，并且必须使用中文");
  if (!HAN_TEXT.test(value) && !isTechnicalText(value)) {
    err(errors, "caller_description_language", at, "调用方自然语言描述必须包含中文；协议标识符、路径、命令和哈希等技术文本除外");
  }
}

const ROUTING_FACT_FIELDS = Object.freeze([
  "deliverable_unit_count", "independent_failure_domain_count", "genuine_parallelism",
  "cross_stage_artifacts", "recovery_or_long_term_audit_required", "risk_level",
  "risk_assessment", "trust_boundary_count", "irreversible_effects",
  "public_interface_compatibility", "permission_sensitive", "security_sensitive",
  "external_writes", "concurrency_or_idempotence", "caller_requested_independent_validator",
]);

export function normalizeEntryRoutingRequest(request) {
  if (!isObject(request)) throw new TypeError("entry routing request must be an object");
  const allowed = new Set(["schema_version", "selected_by", "caller_requested_route", "facts"]);
  if (Object.keys(request).some((key) => !allowed.has(key))) throw new TypeError("entry routing request contains unsupported fields");
  if (request.schema_version !== SCHEMA_VERSION) throw new TypeError(`schema_version must be ${SCHEMA_VERSION}`);
  if (request.selected_by !== "model") throw new TypeError("entry route selection must be model-owned");
  if (!["auto", "graph"].includes(request.caller_requested_route)) throw new TypeError("caller_requested_route must be auto or graph; callers cannot force direct execution");
  if (!isObject(request.facts)) throw new TypeError("entry routing facts must be an object");
  if (Object.keys(request.facts).some((key) => !ROUTING_FACT_FIELDS.includes(key))) throw new TypeError("entry routing facts contain unsupported fields");
  const facts = { ...request.facts };
  for (const field of ["deliverable_unit_count", "independent_failure_domain_count"]) {
    if (!Number.isInteger(facts[field]) || facts[field] < 1) throw new TypeError(`facts.${field} must be a positive integer`);
  }
  if (!Number.isInteger(facts.trust_boundary_count) || facts.trust_boundary_count < 0) throw new TypeError("facts.trust_boundary_count must be a non-negative integer");
  for (const field of ROUTING_FACT_FIELDS.filter((field) => !["deliverable_unit_count", "independent_failure_domain_count", "trust_boundary_count", "risk_level", "risk_assessment"].includes(field))) {
    if (typeof facts[field] !== "boolean") throw new TypeError(`facts.${field} must be boolean`);
  }
  if (!RISK_LEVELS.has(facts.risk_level)) throw new TypeError("facts.risk_level must be low, medium, or high");
  if (!["stable", "ambiguous-or-changing"].includes(facts.risk_assessment)) throw new TypeError("facts.risk_assessment must be stable or ambiguous-or-changing");
  return { schema_version: SCHEMA_VERSION, selected_by: "model", caller_requested_route: request.caller_requested_route, facts };
}

export function decideEntryRoute(request) {
  const normalized = normalizeEntryRoutingRequest(request);
  const facts = normalized.facts;
  const graphTriggers = [];
  if (facts.deliverable_unit_count > 1) graphTriggers.push("多个独立交付单元");
  if (facts.independent_failure_domain_count > 1) graphTriggers.push("多个独立失败域或重试单元");
  if (facts.genuine_parallelism) graphTriggers.push("存在真实并行或 fan-in");
  if (facts.cross_stage_artifacts) graphTriggers.push("存在跨阶段 Artifact");
  if (facts.recovery_or_long_term_audit_required) graphTriggers.push("需要恢复或长期审计");
  if (facts.risk_level === "high") graphTriggers.push("风险等级为高");
  if (facts.risk_assessment === "ambiguous-or-changing") graphTriggers.push("风险含糊或仍在变化");
  if (facts.trust_boundary_count > 1) graphTriggers.push("跨越多个信任边界");
  if (facts.irreversible_effects) graphTriggers.push("包含不可逆影响");
  if (normalized.caller_requested_route === "graph") graphTriggers.push("调用方要求升级到 Graph");
  const validatorTriggers = [];
  if (facts.risk_level === "medium") validatorTriggers.push("风险等级为中");
  if (facts.public_interface_compatibility) validatorTriggers.push("涉及公共接口兼容");
  if (facts.permission_sensitive) validatorTriggers.push("涉及权限敏感边界");
  if (facts.security_sensitive) validatorTriggers.push("涉及安全敏感边界");
  if (facts.external_writes) validatorTriggers.push("包含外部写入");
  if (facts.concurrency_or_idempotence) validatorTriggers.push("涉及并发或幂等");
  if (facts.caller_requested_independent_validator) validatorTriggers.push("调用方要求独立验证");
  const route = graphTriggers.length ? "graph" : "direct";
  return Object.freeze({
    schema_version: SCHEMA_VERSION,
    selected_by: "model",
    caller_requested_route: normalized.caller_requested_route,
    facts: Object.freeze({ ...facts }),
    route,
    validator_mode: route === "graph" ? "graph" : validatorTriggers.length ? "independent" : "self-check",
    route_reasons: Object.freeze(route === "graph" ? graphTriggers : ["单一交付、单一失败边界、无真实并行或阶段 Artifact，且风险稳定"]),
    validator_basis: Object.freeze(route === "graph" ? ["Graph 按执行档位保留独立 Validator"] : validatorTriggers.length ? validatorTriggers : ["低风险直接任务默认使用任务自检"]),
  });
}

function directBriefProjection(brief) {
  const projection = structuredClone(brief ?? {});
  delete projection.brief_hash;
  delete projection.status;
  delete projection.created_at;
  delete projection.updated_at;
  return projection;
}

export function computeDirectBriefHash(brief) {
  return `sha256:${createHash("sha256").update(stableStringify(directBriefProjection(brief))).digest("hex")}`;
}

export function validateDirectBrief(brief) {
  const errors = [];
  if (!isObject(brief)) return { valid: false, errors: [{ code: "type", path: "directBrief", message: "must be an object" }] };
  const allowed = new Set(["schema_version", "brief_id", "brief_version", "brief_hash", "control_mode", "status", "objective", "routing_request", "decision", "route_reasons", "risk_notes", "checks", "validator_mode", "validator_basis"]);
  for (const key of Object.keys(brief)) if (!allowed.has(key)) err(errors, "direct_brief", `directBrief.${key}`, "unsupported Direct Brief field");
  if (brief.schema_version !== SCHEMA_VERSION) err(errors, "schema_version", "directBrief.schema_version", `must be ${SCHEMA_VERSION}`);
  if (!isNonEmpty(brief.brief_id)) err(errors, "required", "directBrief.brief_id", "is required");
  if (!Number.isInteger(brief.brief_version) || brief.brief_version < 1) err(errors, "required", "directBrief.brief_version", "must be a positive integer");
  if (!Object.hasOwn(brief, "control_mode")) err(errors, "required", "directBrief.control_mode", "is required for every Direct Brief");
  let mode;
  try { mode = resolveControlMode(brief); } catch (error) { err(errors, "control_mode", "directBrief.control_mode", error.message); }
  validateChineseDescription(brief.objective, "directBrief.objective", errors);
  let decision;
  try { decision = decideEntryRoute(brief.routing_request); } catch (error) { err(errors, "entry_routing", "directBrief.routing_request", error.message); }
  if (brief.decision !== "direct" || decision?.route !== "direct") err(errors, "entry_routing", "directBrief.decision", "Direct Brief is only valid when factual routing selects direct");
  if (!DIRECT_VALIDATOR_MODES.includes(brief.validator_mode) || brief.validator_mode !== decision?.validator_mode) err(errors, "direct_validator", "directBrief.validator_mode", "must match the factual Direct validator policy");
  for (const field of ["route_reasons", "risk_notes", "checks", "validator_basis"]) {
    if (!Array.isArray(brief[field]) || brief[field].length === 0) err(errors, "required", `directBrief.${field}`, "must contain at least one description");
    else for (const [index, value] of brief[field].entries()) validateChineseDescription(value, `directBrief.${field}[${index}]`, errors);
  }
  if (decision && stableStringify(brief.route_reasons) !== stableStringify(decision.route_reasons)) err(errors, "entry_routing", "directBrief.route_reasons", "must equal the deterministic routing reasons");
  if (decision && stableStringify(brief.validator_basis) !== stableStringify(decision.validator_basis)) err(errors, "direct_validator", "directBrief.validator_basis", "must equal the deterministic validator basis");
  const expectedStatus = mode === "unattended" ? "ready_to_execute" : "awaiting_user_approval";
  if (brief.status !== expectedStatus) err(errors, "direct_status", "directBrief.status", `must be ${expectedStatus} for ${mode ?? "the selected"} mode`);
  const hash = computeDirectBriefHash(brief);
  if (brief.brief_hash !== hash) err(errors, "direct_hash", "directBrief.brief_hash", "must match the canonical Direct Brief hash");
  return { valid: errors.length === 0, errors, hash, decision };
}

export function createDirectBrief(input) {
  if (!isObject(input)) throw new TypeError("Direct Brief input must be an object");
  const allowed = new Set(["brief_id", "brief_version", "control_mode", "objective", "routing_request", "risk_notes", "checks"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new TypeError("Direct Brief input contains unsupported fields");
  const decision = decideEntryRoute(input.routing_request);
  if (decision.route !== "direct") throw new TypeError("factual routing selected Graph; a Direct Brief cannot be created");
  const controlMode = input.control_mode ?? "approval";
  if (!CONTROL_MODES.includes(controlMode)) throw new TypeError("control_mode must be exactly approval or unattended");
  const brief = {
    schema_version: SCHEMA_VERSION,
    brief_id: input.brief_id,
    brief_version: input.brief_version,
    control_mode: controlMode,
    status: controlMode === "approval" ? "awaiting_user_approval" : "ready_to_execute",
    objective: input.objective,
    routing_request: normalizeEntryRoutingRequest(input.routing_request),
    decision: "direct",
    route_reasons: [...decision.route_reasons],
    risk_notes: input.risk_notes,
    checks: input.checks,
    validator_mode: decision.validator_mode,
    validator_basis: [...decision.validator_basis],
  };
  brief.brief_hash = computeDirectBriefHash(brief);
  const validated = validateDirectBrief(brief);
  if (!validated.valid) throw new ContractError(validated.errors);
  return brief;
}

export function validateDirectApproval(approval) {
  const errors = [];
  const allowed = new Set(["schema_version", "brief_id", "brief_version", "brief_hash", "status", "approved_by", "approved_at"]);
  if (!isObject(approval)) return { valid: false, errors: [{ code: "type", path: "directApproval", message: "must be an object" }] };
  for (const key of Object.keys(approval)) if (!allowed.has(key)) err(errors, "direct_approval", `directApproval.${key}`, "unsupported Direct approval field");
  if (approval.schema_version !== SCHEMA_VERSION) err(errors, "schema_version", "directApproval.schema_version", `must be ${SCHEMA_VERSION}`);
  if (!isNonEmpty(approval.brief_id)) err(errors, "required", "directApproval.brief_id", "is required");
  if (!Number.isInteger(approval.brief_version) || approval.brief_version < 1) err(errors, "required", "directApproval.brief_version", "must be a positive integer");
  if (!SHA256_PATTERN.test(approval.brief_hash ?? "")) err(errors, "direct_hash", "directApproval.brief_hash", "must be a canonical SHA-256 digest");
  if (approval.status !== "approved") err(errors, "direct_approval", "directApproval.status", "must be approved");
  if (!isNonEmpty(approval.approved_by)) err(errors, "required", "directApproval.approved_by", "is required");
  if (!isNonEmpty(approval.approved_at) || Number.isNaN(Date.parse(approval.approved_at))) err(errors, "required", "directApproval.approved_at", "must be an ISO date-time");
  return { valid: errors.length === 0, errors };
}

export function directApprovalMatches(approval, brief) {
  return validateDirectApproval(approval).valid
    && approval.brief_id === brief?.brief_id
    && approval.brief_version === brief?.brief_version
    && brief?.brief_hash === computeDirectBriefHash(brief)
    && approval.brief_hash === brief.brief_hash;
}

export function resolveDirectApproval(reply, candidates, { approvedBy = "user", approvedAt = new Date().toISOString() } = {}) {
  if (reply !== "批准") throw new Error("Direct approval reply must be the exact token 批准");
  if (!Array.isArray(candidates) || candidates.length !== 1) throw new Error("Direct approval requires exactly one current displayed Direct Brief candidate");
  const candidate = candidates[0];
  const brief = candidate?.directBrief ?? candidate;
  const validation = validateDirectBrief(brief);
  if (!validation.valid) throw new ContractError(validation.errors);
  if (resolveControlMode(brief) === "unattended") throw new Error("unattended Direct execution does not accept or create approval records");
  if (candidate?.approval) throw new Error("Direct Brief already has an approval record; normal execution accepts approval only once");
  const approval = {
    schema_version: SCHEMA_VERSION,
    brief_id: brief.brief_id,
    brief_version: brief.brief_version,
    brief_hash: validation.hash,
    status: "approved",
    approved_by: approvedBy,
    approved_at: approvedAt,
  };
  const approvalValidation = validateDirectApproval(approval);
  if (!approvalValidation.valid) throw new ContractError(approvalValidation.errors);
  return approval;
}

export function directExecutionAuthorized(brief, approval) {
  const validation = validateDirectBrief(brief);
  if (!validation.valid) return false;
  return resolveControlMode(brief) === "unattended" || directApprovalMatches(approval, brief);
}

function validateCallerDescriptions(bundle, errors) {
  // Missing control_mode denotes a historical contract. It remains valid and hash-stable;
  // newly compiled contracts explicitly bind a mode and receive the language checks below.
  if (!Object.hasOwn(bundle.graphPlan ?? {}, "control_mode")) return;
  const goal = bundle.graphPlan?.goal_contract;
  if (isObject(goal)) {
    if (Object.hasOwn(goal, "objective")) validateChineseDescription(goal.objective, "graphPlan.goal_contract.objective", errors);
    for (const field of ["non_goals", "authoritative_inputs"]) {
      for (const [index, value] of list(goal[field]).entries()) validateChineseDescription(value, `graphPlan.goal_contract.${field}[${index}]`, errors);
    }
  }
  for (const [taskIndex, task] of list(bundle.tasks).entries()) {
    const base = `tasks[${taskIndex}]`;
    validateChineseDescription(task?.goal, `${base}.goal`, errors);
    for (const [index, feature] of list(task?.feature_points).entries()) validateChineseDescription(feature?.expected_behavior, `${base}.feature_points[${index}].expected_behavior`, errors);
    for (const field of ["authoritative_inputs", "constraints", "completion_criteria"]) {
      for (const [index, value] of list(task?.[field]).entries()) validateChineseDescription(value, `${base}.${field}[${index}]`, errors);
    }
    for (const [index, dimension] of list(task?.boundary_dimensions).entries()) {
      validateChineseDescription(dimension?.subject, `${base}.boundary_dimensions[${index}].subject`, errors);
      for (const [partitionIndex, partition] of list(dimension?.partitions).entries()) validateChineseDescription(partition, `${base}.boundary_dimensions[${index}].partitions[${partitionIndex}]`, errors);
    }
    const brief = task?.validation_brief;
    for (const [index, feature] of list(brief?.feature_points).entries()) validateChineseDescription(feature?.expected_behavior, `${base}.validation_brief.feature_points[${index}].expected_behavior`, errors);
    for (const [index, check] of list(brief?.boundary_checks).entries()) {
      validateChineseDescription(check?.invariant, `${base}.validation_brief.boundary_checks[${index}].invariant`, errors);
      for (const [partitionIndex, partition] of list(check?.partitions).entries()) validateChineseDescription(partition, `${base}.validation_brief.boundary_checks[${index}].partitions[${partitionIndex}]`, errors);
    }
  }
}

export function normalizeRetryPolicy(policy) {
  if (policy === undefined) return { ...DEFAULT_RETRY_POLICY };
  if (!isObject(policy)) throw new TypeError("retry_policy must be an object");
  const allowed = new Set(["max_attempts", "consecutive_equivalent_failure_limit"]);
  if (Object.keys(policy).some((key) => !allowed.has(key))) throw new TypeError("retry_policy contains unsupported fields");
  const normalized = { ...DEFAULT_RETRY_POLICY, ...policy };
  for (const field of allowed) {
    if (!Number.isInteger(normalized[field]) || normalized[field] < 1 || normalized[field] > 100) throw new TypeError(`retry_policy.${field} must be an integer from 1 through 100`);
  }
  if (normalized.consecutive_equivalent_failure_limit > normalized.max_attempts) throw new TypeError("retry_policy.consecutive_equivalent_failure_limit cannot exceed max_attempts");
  return normalized;
}

const AUTHORIZATION_VALUE = /\b((?:proxy[_-]?)?authorization)\b[ \t]*[:=][ \t]*(?:(?:bearer|basic|digest)[ \t]+)?[^\s,;]+/gi;
const SECRET_VALUE = /\b(api[_-]?key|token|secret|password|cookie)\b[ \t]*[:=][ \t]*([^\s,;]+)/gi;
const BEARER_VALUE = /\bbearer[ \t]+[^\s,;]+/gi;
const STACK_FRAME_LINE = /^\s*(?:at\s+|[^\s@]+@(?:file:\/\/|\/|[a-z]:[\\/]|\\\\)).*$/i;
const PRIVATE_PATH = /(?:file:\/\/)?(?:\/(?:Users|home|private|var|tmp|Volumes)\/[^\s),;]+|[a-z]:\\[^\s),;]+|\\\\[^\s),;]+)/gi;

export function redactFailureReason(value) {
  const source = typeof value === "string" && value.trim() ? value : "Failure requires factual classification";
  return source
    .split(/\r?\n/)
    .filter((line) => !STACK_FRAME_LINE.test(line))
    .join(" ")
    .replace(AUTHORIZATION_VALUE, "$1=[REDACTED]")
    .replace(SECRET_VALUE, "$1=[REDACTED]")
    .replace(BEARER_VALUE, "Bearer [REDACTED]")
    .replace(PRIVATE_PATH, "[REDACTED_PATH]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export function classifyFailure(failure = {}) {
  if (FAILURE_CATEGORIES.includes(failure.category)) return failure.category;
  if (Object.hasOwn(failure, "category")) return "user-action-required";
  const code = String(failure.code ?? failure.type ?? "").toLowerCase();
  if (/^(timeout|rate[_-]?limit|temporary|transient|connection[_-]?reset|econnreset|eai_again)$/.test(code)) return "retryable";
  if (/^(permission|forbidden|contract|approval|scope|schema|unauthorized)$/.test(code)) return "non-retryable";
  if (/^(external[_-]?state|corrective[_-]?input|user[_-]?input|credential[_-]?refresh)$/.test(code)) return "user-action-required";
  return "user-action-required";
}

export function failureFingerprint(failure = {}) {
  const category = classifyFailure(failure);
  const canonical = {
    category,
    code: String(failure.code ?? failure.type ?? "unknown").toLowerCase().trim(),
    step: String(failure.step ?? "unknown").toLowerCase().trim(),
    reason: redactFailureReason(failure.reason ?? failure.message ?? failure.error).toLowerCase(),
  };
  return `sha256:${createHash("sha256").update(stableStringify(canonical)).digest("hex")}`;
}

const BIASED_VALIDATOR_TEXT = [
  /\b(?:i|we)\s+(?:implemented|fixed|changed|verified|tested|believe|think|recommend)\b/i,
  /\b(?:my|our)\s+(?:implementation|changes|patch|conclusion|assessment)\b/i,
  /\b(?:the\s+)?(?:implementation|patch|solution)\s+(?:is|looks|appears)\s+(?:correct|complete|good|ready)\b/i,
  /\btests?\s+(?:all\s+)?(?:pass|passed|are green)\b/i,
  /\b(?:you should|please)\s+(?:conclude|accept|approve|fix|repair)\b/i,
  /\b(?:expected conclusion|implementer summary|coordinator summary|suspected defect|known (?:issue|bug|failure))\b/i,
  /(?:<|\[|\{)?parent[_ -]?history(?:>|\]|\}|\s*:)/i,
  /(?:<|\[|\{)?conversation[_ -]?(?:history|context)(?:>|\]|\}|\s*:)/i,
];

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function contractProjection(bundle) {
  const plan = structuredClone(bundle.graphPlan ?? {});
  delete plan.plan_hash;
  delete plan.status;
  delete plan.summary;
  delete plan.created_at;
  delete plan.updated_at;
  return {
    graph_plan: plan,
    agent_types: bundle.agentTypes ?? {},
    tasks: list(bundle.tasks).slice().sort((a, b) => String(a?.task_id).localeCompare(String(b?.task_id))),
    artifact_catalog: bundle.artifactCatalog ?? {},
  };
}

export function computePlanHash(bundle) {
  return `sha256:${createHash("sha256").update(stableStringify(contractProjection(bundle))).digest("hex")}`;
}

function validatorHandoffProjection(handoff) {
  const projection = structuredClone(handoff ?? {});
  delete projection.handoff_digest;
  return projection;
}

export function computeValidatorHandoffDigest(handoff) {
  return `sha256:${createHash("sha256").update(stableStringify(validatorHandoffProjection(handoff))).digest("hex")}`;
}

function launchEnvelopeProjection(envelope) {
  const projection = structuredClone(envelope ?? {});
  delete projection.envelope_digest;
  return projection;
}

export function computeValidatorLaunchEnvelopeDigest(envelope) {
  return `sha256:${createHash("sha256").update(stableStringify(launchEnvelopeProjection(envelope))).digest("hex")}`;
}

function launchReceiptProjection(receipt) {
  const projection = structuredClone(receipt ?? {});
  delete projection.receipt_digest;
  return projection;
}

export function computeValidatorLaunchReceiptDigest(receipt) {
  return `sha256:${createHash("sha256").update(stableStringify(launchReceiptProjection(receipt))).digest("hex")}`;
}

export const computeAgentLaunchEnvelopeDigest = computeValidatorLaunchEnvelopeDigest;
export const computeAgentLaunchReceiptDigest = computeValidatorLaunchReceiptDigest;

function agentHandoffProjection(handoff) {
  const projection = structuredClone(handoff ?? {});
  delete projection.handoff_digest;
  return projection;
}

export function computeAgentHandoffDigest(handoff) {
  return `sha256:${createHash("sha256").update(stableStringify(agentHandoffProjection(handoff))).digest("hex")}`;
}

function biasedValidatorText(value) {
  if (typeof value === "string") return BIASED_VALIDATOR_TEXT.some((pattern) => pattern.test(value));
  if (Array.isArray(value)) return value.some(biasedValidatorText);
  if (isObject(value)) return Object.values(value).some(biasedValidatorText);
  return false;
}

export function effectiveCapacity(capacity) {
  const values = [capacity?.hard_limit, capacity?.runtime_limit, capacity?.permission_limit];
  if (!values.every((value) => Number.isInteger(value) && value >= 1)) {
    throw new TypeError("capacity limits must be positive integers");
  }
  return Math.min(...values);
}

function byId(items, key, errors, at) {
  const result = new Map();
  for (const [index, item] of items.entries()) {
    const id = item?.[key];
    if (!isNonEmpty(id)) err(errors, "required", `${at}[${index}].${key}`, "must be a non-empty string");
    else if (result.has(id)) err(errors, "duplicate_id", `${at}[${index}].${key}`, `duplicate id ${id}`);
    else result.set(id, item);
  }
  return result;
}

function normalizeScope(scope) {
  let normalized = path.posix.normalize(scope.replaceAll("\\", "/").trim());
  normalized = normalized.replace(/^\.\//, "").replace(/\*.*$/, "").replace(/\/$/, "");
  return normalized || ".";
}

function scopesOverlap(left, right) {
  const a = normalizeScope(left);
  const b = normalizeScope(right);
  return a === "." || b === "." || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function topo(nodes, edges, errors) {
  const ids = nodes.map((node) => node.node_id);
  const incoming = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map(ids.map((id) => [id, []]));
  for (const edge of edges) {
    const from = edge?.from?.node_id;
    const to = edge?.to?.node_id;
    if (!incoming.has(from) || !incoming.has(to)) continue;
    incoming.set(to, incoming.get(to) + 1);
    outgoing.get(from).push(to);
  }
  let ready = ids.filter((id) => incoming.get(id) === 0).sort();
  const order = [];
  const waves = [];
  while (ready.length) {
    const wave = ready;
    waves.push(wave);
    ready = [];
    for (const id of wave) {
      order.push(id);
      for (const child of outgoing.get(id).sort()) {
        incoming.set(child, incoming.get(child) - 1);
        if (incoming.get(child) === 0) ready.push(child);
      }
    }
    ready.sort();
  }
  if (order.length !== ids.length) err(errors, "cycle", "graph_plan.edges", "graph must be an acyclic DAG");
  return { order, waves, outgoing };
}

function tasksConflict(left, right) {
  return list(left?.owned_scopes).some((x) => list(right?.owned_scopes).some((y) => scopesOverlap(x, y)))
    || list(left?.allowed_external_effects).some((x) => list(right?.allowed_external_effects).some((y) => scopesOverlap(x, y)));
}

function capacityAwareWaves(bundle, topology, errors = []) {
  const nodes = list(bundle.graphPlan?.nodes);
  const edges = list(bundle.graphPlan?.edges);
  const capacity = effectiveCapacity(bundle.graphPlan?.capacity);
  const delegatedSlots = capacity - 1;
  if (delegatedSlots < 1) {
    err(errors, "capacity_one", "graphPlan.capacity.effective_capacity", "effective capacity 1 leaves no slot for a fresh Node Agent distinct from the Coordinator; execution fails closed");
    return [];
  }
  const nodeMap = new Map(nodes.map((node) => [node.node_id, node]));
  const taskMap = new Map(list(bundle.tasks).map((task) => [task.task_id, task]));
  const typeLimits = new Map(list(bundle.agentTypes?.agent_types).map((agentType) => [agentType.agent_type_id, agentType.max_instances]));
  const incoming = new Map(nodes.map((node) => [node.node_id, 0]));
  for (const edge of edges) if (incoming.has(edge.to?.node_id) && nodeMap.has(edge.from?.node_id)) incoming.set(edge.to.node_id, incoming.get(edge.to.node_id) + 1);
  const ready = new Set(nodes.filter((node) => incoming.get(node.node_id) === 0).map((node) => node.node_id));
  const waves = [];
  let scheduled = 0;
  while (ready.size) {
    const wave = [];
    const typeCounts = new Map();
    for (const nodeId of [...ready].sort()) {
      if (wave.length >= delegatedSlots) break;
      const node = nodeMap.get(nodeId);
      const typeCount = typeCounts.get(node.agent_type_id) ?? 0;
      if (typeCount >= (typeLimits.get(node.agent_type_id) ?? 0)) continue;
      const task = taskMap.get(node.task_ref);
      if (wave.some((selectedId) => tasksConflict(task, taskMap.get(nodeMap.get(selectedId).task_ref)))) continue;
      wave.push(nodeId);
      typeCounts.set(node.agent_type_id, typeCount + 1);
    }
    if (wave.length === 0) {
      err(errors, "capacity", "graphPlan.nodes", "ready Nodes cannot fit Agent Type limits or conflict-free delegated capacity");
      break;
    }
    waves.push(wave);
    for (const nodeId of wave) {
      ready.delete(nodeId);
      scheduled += 1;
      for (const child of topology.outgoing.get(nodeId) ?? []) {
        incoming.set(child, incoming.get(child) - 1);
        if (incoming.get(child) === 0) ready.add(child);
      }
    }
  }
  if (topology.order.length === nodes.length && scheduled !== nodes.length) err(errors, "capacity", "graphPlan.nodes", "not every Node can be assigned to a capacity-aware wave");
  return waves;
}

function reachable(from, target, outgoing) {
  const pending = [from];
  const seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...(outgoing.get(id) ?? []));
  }
  return false;
}

function checkGate(gate, at, errors) {
  if (!isObject(gate)) return err(errors, "required", at, "validation gate is required");
  if (!["command", "manual", "schema", "source-check", "equivalent"].includes(gate.mode)) {
    err(errors, "enum", `${at}.mode`, "unsupported validation mode");
  }
  if (!Array.isArray(gate.steps) || gate.steps.length === 0 || gate.steps.some((step) => !isNonEmpty(step))) {
    err(errors, "required", `${at}.steps`, "must contain reproducible non-empty steps");
  }
  if (!isNonEmpty(gate.pass_condition)) err(errors, "required", `${at}.pass_condition`, "is required");
  if (!isNonEmpty(gate.evidence_contract_ref)) err(errors, "required", `${at}.evidence_contract_ref`, "is required");
  if (gate.mode === "equivalent" && !isNonEmpty(gate.reason)) err(errors, "required", `${at}.reason`, "equivalent checks require a reason");
}

const PROFILE_MODES = new Set(["lightweight", "standard", "assurance"]);
const RISK_LEVELS = new Set(["low", "medium", "high"]);
const BOUNDARY_CATEGORIES = new Set(["partition", "boundary", "precision", "overflow", "ordering", "determinism", "idempotence", "equivalence", "concurrency", "resource", "security", "compatibility"]);
const BOUNDARY_SAMPLING = new Set(["representative", "boundary-pair", "adjacent-pair", "exhaustive-declared"]);

function validateExecutionProfile(plan, nodes, tasks, errors) {
  const profile = plan.execution_profile;
  if (!isObject(profile)) return err(errors, "profile", "graphPlan.execution_profile", "is required");
  const allowed = new Set(["mode", "risk_level", "integration_strategy", "evidence_strategy", "selection_basis"]);
  for (const key of Object.keys(profile)) if (!allowed.has(key)) err(errors, "profile", `graphPlan.execution_profile.${key}`, "unsupported profile field");
  if (!PROFILE_MODES.has(profile.mode)) err(errors, "profile", "graphPlan.execution_profile.mode", "must be lightweight, standard, or assurance");
  if (!RISK_LEVELS.has(profile.risk_level)) err(errors, "profile", "graphPlan.execution_profile.risk_level", "must be low, medium, or high");
  if (!["inline", "dedicated"].includes(profile.integration_strategy)) err(errors, "profile", "graphPlan.execution_profile.integration_strategy", "must be inline or dedicated");
  if (!["combined", "separate"].includes(profile.evidence_strategy)) err(errors, "profile", "graphPlan.execution_profile.evidence_strategy", "must be combined or separate");

  const basis = profile.selection_basis;
  const basisAllowed = new Set(["selected_by", "task_size", "non_validation_node_count", "trust_boundary_count", "risk_assessment", "genuine_fan_in", "independent_integration_failure_domain"]);
  if (!isObject(basis)) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis", "must factually record model-owned profile selection");
  else {
    for (const key of Object.keys(basis)) if (!basisAllowed.has(key)) err(errors, "profile_selection", `graphPlan.execution_profile.selection_basis.${key}`, "unsupported selection fact");
    if (basis.selected_by !== "model") err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.selected_by", "profile selection is model-owned and cannot be delegated to the user");
    if (!["small", "multi-unit"].includes(basis.task_size)) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.task_size", "must be small or multi-unit");
    if (!Number.isInteger(basis.non_validation_node_count) || basis.non_validation_node_count !== nodes.filter((node) => node.node_type !== "validation").length) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.non_validation_node_count", "must equal the factual non-validation Node count");
    if (!Number.isInteger(basis.trust_boundary_count) || basis.trust_boundary_count < 0) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.trust_boundary_count", "must be a non-negative integer");
    if (!["stable", "ambiguous-or-changing"].includes(basis.risk_assessment)) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.risk_assessment", "must state whether risk is stable or ambiguous/changing");
    for (const key of ["genuine_fan_in", "independent_integration_failure_domain"]) if (typeof basis[key] !== "boolean") err(errors, "profile_selection", `graphPlan.execution_profile.selection_basis.${key}`, "must be boolean");
  }

  const nonValidation = nodes.filter((node) => node.node_type !== "validation");
  const validation = nodes.filter((node) => node.node_type === "validation");
  const actualGenuineFanIn = nodes.some((node) => node.node_type === "integration" && new Set(list(plan.edges).filter((edge) => edge.to?.node_id === node.node_id).map((edge) => edge.from?.node_id)).size >= 2);
  if (isObject(basis) && basis.genuine_fan_in !== actualGenuineFanIn) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis.genuine_fan_in", "must equal the factual Graph fan-in state");
  if (validation.length === 0) err(errors, "profile", "graphPlan.execution_profile", "every execution profile requires at least one fresh independent validator node");
  if (profile.mode === "lightweight") {
    if (profile.risk_level !== "low") err(errors, "profile", "graphPlan.execution_profile", "lightweight mode is limited to low-risk work");
    if (nonValidation.length > 4) err(errors, "profile", "graphPlan.execution_profile", "lightweight mode allows at most four non-validation nodes");
    if (validation.length !== 1) err(errors, "profile", "graphPlan.execution_profile", "lightweight mode requires exactly one validator node");
    if (profile.integration_strategy !== "inline") err(errors, "profile", "graphPlan.execution_profile.integration_strategy", "lightweight mode must use inline integration");
    if (profile.evidence_strategy !== "combined") err(errors, "profile", "graphPlan.execution_profile.evidence_strategy", "lightweight mode must combine test and lint evidence per node");
    if (basis?.task_size !== "small" || basis?.trust_boundary_count > 1 || basis?.risk_assessment !== "stable" || basis?.genuine_fan_in || basis?.independent_integration_failure_domain) err(errors, "profile_selection", "graphPlan.execution_profile.selection_basis", "lightweight requires stable low-risk small work without multi-trust-boundary or dedicated-integration facts");
  }
  if (profile.mode === "standard" && profile.risk_level === "high") err(errors, "profile", "graphPlan.execution_profile.mode", "standard mode cannot be used for high-risk work");
  const assuranceRequired = profile.risk_level === "high" || basis?.trust_boundary_count > 1 || basis?.risk_assessment === "ambiguous-or-changing";
  if (assuranceRequired) {
    if (profile.mode !== "assurance") err(errors, "profile", "graphPlan.execution_profile.mode", "high-risk, multi-trust-boundary, or ambiguous/changing-risk work requires assurance mode");
  }
  if (profile.mode === "assurance" || assuranceRequired) {
    if (validation.length < 2) err(errors, "profile", "graphPlan.execution_profile", "high-risk work requires at least two independent validator nodes");
    const focuses = new Set(tasks.filter((task) => validation.some((node) => node.task_ref === task.task_id)).map((task) => task.validation_brief?.validation_focus));
    if (!focuses.has("conformance") || !focuses.has("boundary")) err(errors, "profile", "graphPlan.execution_profile", "assurance mode requires separate conformance and boundary validator focuses");
  }
  if (profile.integration_strategy === "inline" && nodes.some((node) => node.node_type === "integration")) {
    err(errors, "profile", "graphPlan.execution_profile.integration_strategy", "inline integration cannot include a dedicated integration node");
  }
  const integrationNodes = nodes.filter((node) => node.node_type === "integration");
  if (profile.integration_strategy === "dedicated" && integrationNodes.length === 0) err(errors, "profile", "graphPlan.execution_profile.integration_strategy", "dedicated integration requires an Integration Node");
  for (const integrationNode of integrationNodes) {
    const sourceCount = new Set(list(plan.edges).filter((edge) => edge.to?.node_id === integrationNode.node_id).map((edge) => edge.from?.node_id)).size;
    if (sourceCount < 2 && basis?.independent_integration_failure_domain !== true) err(errors, "profile", `graphPlan.nodes.${integrationNode.node_id}`, "Integration requires genuine fan-in or a factually recorded independent integration failure domain");
  }
  for (const task of tasks) {
    const testRef = task?.self_validation?.test_gate?.evidence_contract_ref;
    const lintRef = task?.self_validation?.lint_gate?.evidence_contract_ref;
    if (!testRef || !lintRef) continue;
    if (profile.evidence_strategy === "combined" && testRef !== lintRef) err(errors, "profile", `tasks.${task.task_id}.self_validation`, "combined evidence strategy requires both gates to reference one evidence contract");
    if (profile.evidence_strategy === "separate" && testRef === lintRef) err(errors, "profile", `tasks.${task.task_id}.self_validation`, "separate evidence strategy requires distinct test and lint evidence contracts");
  }
}

function validateBoundaryDimension(dimension, at, errors) {
  const allowed = new Set(["id", "category", "subject", "partitions", "minimum_cases", "sampling"]);
  for (const key of Object.keys(dimension ?? {})) if (!allowed.has(key)) err(errors, "boundary_dimension", `${at}.${key}`, "unsupported boundary dimension field");
  if (!isNonEmpty(dimension?.id) || !isNonEmpty(dimension?.subject)) err(errors, "required", at, "requires id and subject");
  if (!BOUNDARY_CATEGORIES.has(dimension?.category)) err(errors, "enum", `${at}.category`, "is not a supported boundary category");
  const partitions = list(dimension?.partitions);
  if (partitions.length === 0 || partitions.some((item) => !isNonEmpty(item)) || new Set(partitions).size !== partitions.length) err(errors, "boundary_coverage", `${at}.partitions`, "requires unique factual partitions");
  if (!Number.isInteger(dimension?.minimum_cases) || dimension.minimum_cases < partitions.length) err(errors, "boundary_coverage", `${at}.minimum_cases`, "must be an integer covering at least every declared partition");
  if (!BOUNDARY_SAMPLING.has(dimension?.sampling)) err(errors, "enum", `${at}.sampling`, "is not a supported sampling strategy");
  if (["precision", "ordering"].includes(dimension?.category) && !["adjacent-pair", "exhaustive-declared"].includes(dimension?.sampling)) {
    err(errors, "boundary_coverage", `${at}.sampling`, "precision and ordering dimensions require adjacent-pair or exhaustive-declared sampling");
  }
}

function validateBasicDocuments(bundle, errors) {
  const { graphPlan, agentTypes, tasks, artifactCatalog } = bundle;
  for (const [name, document] of Object.entries({ graphPlan, agentTypes, artifactCatalog })) {
    if (!isObject(document)) err(errors, "type", name, "must be an object");
    else if (document.schema_version !== SCHEMA_VERSION) err(errors, "schema_version", `${name}.schema_version`, `must be ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(tasks)) err(errors, "type", "tasks", "must be an array");
  for (const [index, task] of list(tasks).entries()) {
    if (task?.schema_version !== SCHEMA_VERSION) err(errors, "schema_version", `tasks[${index}].schema_version`, `must be ${SCHEMA_VERSION}`);
  }
  if (graphPlan?.capacity?.hard_limit !== HARD_AGENT_LIMIT) err(errors, "capacity", "graphPlan.capacity.hard_limit", `must equal ${HARD_AGENT_LIMIT}`);
  try { resolveControlMode(graphPlan); } catch (error) { err(errors, "control_mode", "graphPlan.control_mode", error.message); }
  if (Object.hasOwn(graphPlan ?? {}, "entry_routing")) {
    const routing = graphPlan.entry_routing;
    const allowed = new Set(["schema_version", "selected_by", "caller_requested_route", "facts", "route", "validator_mode", "route_reasons", "validator_basis"]);
    if (!isObject(routing)) err(errors, "entry_routing", "graphPlan.entry_routing", "must be an object");
    else {
      for (const key of Object.keys(routing)) if (!allowed.has(key)) err(errors, "entry_routing", `graphPlan.entry_routing.${key}`, "unsupported entry routing field");
      try {
        const decision = decideEntryRoute({ schema_version: routing.schema_version, selected_by: routing.selected_by, caller_requested_route: routing.caller_requested_route, facts: routing.facts });
        if (decision.route !== "graph" || routing.route !== "graph") err(errors, "entry_routing", "graphPlan.entry_routing.route", "a Graph plan requires factual routing to select graph");
        if (routing.validator_mode !== "graph") err(errors, "entry_routing", "graphPlan.entry_routing.validator_mode", "Graph routing must use the Graph validator policy");
        if (stableStringify(routing.route_reasons) !== stableStringify(decision.route_reasons)) err(errors, "entry_routing", "graphPlan.entry_routing.route_reasons", "must equal the deterministic routing reasons");
        if (stableStringify(routing.validator_basis) !== stableStringify(decision.validator_basis)) err(errors, "entry_routing", "graphPlan.entry_routing.validator_basis", "must equal the deterministic validator basis");
        for (const field of ["route_reasons", "validator_basis"]) for (const [index, value] of list(routing[field]).entries()) validateChineseDescription(value, `graphPlan.entry_routing.${field}[${index}]`, errors);
      } catch (error) {
        err(errors, "entry_routing", "graphPlan.entry_routing", error.message);
      }
    }
  }
  try {
    const actual = effectiveCapacity(graphPlan?.capacity);
    if (graphPlan?.capacity?.effective_capacity !== actual) err(errors, "capacity", "graphPlan.capacity.effective_capacity", `must equal min(hard,runtime,permission) = ${actual}`);
  } catch (error) {
    err(errors, "capacity", "graphPlan.capacity", error.message);
  }
}

export function validateBundle(bundle, { requireApproval = false } = {}) {
  const errors = [];
  validateBasicDocuments(bundle, errors);
  validateCallerDescriptions(bundle, errors);
  const plan = bundle.graphPlan ?? {};
  const nodes = list(plan.nodes);
  const edges = list(plan.edges);
  const roles = list(bundle.agentTypes?.agent_types);
  const tasks = list(bundle.tasks);
  const contracts = list(bundle.artifactCatalog?.artifacts);
  const nodeMap = byId(nodes, "node_id", errors, "graphPlan.nodes");
  const edgeMap = byId(edges, "edge_id", errors, "graphPlan.edges");
  const roleMap = byId(roles, "agent_type_id", errors, "agentTypes.agent_types");
  const taskMap = byId(tasks, "task_id", errors, "tasks");
  const contractMap = byId(contracts, "artifact_contract_id", errors, "artifactCatalog.artifacts");
  void edgeMap;

  if (!isNonEmpty(plan.plan_id)) err(errors, "required", "graphPlan.plan_id", "is required");
  if (!Number.isInteger(plan.plan_version) || plan.plan_version < 1) err(errors, "required", "graphPlan.plan_version", "must be a positive integer");
  if (!roles.some((role) => role.validator === true)) err(errors, "validator", "agentTypes.agent_types", "must define a validator role");
  validateExecutionProfile(plan, nodes, tasks, errors);

  const referencedRoles = new Set();
  const referencedTasks = new Set();
  const taskUseCount = new Map();
  for (const [index, node] of nodes.entries()) {
    try { normalizeRetryPolicy(node.retry_policy); } catch (error) { err(errors, "retry_policy", `graphPlan.nodes[${index}].retry_policy`, error.message); }
    if (!roleMap.has(node.agent_type_id)) err(errors, "unknown_ref", `graphPlan.nodes[${index}].agent_type_id`, "unknown agent type");
    else referencedRoles.add(node.agent_type_id);
    if (!taskMap.has(node.task_ref)) err(errors, "unknown_ref", `graphPlan.nodes[${index}].task_ref`, "unknown task");
    else {
      referencedTasks.add(node.task_ref);
      taskUseCount.set(node.task_ref, (taskUseCount.get(node.task_ref) ?? 0) + 1);
    }
    if (!Array.isArray(node.input_ports) || !Array.isArray(node.output_ports)) err(errors, "required", `graphPlan.nodes[${index}]`, "input_ports and output_ports are required arrays");
    const role = roleMap.get(node.agent_type_id);
    if (node.node_type === "validation" && role && role.validator !== true) err(errors, "validator", `graphPlan.nodes[${index}]`, "validation nodes require a validator role");
    if (node.node_type !== "validation" && role?.validator === true) err(errors, "validator", `graphPlan.nodes[${index}]`, "validator roles may only own validation nodes");
  }
  for (const role of roles) if (!referencedRoles.has(role.agent_type_id)) err(errors, "unused", `agentTypes.${role.agent_type_id}`, "agent type is unused");
  const agentTypeFields = new Set(["agent_type_id", "title", "purpose", "capabilities", "allowed_tools", "permission_profile", "default_owned_scopes", "max_instances", "validator"]);
  for (const role of roles) {
    for (const key of Object.keys(role ?? {})) if (!agentTypeFields.has(key)) err(errors, "agent_type_template", `agentTypes.${role.agent_type_id}.${key}`, "Agent Type is a stateless capability/permission template and cannot carry mutable instance or conversation state");
    if (!Number.isInteger(role.max_instances) || role.max_instances < 1 || role.max_instances >= HARD_AGENT_LIMIT) err(errors, "agent_type_capacity", `agentTypes.${role.agent_type_id}.max_instances`, "must be an integer from 1 through 14");
  }
  for (const role of roles) if (role.validator === true) {
    if (role.permission_profile !== "read-only" || list(role.default_owned_scopes).length !== 0) err(errors, "validator", `agentTypes.${role.agent_type_id}`, "validator role must be read-only with no owned write scopes");
    if (list(role.allowed_tools).some((tool) => /(spawn|delegate|subagent|agent-tool)/i.test(tool))) err(errors, "validator", `agentTypes.${role.agent_type_id}.allowed_tools`, "validator role may not delegate");
  }
  for (const task of tasks) if (!referencedTasks.has(task.task_id)) err(errors, "orphan", `tasks.${task.task_id}`, "task has no node");
  for (const [taskId, count] of taskUseCount) if (count !== 1) err(errors, "mapping", `tasks.${taskId}`, "must map to exactly one node");

  const edgeForInput = new Map();
  for (const [index, edge] of edges.entries()) {
    const fromNode = nodeMap.get(edge?.from?.node_id);
    const toNode = nodeMap.get(edge?.to?.node_id);
    if (!fromNode) err(errors, "unknown_ref", `graphPlan.edges[${index}].from.node_id`, "unknown node");
    if (!toNode) err(errors, "unknown_ref", `graphPlan.edges[${index}].to.node_id`, "unknown node");
    if (edge.kind === "data") {
      if (!isNonEmpty(edge?.from?.port) || !fromNode?.output_ports?.includes(edge.from.port)) err(errors, "port", `graphPlan.edges[${index}].from.port`, "unknown output port");
      if (!isNonEmpty(edge?.to?.port) || !toNode?.input_ports?.includes(edge.to.port)) err(errors, "port", `graphPlan.edges[${index}].to.port`, "unknown input port");
      if (!contractMap.has(edge.artifact_contract_ref)) err(errors, "unknown_ref", `graphPlan.edges[${index}].artifact_contract_ref`, "unknown artifact contract");
      const key = `${edge?.to?.node_id}:${edge?.to?.port}`;
      if (!edgeForInput.has(key)) edgeForInput.set(key, []);
      edgeForInput.get(key).push(edge);
    } else if (edge.kind === "control") {
      if (edge.artifact_contract_ref || edge?.from?.port || edge?.to?.port) err(errors, "control_edge", `graphPlan.edges[${index}]`, "control edges must not bind ports or artifacts");
    } else err(errors, "enum", `graphPlan.edges[${index}].kind`, "must be data or control");
  }

  for (const [index, task] of tasks.entries()) {
    const node = nodes.find((candidate) => candidate.task_ref === task.task_id);
    if (task.node_id !== node?.node_id) err(errors, "mapping", `tasks[${index}].node_id`, "must match its node");
    if (task.agent_type_id !== node?.agent_type_id) err(errors, "mapping", `tasks[${index}].agent_type_id`, "must match node agent type");
    checkGate(task?.self_validation?.test_gate, `tasks[${index}].self_validation.test_gate`, errors);
    checkGate(task?.self_validation?.lint_gate, `tasks[${index}].self_validation.lint_gate`, errors);
    for (const [gateName, gate] of Object.entries(task?.self_validation ?? {})) {
      if (gate?.evidence_contract_ref && !contractMap.has(gate.evidence_contract_ref)) err(errors, "unknown_ref", `tasks[${index}].self_validation.${gateName}.evidence_contract_ref`, "unknown evidence contract");
      if (gate?.evidence_contract_ref && !list(task.outputs).some((output) => output.artifact_contract_ref === gate.evidence_contract_ref)) err(errors, "evidence_binding", `tasks[${index}].self_validation.${gateName}.evidence_contract_ref`, "evidence must be an output of the same task");
    }
    for (const [inputIndex, input] of list(task.inputs).entries()) {
      if (!node?.input_ports?.includes(input.port)) err(errors, "port", `tasks[${index}].inputs[${inputIndex}].port`, "not declared by node");
      if (input.source === "edge") {
        const matches = edgeForInput.get(`${node?.node_id}:${input.port}`) ?? [];
        const required = input.required !== false;
        if ((input.cardinality === "many" && required && matches.length < 1)
          || (input.cardinality !== "many" && ((required && matches.length !== 1) || (!required && matches.length > 1)))) {
          err(errors, "cardinality", `tasks[${index}].inputs[${inputIndex}]`, "edge input cardinality is not satisfied");
        }
        if (matches.some((edge) => edge.artifact_contract_ref !== input.artifact_contract_ref)) err(errors, "artifact_binding", `tasks[${index}].inputs[${inputIndex}]`, "edge artifact does not match task input");
      } else if (input.source === "external") {
        if (!isNonEmpty(input.authoritative_input_ref)) err(errors, "required", `tasks[${index}].inputs[${inputIndex}].authoritative_input_ref`, "external input requires an authoritative reference");
      } else err(errors, "enum", `tasks[${index}].inputs[${inputIndex}].source`, "must be edge or external");
    }
    for (const [outputIndex, output] of list(task.outputs).entries()) {
      if (!node?.output_ports?.includes(output.port)) err(errors, "port", `tasks[${index}].outputs[${outputIndex}].port`, "not declared by node");
      if (!contractMap.has(output.artifact_contract_ref)) err(errors, "unknown_ref", `tasks[${index}].outputs[${outputIndex}].artifact_contract_ref`, "unknown artifact contract");
    }
    const taskInputs = list(task.inputs).map((input) => input.port).sort();
    const taskOutputs = list(task.outputs).map((output) => output.port).sort();
    if (stableStringify(taskInputs) !== stableStringify(list(node?.input_ports).slice().sort())) err(errors, "port", `tasks[${index}].inputs`, "must bind every node input port exactly once");
    if (stableStringify(taskOutputs) !== stableStringify(list(node?.output_ports).slice().sort())) err(errors, "port", `tasks[${index}].outputs`, "must bind every node output port exactly once");
    const role = roleMap.get(task.agent_type_id);
    if (role?.validator) {
      validateValidatorBrief(task, `tasks[${index}]`, errors);
      if (list(task.owned_scopes).length || list(task.allowed_external_effects).length) err(errors, "validator", `tasks[${index}]`, "validator task must be read-only and have no external effects");
      for (const artifactRef of list(task.validation_brief?.artifact_refs)) if (!contractMap.has(artifactRef)) err(errors, "unknown_ref", `tasks[${index}].validation_brief.artifact_refs`, `unknown artifact contract ${artifactRef}`);
    } else {
      if (!Array.isArray(task.boundary_dimensions) || task.boundary_dimensions.length === 0) err(errors, "boundary_coverage", `tasks[${index}].boundary_dimensions`, "non-validator tasks require at least one declared boundary dimension");
      const dimensionIds = new Set();
      for (const [dimensionIndex, dimension] of list(task.boundary_dimensions).entries()) {
        validateBoundaryDimension(dimension, `tasks[${index}].boundary_dimensions[${dimensionIndex}]`, errors);
        if (dimensionIds.has(dimension?.id)) err(errors, "duplicate_id", `tasks[${index}].boundary_dimensions[${dimensionIndex}].id`, `duplicate id ${dimension?.id}`);
        dimensionIds.add(dimension?.id);
      }
    }
  }

  const terminal = new Set(list(plan.terminal_outputs));
  const terminalProducers = new Set();
  for (const [index, contract] of contracts.entries()) {
    const producerNode = nodeMap.get(contract?.producer?.node_id);
    if (!producerNode || !producerNode.output_ports?.includes(contract?.producer?.port)) err(errors, "producer", `artifactCatalog.artifacts[${index}].producer`, "must reference a declared node output port");
    const producingTasks = tasks.filter((task) => list(task.outputs).some((out) => out.artifact_contract_ref === contract.artifact_contract_id));
    if (producingTasks.length !== 1 || producingTasks[0]?.node_id !== contract?.producer?.node_id) err(errors, "producer", `artifactCatalog.artifacts[${index}]`, "must have exactly one matching task producer");
    const actualConsumers = edges.filter((edge) => edge.kind === "data" && edge.artifact_contract_ref === contract.artifact_contract_id).map((edge) => `${edge.to.node_id}:${edge.to.port}`).sort();
    const declaredConsumers = list(contract.consumers).map((consumer) => `${consumer.node_id}:${consumer.port}`).sort();
    if (stableStringify(actualConsumers) !== stableStringify(declaredConsumers)) err(errors, "consumer", `artifactCatalog.artifacts[${index}].consumers`, "must exactly match data edges");
    if (actualConsumers.length === 0 && contract.purpose !== "evidence" && !terminal.has(contract.artifact_contract_id)) err(errors, "orphan_artifact", `artifactCatalog.artifacts[${index}]`, "unconsumed non-evidence artifact must be a terminal output");
    if (terminal.has(contract.artifact_contract_id)) terminalProducers.add(contract?.producer?.node_id);
  }
  for (const terminalId of terminal) if (!contractMap.has(terminalId)) err(errors, "unknown_ref", "graphPlan.terminal_outputs", `unknown terminal artifact ${terminalId}`);

  const topology = topo(nodes, edges, errors);
  topology.waves = capacityAwareWaves(bundle, topology, errors);
  if (topology.order.length === nodes.length) {
    for (const node of nodes) {
      if (![...terminalProducers].some((producer) => reachable(node.node_id, producer, topology.outgoing))) err(errors, "orphan_node", `graphPlan.nodes.${node.node_id}`, "does not contribute to a terminal output");
    }
    for (let left = 0; left < nodes.length; left++) for (let right = left + 1; right < nodes.length; right++) {
      const a = nodes[left]; const b = nodes[right];
      if (reachable(a.node_id, b.node_id, topology.outgoing) || reachable(b.node_id, a.node_id, topology.outgoing)) continue;
      const aTask = taskMap.get(a.task_ref); const bTask = taskMap.get(b.task_ref);
      const writeConflict = list(aTask?.owned_scopes).some((x) => list(bTask?.owned_scopes).some((y) => scopesOverlap(x, y)));
      const effectConflict = list(aTask?.allowed_external_effects).some((x) => list(bTask?.allowed_external_effects).some((y) => scopesOverlap(x, y)));
      if (writeConflict || effectConflict) err(errors, "parallel_conflict", `graphPlan.nodes.${a.node_id},${b.node_id}`, "unordered nodes have overlapping write or external-effect scopes");
    }
  }

  const validationCoverage = new Set();
  const boundaryCoverage = new Map();
  for (const task of tasks) if (roleMap.get(task.agent_type_id)?.validator) {
    for (const feature of list(task.validation_brief?.feature_points)) validationCoverage.add(`feature:${feature.id}:${feature.expected_behavior}`);
    for (const module of list(task.validation_brief?.modules)) validationCoverage.add(`module:${module.name}:${list(module.paths).slice().sort().join("|")}`);
    for (const check of list(task.validation_brief?.boundary_checks)) {
      if (!boundaryCoverage.has(check.dimension_ref)) boundaryCoverage.set(check.dimension_ref, []);
      boundaryCoverage.get(check.dimension_ref).push(check);
    }
  }
  for (const task of tasks) if (!roleMap.get(task.agent_type_id)?.validator) {
    for (const feature of list(task.feature_points)) if (!validationCoverage.has(`feature:${feature.id}:${feature.expected_behavior}`)) err(errors, "validator_coverage", `tasks.${task.task_id}.feature_points.${feature.id}`, "is not covered exactly by an independent validator");
    for (const module of list(task.modules)) if (!validationCoverage.has(`module:${module.name}:${list(module.paths).slice().sort().join("|")}`)) err(errors, "validator_coverage", `tasks.${task.task_id}.modules.${module.name}`, "is not covered exactly by an independent validator");
    for (const dimension of list(task.boundary_dimensions)) {
      const ref = `${task.task_id}:${dimension.id}`;
      const checks = boundaryCoverage.get(ref) ?? [];
      const covered = checks.some((check) => check.category === dimension.category && dimension.partitions.every((partition) => list(check.partitions).includes(partition)) && check.minimum_cases >= dimension.minimum_cases);
      if (!covered) err(errors, "validator_coverage", `tasks.${task.task_id}.boundary_dimensions.${dimension.id}`, `requires a validator boundary check covering ${ref}, all partitions, and minimum cases`);
    }
  }

  let summary = null;
  try { summary = deriveSummary(bundle, topology.waves); } catch (error) { err(errors, "summary", "graphPlan.summary", error.message); }
  if (plan.summary && summary && stableStringify(plan.summary) !== stableStringify(summary)) err(errors, "summary", "graphPlan.summary", "must equal the compiler-derived summary");
  const hash = computePlanHash(bundle);
  if (plan.plan_hash && plan.plan_hash !== hash) err(errors, "hash", "graphPlan.plan_hash", "does not match canonical contract hash");
  if (requireApproval) validateApproval(bundle, hash, errors);
  return { valid: errors.length === 0, errors, hash, summary, topology };
}

function validateApproval(bundle, hash, errors) {
  if (bundle.graphPlan?.control_mode === "unattended") return;
  const approval = bundle.approval;
  if (!approvalMatches(approval, { ...bundle.graphPlan, plan_hash: hash })) {
    err(errors, "approval", "approval", "exact plan id, version, hash and capacity are not approved");
    return;
  }
  const plannedEffects = new Set(bundle.tasks.flatMap((task) => list(task.allowed_external_effects)));
  const approvedEffects = new Set(list(approval.approved_external_effects));
  for (const effect of plannedEffects) if (!approvedEffects.has(effect)) err(errors, "approval_scope", "approval.approved_external_effects", `missing planned effect ${effect}`);
  const plannedExceptions = [];
  for (const task of bundle.tasks) for (const [gate, contract] of Object.entries(task.self_validation ?? {})) {
    if (contract?.mode === "equivalent") plannedExceptions.push(`${task.task_id}:${gate}:${contract.reason}`);
  }
  const approvedExceptions = new Set(list(approval.approved_validation_exceptions).map((item) => `${item.task_id}:${item.gate}:${item.reason}`));
  for (const exception of plannedExceptions) if (!approvedExceptions.has(exception)) err(errors, "approval_scope", "approval.approved_validation_exceptions", `missing planned exception ${exception}`);
}

function validateValidatorBrief(task, at, errors) {
  const brief = task.validation_brief;
  if (!isObject(brief)) return err(errors, "validator_brief", `${at}.validation_brief`, "validator tasks require a fact-only validation brief");
  const allowed = new Set(["validation_id", "validation_focus", "feature_points", "modules", "authoritative_input_refs", "artifact_refs", "verification_steps", "boundary_checks"]);
  for (const key of Object.keys(brief)) if (!allowed.has(key)) err(errors, "validator_bias", `${at}.validation_brief.${key}`, "field is not permitted in a fact-only validator brief");
  if (biasedValidatorText(brief)) err(errors, "validator_bias", `${at}.validation_brief`, "contains narrative, inherited-context, self-assessment, repair, or conclusion steering text");
  if (!isNonEmpty(brief.validation_id)) err(errors, "required", `${at}.validation_brief.validation_id`, "is required");
  if (!["conformance", "boundary", "combined"].includes(brief.validation_focus)) err(errors, "required", `${at}.validation_brief.validation_focus`, "must be conformance, boundary, or combined");
  for (const [index, feature] of list(brief.feature_points).entries()) {
    if (!isNonEmpty(feature?.id) || !isNonEmpty(feature?.expected_behavior)) err(errors, "required", `${at}.validation_brief.feature_points[${index}]`, "requires id and expected_behavior");
    for (const key of Object.keys(feature ?? {})) if (!["id", "expected_behavior"].includes(key)) err(errors, "validator_bias", `${at}.validation_brief.feature_points[${index}].${key}`, "field is not permitted");
  }
  for (const [index, module] of list(brief.modules).entries()) {
    if (!isNonEmpty(module?.name) || !Array.isArray(module?.paths)) err(errors, "required", `${at}.validation_brief.modules[${index}]`, "requires name and paths");
    for (const key of Object.keys(module ?? {})) if (!["name", "paths"].includes(key)) err(errors, "validator_bias", `${at}.validation_brief.modules[${index}].${key}`, "field is not permitted");
  }
  for (const key of ["authoritative_input_refs", "artifact_refs", "verification_steps", "boundary_checks"]) if (!Array.isArray(brief[key])) err(errors, "required", `${at}.validation_brief.${key}`, "must be an array");
  if (Array.isArray(brief.boundary_checks) && brief.boundary_checks.length === 0) err(errors, "boundary_coverage", `${at}.validation_brief.boundary_checks`, "must declare at least one independently generated boundary or invariant check");
  for (const [index, check] of list(brief.boundary_checks).entries()) {
    const checkAt = `${at}.validation_brief.boundary_checks[${index}]`;
    for (const key of Object.keys(check ?? {})) if (!["id", "category", "dimension_ref", "partitions", "minimum_cases", "invariant", "verification_steps"].includes(key)) err(errors, "validator_bias", `${checkAt}.${key}`, "field is not permitted");
    if (!isNonEmpty(check?.id) || !isNonEmpty(check?.dimension_ref) || !isNonEmpty(check?.invariant)) err(errors, "required", checkAt, "requires id, dimension_ref, and invariant");
    if (!BOUNDARY_CATEGORIES.has(check?.category)) err(errors, "enum", `${checkAt}.category`, "is not a supported boundary category");
    if (list(check?.partitions).length === 0 || list(check?.partitions).some((item) => !isNonEmpty(item))) err(errors, "boundary_coverage", `${checkAt}.partitions`, "requires factual partitions to exercise");
    if (!Number.isInteger(check?.minimum_cases) || check.minimum_cases < list(check?.partitions).length) err(errors, "boundary_coverage", `${checkAt}.minimum_cases`, "must cover at least every declared partition");
    if (!Array.isArray(check?.verification_steps) || check.verification_steps.length === 0 || check.verification_steps.some((step) => !isNonEmpty(step))) err(errors, "required", `${checkAt}.verification_steps`, "requires at least one reproducible step");
  }
}

function validatorNodeAndTask(compiled, nodeId) {
  const node = compiled.bundle.graphPlan.nodes.find((item) => item.node_id === nodeId);
  if (!node) throw new Error(`unknown node: ${nodeId}`);
  if (node.node_type !== "validation") throw new Error(`${nodeId} is not a validation node`);
  const task = compiled.bundle.tasks.find((item) => item.task_id === node.task_ref);
  if (!task?.validation_brief) throw new Error(`${nodeId} has no validation brief`);
  return { node, task };
}

function nodeAndTask(compiled, nodeId) {
  const node = compiled.bundle.graphPlan.nodes.find((item) => item.node_id === nodeId);
  if (!node) throw new Error(`unknown node: ${nodeId}`);
  const task = compiled.bundle.tasks.find((item) => item.task_id === node.task_ref);
  if (!task) throw new Error(`${nodeId} has no Task Contract`);
  return { node, task };
}

function deriveAgentLaunchEnvelope(compiled, nodeId, agentInstanceId) {
  const { node, task } = nodeAndTask(compiled, nodeId);
  if (!isNonEmpty(agentInstanceId)) throw new Error("agent instance id is required");
  const envelope = {
    schema_version: SCHEMA_VERSION,
    runtime: "codex",
    node_id: nodeId,
    node_type: node.node_type,
    agent_type_id: node.agent_type_id,
    agent_instance_id: agentInstanceId,
    context_mode: "fresh",
    fork_turns: "none",
    inherited_turn_count: 0,
    source_contract: {
      plan_id: compiled.bundle.graphPlan.plan_id,
      plan_version: compiled.bundle.graphPlan.plan_version,
      plan_hash: compiled.hash,
      task_id: task.task_id,
    },
  };
  envelope.envelope_digest = computeAgentLaunchEnvelopeDigest(envelope);
  return envelope;
}

export function createAgentLaunchEnvelope(compiled, nodeId, options = {}) {
  const plan = { ...compiled.bundle.graphPlan, plan_hash: compiled.hash };
  if (!executionAuthorized(compiled, options.approval)) throw new Error("matching plan approval is required before creating an agent launch envelope");
  if (plan.capacity.effective_capacity <= 1) throw new Error("effective capacity 1 has no delegated Agent slot; launch fails closed");
  return deriveAgentLaunchEnvelope(compiled, nodeId, options.agentInstanceId);
}

function validateAgentLaunchReceipt(envelope, receipt, coordinatorAgentInstanceId) {
  const allowed = new Set(["schema_version", "runtime", "node_id", "agent_instance_id", "context_mode", "fork_turns", "inherited_turn_count", "host_launch_id", "host_receipt_ref", "receipt_source", "recorded_by_coordinator_agent_instance_id", "launch_envelope_digest", "receipt_digest"]);
  if (!isObject(receipt)) throw new Error("Codex agent launch receipt is required after the actual host launch");
  for (const key of Object.keys(receipt)) if (!allowed.has(key)) throw new Error(`Codex agent launch receipt contains unsupported field ${key}`);
  if (receipt.schema_version !== SCHEMA_VERSION || receipt.runtime !== "codex") throw new Error("Codex agent launch receipt must identify schema 1.1 and runtime codex");
  if (receipt.node_id !== envelope.node_id || receipt.agent_instance_id !== envelope.agent_instance_id) throw new Error("Codex agent launch receipt must match the requested Node and Agent instance");
  if (receipt.context_mode !== "fresh" || receipt.fork_turns !== "none" || receipt.inherited_turn_count !== 0) throw new Error("Codex agent launch receipt must prove context_mode fresh, fork_turns none, and zero inherited turns");
  if (!isNonEmpty(receipt.host_launch_id) || !isNonEmpty(receipt.host_receipt_ref) || receipt.receipt_source !== "codex-host-launch-result") throw new Error("Codex agent launch receipt must reference the actual Codex host launch result");
  if (receipt.recorded_by_coordinator_agent_instance_id !== coordinatorAgentInstanceId) throw new Error("Codex agent launch receipt must identify the Coordinator as recorder");
  if (receipt.launch_envelope_digest !== envelope.envelope_digest) throw new Error("Codex agent launch receipt must bind the exact launch envelope digest");
  if (!SHA256_PATTERN.test(receipt.receipt_digest) || receipt.receipt_digest !== computeAgentLaunchReceiptDigest(receipt)) throw new Error("Codex agent launch receipt digest must match its canonical content");
}

function acceptedInputArtifactBindings(compiled, nodeId, artifactRegistry) {
  const contractIds = list(compiled.bundle.graphPlan.edges)
    .filter((edge) => edge.kind === "data" && edge.to?.node_id === nodeId)
    .map((edge) => edge.artifact_contract_ref).sort();
  return contractIds.map((artifactContractId) => {
    const matches = list(artifactRegistry?.artifacts).filter((artifact) => artifact.artifact_contract_id === artifactContractId && artifact.status === "accepted");
    if (matches.length !== 1) throw new Error(`agent handoff requires exactly one accepted artifact for ${artifactContractId}`);
    const artifact = matches[0];
    if (!isNonEmpty(artifact.artifact_id) || !Number.isInteger(artifact.artifact_version) || artifact.artifact_version < 1 || !SHA256_PATTERN.test(artifact.digest)) throw new Error(`accepted artifact ${artifactContractId} lacks an exact id, version, or sha256 digest`);
    return { artifact_contract_id: artifactContractId, artifact_id: artifact.artifact_id, artifact_version: artifact.artifact_version, digest: artifact.digest };
  });
}

function deriveAgentHandoff(compiled, nodeId, artifactRegistry, { agentInstanceId, coordinatorAgentInstanceId, launchReceipt } = {}) {
  const { node, task } = nodeAndTask(compiled, nodeId);
  if (node.node_type === "validation") throw new Error("validation Nodes require the fact-only Validator handoff, not a general Task Contract handoff");
  const launchEnvelope = deriveAgentLaunchEnvelope(compiled, nodeId, agentInstanceId);
  validateAgentLaunchReceipt(launchEnvelope, launchReceipt, coordinatorAgentInstanceId);
  const handoff = {
    schema_version: SCHEMA_VERSION,
    node_id: nodeId,
    agent_instance_id: agentInstanceId,
    source_contract: structuredClone(launchEnvelope.source_contract),
    launch_context: { launch_envelope: launchEnvelope, launch_receipt: structuredClone(launchReceipt) },
    task_contract: structuredClone(task),
    authoritative_input_refs: structuredClone(task.authoritative_inputs),
    artifact_bindings: acceptedInputArtifactBindings(compiled, nodeId, artifactRegistry),
  };
  handoff.handoff_digest = computeAgentHandoffDigest(handoff);
  return handoff;
}

export function createAgentHandoff(compiled, nodeId, artifactRegistry, options = {}) {
  if (!executionAuthorized(compiled, options.approval)) throw new Error("matching plan approval is required before creating an agent handoff");
  return deriveAgentHandoff(compiled, nodeId, artifactRegistry, options);
}

function deriveValidatorLaunchEnvelope(compiled, nodeId, validatorAgentInstanceId) {
  validatorNodeAndTask(compiled, nodeId);
  return deriveAgentLaunchEnvelope(compiled, nodeId, validatorAgentInstanceId);
}

export function createValidatorLaunchEnvelope(compiled, nodeId, options = {}) {
  if (!executionAuthorized(compiled, options.approval)) throw new Error("matching plan approval is required before creating a validator launch envelope");
  return deriveValidatorLaunchEnvelope(compiled, nodeId, options.validatorAgentInstanceId);
}

function validateValidatorLaunchReceipt(envelope, receipt, coordinatorAgentInstanceId) {
  validateAgentLaunchReceipt(envelope, receipt, coordinatorAgentInstanceId);
}

function acceptedArtifactBindings(task, artifactRegistry) {
  return list(task.validation_brief.artifact_refs).slice().sort().map((artifactContractId) => {
    const matches = list(artifactRegistry?.artifacts).filter((artifact) => artifact.artifact_contract_id === artifactContractId && artifact.status === "accepted");
    if (matches.length !== 1) throw new Error(`validator handoff requires exactly one accepted artifact for ${artifactContractId}`);
    const artifact = matches[0];
    if (!isNonEmpty(artifact.artifact_id) || !Number.isInteger(artifact.artifact_version) || artifact.artifact_version < 1 || !SHA256_PATTERN.test(artifact.digest)) {
      throw new Error(`accepted artifact ${artifactContractId} lacks an exact id, version, or sha256 digest`);
    }
    return {
      artifact_contract_id: artifactContractId,
      artifact_id: artifact.artifact_id,
      artifact_version: artifact.artifact_version,
      digest: artifact.digest,
    };
  });
}

function preservedHistoricalArtifactBindings(task, artifactRegistry, recordedBindings) {
  const expectedContractIds = list(task.validation_brief.artifact_refs).slice().sort();
  if (list(recordedBindings).length !== expectedContractIds.length) throw new Error("historical validator handoff must retain exactly one binding for every declared artifact");
  return expectedContractIds.map((artifactContractId) => {
    const bindings = list(recordedBindings).filter((binding) => binding?.artifact_contract_id === artifactContractId);
    if (bindings.length !== 1) throw new Error(`historical validator handoff requires exactly one preserved artifact for ${artifactContractId}`);
    const binding = bindings[0];
    if (!isNonEmpty(binding.artifact_id) || !Number.isInteger(binding.artifact_version) || binding.artifact_version < 1 || !SHA256_PATTERN.test(binding.digest)) {
      throw new Error(`preserved artifact ${artifactContractId} lacks an exact id, version, or sha256 digest`);
    }
    const matches = list(artifactRegistry?.artifacts).filter((artifact) =>
      ["accepted", "stale", "rejected"].includes(artifact.status)
      && artifact.artifact_contract_id === artifactContractId
      && artifact.artifact_id === binding.artifact_id
      && artifact.artifact_version === binding.artifact_version
      && artifact.digest === binding.digest
    );
    if (matches.length !== 1) throw new Error(`historical validator handoff requires exactly one matching preserved artifact for ${artifactContractId}`);
    return {
      artifact_contract_id: artifactContractId,
      artifact_id: binding.artifact_id,
      artifact_version: binding.artifact_version,
      digest: binding.digest,
    };
  });
}

function deriveValidatorHandoff(compiled, nodeId, artifactRegistry, {
  validatorAgentInstanceId,
  coordinatorAgentInstanceId,
  launchReceipt,
  preservedArtifactBindings,
} = {}) {
  const { task } = validatorNodeAndTask(compiled, nodeId);
  if (!isNonEmpty(validatorAgentInstanceId) || !isNonEmpty(coordinatorAgentInstanceId)) throw new Error("validator and coordinator agent instance ids are required");
  const brief = task.validation_brief;
  const launchEnvelope = deriveAgentLaunchEnvelope(compiled, nodeId, validatorAgentInstanceId);
  validateValidatorLaunchReceipt(launchEnvelope, launchReceipt, coordinatorAgentInstanceId);
  const handoff = {
    schema_version: SCHEMA_VERSION,
    validation_id: brief.validation_id,
    node_id: nodeId,
    context_mode: "fresh",
    validator_agent_instance_id: validatorAgentInstanceId,
    coordinator_agent_instance_id: coordinatorAgentInstanceId,
    source_contract: {
      plan_id: compiled.bundle.graphPlan.plan_id,
      plan_version: compiled.bundle.graphPlan.plan_version,
      plan_hash: compiled.hash,
    },
    launch_context: {
      launch_envelope: launchEnvelope,
      launch_receipt: structuredClone(launchReceipt),
    },
    feature_points: structuredClone(brief.feature_points),
    modules: structuredClone(brief.modules),
    authoritative_input_refs: structuredClone(brief.authoritative_input_refs),
    artifact_bindings: preservedArtifactBindings === undefined
      ? acceptedArtifactBindings(task, artifactRegistry)
      : preservedHistoricalArtifactBindings(task, artifactRegistry, preservedArtifactBindings),
    verification_steps: structuredClone(brief.verification_steps),
    boundary_checks: structuredClone(brief.boundary_checks),
  };
  handoff.handoff_digest = computeValidatorHandoffDigest(handoff);
  return handoff;
}

export function createValidatorHandoff(compiled, nodeId, artifactRegistry, options = {}) {
  if (!executionAuthorized(compiled, options.approval)) throw new Error("matching plan approval is required before creating a validator handoff");
  return deriveValidatorHandoff(compiled, nodeId, artifactRegistry, options);
}

export function deriveSummary(bundle, suppliedWaves) {
  const topology = topo(list(bundle.graphPlan?.nodes), list(bundle.graphPlan?.edges), []);
  const waves = suppliedWaves ?? capacityAwareWaves(bundle, topology, []);
  const capacity = effectiveCapacity(bundle.graphPlan.capacity);
  const nodes = new Map(list(bundle.graphPlan?.nodes).map((node) => [node.node_id, node]));
  const typeLimits = new Map(list(bundle.agentTypes?.agent_types).map((agentType) => [agentType.agent_type_id, agentType.max_instances]));
  const peakWithCoordinator = Math.max(1, ...waves.map((wave) => {
    const counts = new Map();
    for (const nodeId of wave) {
      const typeId = nodes.get(nodeId)?.agent_type_id;
      counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
    }
    return 1 + [...counts].reduce((sum, [typeId, count]) => sum + Math.min(count, typeLimits.get(typeId) ?? count), 0);
  }));
  const hasParallel = waves.some((wave) => wave.length > 1);
  const hasSerial = waves.length > 1;
  return {
    agent_role_count: list(bundle.agentTypes?.agent_types).length,
    node_count: list(bundle.graphPlan?.nodes).length,
    edge_count: list(bundle.graphPlan?.edges).length,
    task_count: list(bundle.tasks).length,
    planned_artifact_count: list(bundle.artifactCatalog?.artifacts).length,
    estimated_peak_agents: Math.min(capacity, peakWithCoordinator),
    execution_shape: hasParallel && hasSerial ? "hybrid" : hasParallel ? "parallel" : "serial",
    orchestration_profile: bundle.graphPlan.execution_profile?.mode,
  };
}

export function compileBundle(bundle, options = {}) {
  const result = validateBundle(bundle, options);
  if (!result.valid) throw new ContractError(result.errors);
  const normalizedBundle = structuredClone(bundle);
  normalizedBundle.graphPlan.nodes = normalizedBundle.graphPlan.nodes.map((node) => ({ ...node, retry_policy: normalizeRetryPolicy(node.retry_policy) }));
  return { ...result, bundle: normalizedBundle };
}

export function approvalMatches(approval, plan) {
  return approval?.status === "approved"
    && approval.plan_id === plan.plan_id
    && approval.plan_version === plan.plan_version
    && approval.plan_hash === plan.plan_hash
    && Number.isInteger(approval.approved_capacity)
    && approval.approved_capacity >= plan.capacity.effective_capacity;
}

export function executionAuthorized(compiled, approval = compiled?.bundle?.approval) {
  if (resolveControlMode(compiled?.bundle?.graphPlan) === "unattended") return true;
  return approvalMatches(approval, { ...compiled.bundle.graphPlan, plan_hash: compiled.hash });
}

function approvalScopeFromBundle(bundle) {
  const approvedExternalEffects = [...new Set(list(bundle.tasks).flatMap((task) => list(task.allowed_external_effects)))].sort();
  const approvedValidationExceptions = [];
  for (const task of list(bundle.tasks)) for (const [gate, contract] of Object.entries(task.self_validation ?? {})) {
    if (contract?.mode === "equivalent") approvedValidationExceptions.push({ task_id: task.task_id, gate, reason: contract.reason });
  }
  approvedValidationExceptions.sort((a, b) => `${a.task_id}:${a.gate}:${a.reason}`.localeCompare(`${b.task_id}:${b.gate}:${b.reason}`));
  return { approvedExternalEffects, approvedValidationExceptions };
}

export function resolveBareApproval(reply, candidates, { approvedBy = "user", approvedAt = new Date().toISOString() } = {}) {
  if (reply !== "批准") throw new Error("approval reply must be the exact token 批准");
  if (!Array.isArray(candidates) || candidates.length !== 1) throw new Error("bare approval requires exactly one current displayed plan candidate");
  const bundle = candidates[0]?.bundle ?? candidates[0];
  if (!isObject(bundle?.graphPlan)) throw new Error("approval candidate must contain a Graph bundle");
  if (resolveControlMode(bundle.graphPlan) === "unattended") throw new Error("unattended plans do not accept or create plan approval records");
  if (!isNonEmpty(bundle.graphPlan.plan_hash) || bundle.graphPlan.plan_hash !== computePlanHash(bundle)) throw new Error("bare approval candidate is stale or changed from its displayed canonical hash");
  const compiled = compileBundle(bundle);
  const plan = bundle.graphPlan;
  const pending = bundle.approval;
  if (plan.status !== "awaiting_user_approval" || pending?.status !== "awaiting_user_approval") throw new Error("bare approval requires one plan currently awaiting user approval");
  if (pending.plan_id !== plan.plan_id || pending.plan_version !== plan.plan_version || pending.plan_hash !== compiled.hash) throw new Error("pending approval record does not match the current plan identity");
  if (!Number.isInteger(pending.approved_capacity) || pending.approved_capacity < plan.capacity.effective_capacity) throw new Error("pending approval capacity does not cover the current plan");
  const scope = approvalScopeFromBundle(bundle);
  if (stableStringify(list(pending.approved_external_effects).slice().sort()) !== stableStringify(scope.approvedExternalEffects)) throw new Error("pending approval external effects are stale or ambiguous");
  const pendingExceptions = list(pending.approved_validation_exceptions).slice().sort((a, b) => `${a.task_id}:${a.gate}:${a.reason}`.localeCompare(`${b.task_id}:${b.gate}:${b.reason}`));
  if (stableStringify(pendingExceptions) !== stableStringify(scope.approvedValidationExceptions)) throw new Error("pending approval validation exceptions are stale or ambiguous");
  if (!isNonEmpty(approvedBy) || Number.isNaN(Date.parse(approvedAt))) throw new Error("approval actor and timestamp are required");
  return {
    ...structuredClone(pending),
    status: "approved",
    approved_by: approvedBy,
    approved_at: approvedAt,
    approval_method: "exact-bare-token",
    approval_token: "批准",
  };
}

export function assertPlanTransition(from, to) {
  if (!PLAN_TRANSITIONS[from]?.includes(to)) throw new Error(`illegal plan transition: ${from} -> ${to}`);
}

export function assertNodeTransition(from, to) {
  if (!NODE_TRANSITIONS[from]?.includes(to)) throw new Error(`illegal node transition: ${from} -> ${to}`);
}

export function createExecutionState(compiled) {
  const controlMode = resolveControlMode(compiled.bundle.graphPlan);
  return {
    schema_version: SCHEMA_VERSION,
    execution_run_id: `${compiled.bundle.graphPlan.plan_id}-v${compiled.bundle.graphPlan.plan_version}`,
    plan_status: controlMode === "unattended" ? "graph_validated" : "awaiting_user_approval",
    control_mode: controlMode,
    plan_hash: compiled.hash,
    interventions: [],
    nodes: Object.fromEntries(compiled.bundle.graphPlan.nodes.map((node) => [node.node_id, { status: "blocked", attempt: 0 }])),
  };
}

function dependencyEligibleNodeIds(compiled, state, approval, artifactRegistry) {
  const plan = { ...compiled.bundle.graphPlan, plan_hash: compiled.hash };
  if (!executionAuthorized(compiled, approval) || state.plan_status === "user_intervention_required") return [];
  const acceptedArtifacts = new Set(list(artifactRegistry.artifacts).filter((artifact) => artifact.status === "accepted").map((artifact) => artifact.artifact_contract_id));
  const predecessors = new Map(plan.nodes.map((node) => [node.node_id, []]));
  for (const edge of plan.edges) predecessors.get(edge.to.node_id)?.push(edge);
  return plan.nodes.map((node) => node.node_id).sort().filter((nodeId) => {
    if (!["blocked", "failed", "stale", "ready"].includes(state.nodes?.[nodeId]?.status)) return false;
    return predecessors.get(nodeId).every((edge) => {
      const upstream = state.nodes?.[edge.from.node_id]?.status;
      return ["accepted", "integrated"].includes(upstream)
        && (edge.kind !== "data" || acceptedArtifacts.has(edge.artifact_contract_ref));
    });
  });
}

export function readyNodeIds(compiled, state, approval, artifactRegistry = { artifacts: [] }, nodeRunRegistry = { entries: [] }) {
  const plan = { ...compiled.bundle.graphPlan, plan_hash: compiled.hash };
  const candidates = dependencyEligibleNodeIds(compiled, state, approval, artifactRegistry);
  const activeRuns = list(nodeRunRegistry?.entries).filter((run) => run.status === "active");
  const activeAgentIds = new Set(activeRuns.map((run) => run.agent_instance_id));
  const slots = plan.capacity.effective_capacity - 1 - activeAgentIds.size;
  if (slots <= 0) return [];
  const nodeMap = new Map(plan.nodes.map((node) => [node.node_id, node]));
  const taskMap = new Map(compiled.bundle.tasks.map((task) => [task.task_id, task]));
  const typeLimits = new Map(compiled.bundle.agentTypes.agent_types.map((agentType) => [agentType.agent_type_id, agentType.max_instances]));
  const typeCounts = new Map();
  for (const run of activeRuns) typeCounts.set(run.agent_type_id, (typeCounts.get(run.agent_type_id) ?? 0) + 1);
  const activeTasks = activeRuns.map((run) => taskMap.get(nodeMap.get(run.node_id)?.task_ref)).filter(Boolean);
  const selected = [];
  for (const nodeId of candidates) {
    if (selected.length >= slots) break;
    const node = nodeMap.get(nodeId);
    const task = taskMap.get(node.task_ref);
    const typeCount = typeCounts.get(node.agent_type_id) ?? 0;
    if (typeCount >= (typeLimits.get(node.agent_type_id) ?? 0)) continue;
    if (activeTasks.some((activeTask) => tasksConflict(task, activeTask))) continue;
    if (selected.some((selectedId) => tasksConflict(task, taskMap.get(nodeMap.get(selectedId).task_ref)))) continue;
    selected.push(nodeId);
    typeCounts.set(node.agent_type_id, typeCount + 1);
  }
  return selected;
}

export function markReadyNodes(compiled, state, approval, artifactRegistry = { artifacts: [] }, nodeRunRegistry = { entries: [] }) {
  const eligible = dependencyEligibleNodeIds(compiled, state, approval, artifactRegistry);
  for (const nodeId of eligible) {
    if (state.nodes[nodeId].status !== "ready") {
      assertNodeTransition(state.nodes[nodeId].status, "ready");
      state.nodes[nodeId].status = "ready";
    }
  }
  if (eligible.length && state.plan_status === "awaiting_user_approval" && resolveControlMode(compiled.bundle.graphPlan) === "approval") state.plan_status = "approved";
  if (eligible.length && state.plan_status === "graph_validated" && resolveControlMode(compiled.bundle.graphPlan) === "unattended") state.plan_status = "running";
  return readyNodeIds(compiled, state, approval, artifactRegistry, nodeRunRegistry);
}

export function activateNode(compiled, state, approval, nodeRunRegistry, nodeId, agentInstanceId, artifactRegistry = { artifacts: [] }, launchReceipt = null) {
  const plan = { ...compiled.bundle.graphPlan, plan_hash: compiled.hash };
  if (!executionAuthorized(compiled, approval) || state.plan_hash !== compiled.hash) throw new Error("matching plan approval is required before activation");
  if (plan.capacity.effective_capacity <= 1) throw new Error("effective capacity 1 has no delegated Agent slot; execution fails closed because every Node, including Validators, must use a fresh instance distinct from the Coordinator");
  if (state.nodes?.[nodeId]?.status !== "ready") throw new Error(`${nodeId} is not ready`);
  if (!isNonEmpty(agentInstanceId)) throw new Error("agent instance id is required");
  const coordinator = nodeRunRegistry.coordinator_agent_instance_id;
  if (!isNonEmpty(coordinator)) throw new Error("node run registry must identify the coordinator agent");
  const node = plan.nodes.find((item) => item.node_id === nodeId);
  if (agentInstanceId === coordinator) throw new Error("every Node Agent instance must be distinct from the Coordinator");
  const priorIdentityRuns = list(nodeRunRegistry.entries).filter((run) => run.agent_instance_id === agentInstanceId);
  if (priorIdentityRuns.some((run) => run.node_id !== nodeId)) throw new Error("every different Node must use a distinct Agent instance across the full execution-run history");
  const attempt = state.nodes[nodeId].attempt + 1;
  if (priorIdentityRuns.length) {
    throw new Error("every retry and resumed attempt requires a fresh Agent instance");
  }
  if (node.node_type === "validation") {
    const task = compiled.bundle.tasks.find((item) => item.task_id === node.task_ref);
    const producerAgentIds = new Set(acceptedArtifactBindings(task, artifactRegistry).map((binding) => list(artifactRegistry.artifacts).find((artifact) =>
      artifact.status === "accepted"
      && artifact.artifact_contract_id === binding.artifact_contract_id
      && artifact.artifact_id === binding.artifact_id
      && artifact.artifact_version === binding.artifact_version
      && artifact.digest === binding.digest
    )?.producer?.agent_instance_id));
    if (producerAgentIds.has(agentInstanceId)) throw new Error("validator agent instance must be distinct from every accepted artifact producer under validation");
  }
  const activeRuns = list(nodeRunRegistry.entries).filter((run) => run.status === "active");
  const agentType = list(compiled.bundle.agentTypes?.agent_types).find((item) => item.agent_type_id === node.agent_type_id);
  const activeOfTypeBeforeLaunch = new Set(activeRuns.filter((run) => run.agent_type_id === node.agent_type_id).map((run) => run.agent_instance_id));
  if (activeOfTypeBeforeLaunch.size >= agentType.max_instances) throw new Error(`activation would exceed Agent Type ${node.agent_type_id} max_instances ${agentType.max_instances}`);
  const validatorHandoff = node.node_type === "validation" ? createValidatorHandoff(compiled, nodeId, artifactRegistry, {
    validatorAgentInstanceId: agentInstanceId,
    coordinatorAgentInstanceId: coordinator,
    launchReceipt,
    approval,
  }) : null;
  const agentHandoff = node.node_type === "validation" ? null : createAgentHandoff(compiled, nodeId, artifactRegistry, {
    agentInstanceId, coordinatorAgentInstanceId: coordinator, launchReceipt, approval,
  });
  if (!readyNodeIds(compiled, state, approval, artifactRegistry, nodeRunRegistry).includes(nodeId)) throw new Error(`${nodeId} does not fit the current deterministic capacity, Agent Type, or conflict-aware dispatch subset`);
  const active = new Set(activeRuns.map((run) => run.agent_instance_id));
  active.add(coordinator);
  active.add(agentInstanceId);
  if (active.size > plan.capacity.effective_capacity) throw new Error("activation would exceed effective agent capacity");
  const activeOfType = new Set(activeRuns.filter((run) => run.agent_type_id === node.agent_type_id).map((run) => run.agent_instance_id));
  activeOfType.add(agentInstanceId);
  if (activeOfType.size > agentType.max_instances) throw new Error(`activation would exceed Agent Type ${node.agent_type_id} max_instances ${agentType.max_instances}`);
  assertNodeTransition("ready", "active");
  state.nodes[nodeId] = { status: "active", attempt };
  state.plan_status = "running";
  const entry = {
    node_run_id: `${state.execution_run_id}-${nodeId}-a${attempt}`,
    node_id: nodeId,
    attempt,
    agent_instance_id: agentInstanceId,
    agent_type_id: node.agent_type_id,
    status: "active",
    launch_context: structuredClone((agentHandoff ?? validatorHandoff).launch_context),
    input_artifacts: (agentHandoff?.artifact_bindings ?? validatorHandoff.artifact_bindings).map((binding) => ({ ...binding })), output_artifacts: [], self_checks: [],
  };
  if (agentHandoff) entry.agent_handoff = agentHandoff;
  if (node.node_type === "validation") {
    entry.validator_handoff = validatorHandoff;
    if (stableStringify(entry.input_artifacts) !== stableStringify(entry.validator_handoff.artifact_bindings)) throw new Error("Validator task and factual handoffs disagree on exact upstream Artifact identities");
  }
  nodeRunRegistry.entries.push(entry);
  return entry;
}

export function validateRuntimeRegistries(compiled, artifactRegistry, nodeRunRegistry, approval = compiled.bundle.approval) {
  const errors = [];
  const contractMap = new Map(compiled.bundle.artifactCatalog.artifacts.map((item) => [item.artifact_contract_id, item]));
  const contracts = new Set(contractMap.keys());
  const nodeMap = new Map(compiled.bundle.graphPlan.nodes.map((item) => [item.node_id, item]));
  const nodeRuns = byId(list(nodeRunRegistry?.entries), "node_run_id", errors, "nodeRunRegistry.entries");
  const versions = new Set();
  for (const [index, artifact] of list(artifactRegistry?.artifacts).entries()) {
    if (!contracts.has(artifact.artifact_contract_id)) err(errors, "unknown_ref", `artifactRegistry.artifacts[${index}].artifact_contract_id`, "unknown contract");
    if (!nodeRuns.has(artifact?.producer?.node_run_id)) err(errors, "unknown_ref", `artifactRegistry.artifacts[${index}].producer.node_run_id`, "unknown node run");
    const run = nodeRuns.get(artifact?.producer?.node_run_id);
    const contract = contractMap.get(artifact.artifact_contract_id);
    if (run && (run.node_id !== artifact?.producer?.node_id || run.attempt !== artifact?.producer?.attempt || run.agent_instance_id !== artifact?.producer?.agent_instance_id)) err(errors, "provenance", `artifactRegistry.artifacts[${index}].producer`, "must match the producing node run");
    if (contract && contract.producer.node_id !== artifact?.producer?.node_id) err(errors, "provenance", `artifactRegistry.artifacts[${index}].producer.node_id`, "must match the artifact contract producer");
    if (!SHA256_PATTERN.test(artifact.digest)) err(errors, "digest", `artifactRegistry.artifacts[${index}].digest`, "exact lowercase sha256 digest required");
    const key = `${artifact.artifact_contract_id}@${artifact.artifact_version}`;
    if (versions.has(key)) err(errors, "duplicate_version", `artifactRegistry.artifacts[${index}]`, `duplicate ${key}`);
    versions.add(key);
  }
  const attemptKeys = new Set();
  const coordinatorAgentId = nodeRunRegistry?.coordinator_agent_instance_id;
  const runsByAgent = new Map();
  const validationNodesByAgent = new Map();
  for (const run of list(nodeRunRegistry?.entries)) {
    if (!runsByAgent.has(run.agent_instance_id)) runsByAgent.set(run.agent_instance_id, []);
    runsByAgent.get(run.agent_instance_id).push(run);
    if (nodeMap.get(run.node_id)?.node_type !== "validation") continue;
    if (!validationNodesByAgent.has(run.agent_instance_id)) validationNodesByAgent.set(run.agent_instance_id, new Set());
    validationNodesByAgent.get(run.agent_instance_id).add(run.node_id);
  }
  for (const [index, run] of list(nodeRunRegistry?.entries).entries()) {
    const node = nodeMap.get(run.node_id);
    if (!node) err(errors, "unknown_ref", `nodeRunRegistry.entries[${index}].node_id`, "unknown node");
    else if (node.agent_type_id !== run.agent_type_id) err(errors, "provenance", `nodeRunRegistry.entries[${index}].agent_type_id`, "must match node agent type");
    const attemptKey = `${run.node_id}@${run.attempt}`;
    if (attemptKeys.has(attemptKey)) err(errors, "duplicate_attempt", `nodeRunRegistry.entries[${index}]`, `duplicate ${attemptKey}`);
    attemptKeys.add(attemptKey);
    const at = `nodeRunRegistry.entries[${index}]`;
    if (run.agent_instance_id === coordinatorAgentId) err(errors, "agent_instance_isolation", `${at}.agent_instance_id`, "every Node Agent instance must be distinct from the Coordinator");
    const identityRuns = runsByAgent.get(run.agent_instance_id) ?? [];
    if (new Set(identityRuns.map((item) => item.node_id)).size > 1) err(errors, "agent_instance_isolation", `${at}.agent_instance_id`, "every different Node must use a distinct Agent instance across full execution-run history");
    const sameNodeRuns = identityRuns.filter((item) => item.node_id === run.node_id).sort((a, b) => a.attempt - b.attempt);
    const prior = sameNodeRuns.findLast((item) => item.attempt < run.attempt);
    if (prior) err(errors, "agent_instance_reuse", `${at}.agent_instance_id`, "every retry and resumed attempt requires a fresh Agent instance");
    if (node?.node_type !== "validation") validateAgentHandoff(compiled, node, run, artifactRegistry, coordinatorAgentId, at, errors);
    if (node?.node_type === "validation") {
      if (run.agent_instance_id === coordinatorAgentId) err(errors, "validator_independence", `${at}.agent_instance_id`, "validator must be distinct from the coordinator and every non-validation agent in the execution run");
      if (validationNodesByAgent.get(run.agent_instance_id)?.size > 1) err(errors, "validator_independence", `${at}.agent_instance_id`, "validator agent instance may serve retries of one validation node only, never distinct validation nodes");
      validateValidatorHandoff(compiled, node, run, artifactRegistry, coordinatorAgentId, at, errors);
      if (["submitted", "accepted", "integrated"].includes(run.status)) validateValidationObservations(compiled, node, run, at, errors);
    }
  }
  for (const run of list(nodeRunRegistry?.entries)) {
    const node = nodeMap.get(run.node_id);
    if (node?.node_type !== "validation") continue;
    for (const binding of list(run.validator_handoff?.artifact_bindings)) {
      const artifact = list(artifactRegistry?.artifacts).find((candidate) =>
        candidate.artifact_contract_id === binding.artifact_contract_id
        && candidate.artifact_id === binding.artifact_id
        && candidate.artifact_version === binding.artifact_version
        && candidate.digest === binding.digest
      );
      if (artifact?.producer?.agent_instance_id === run.agent_instance_id) err(errors, "validator_independence", `nodeRunRegistry.${run.node_run_id}`, `validator also produced ${binding.artifact_contract_id}`);
    }
  }
  const activeAgents = new Set(list(nodeRunRegistry?.entries).filter((run) => run.status === "active").map((run) => run.agent_instance_id));
  activeAgents.add(nodeRunRegistry?.coordinator_agent_instance_id ?? "__coordinator__");
  const capacity = compiled.bundle.graphPlan.capacity.effective_capacity;
  if (activeAgents.size > capacity) err(errors, "capacity", "nodeRunRegistry.entries", "active agents including coordinator exceed effective capacity");
  for (const agentType of list(compiled.bundle.agentTypes?.agent_types)) {
    const activeOfType = new Set(list(nodeRunRegistry?.entries).filter((run) => run.status === "active" && run.agent_type_id === agentType.agent_type_id).map((run) => run.agent_instance_id));
    if (activeOfType.size > agentType.max_instances) err(errors, "agent_type_capacity", "nodeRunRegistry.entries", `active Agent Type ${agentType.agent_type_id} instances exceed max_instances ${agentType.max_instances}`);
  }
  return { valid: errors.length === 0, errors };
}

function validateAgentHandoff(compiled, node, run, artifactRegistry, coordinatorAgentId, at, errors) {
  const handoff = run.agent_handoff;
  if (!isObject(handoff)) return err(errors, "agent_handoff", `${at}.agent_handoff`, "every Node run requires a deterministic task-local handoff and actual host launch receipt");
  if (!SHA256_PATTERN.test(handoff.handoff_digest) || handoff.handoff_digest !== computeAgentHandoffDigest(handoff)) err(errors, "agent_handoff_digest", `${at}.agent_handoff.handoff_digest`, "must match canonical handoff content");
  let expected;
  try {
    expected = deriveAgentHandoff(compiled, node.node_id, artifactRegistry, {
      agentInstanceId: run.agent_instance_id,
      coordinatorAgentInstanceId: coordinatorAgentId,
      launchReceipt: handoff.launch_context?.launch_receipt,
    });
  } catch (error) {
    err(errors, "agent_context", `${at}.agent_handoff`, error.message);
    return;
  }
  if (stableStringify(handoff) !== stableStringify(expected)) err(errors, "agent_handoff", `${at}.agent_handoff`, "must equal the deterministic handoff derived only from its Task Contract, authoritative inputs, exact upstream Artifacts, scope, gates, and approved effects");
  if (stableStringify(run.launch_context) !== stableStringify(handoff.launch_context)) err(errors, "agent_context", `${at}.launch_context`, "must match the digest-bound handoff launch context");
  if (stableStringify(run.input_artifacts) !== stableStringify(handoff.artifact_bindings)) err(errors, "artifact_binding", `${at}.input_artifacts`, "must exactly match accepted upstream Artifact identities");
}

function validateValidatorHandoff(compiled, node, run, artifactRegistry, coordinatorAgentId, at, errors) {
  const handoff = run.validator_handoff;
  if (!isObject(handoff)) return err(errors, "validator_handoff", `${at}.validator_handoff`, "validator runs require a canonical fresh-context handoff");
  if (handoff.context_mode !== "fresh") err(errors, "validator_context", `${at}.validator_handoff.context_mode`, "must be fresh and contain no parent conversation history");
  if (biasedValidatorText(handoff)) err(errors, "validator_bias", `${at}.validator_handoff`, "contains narrative, inherited-context, self-assessment, repair, or conclusion steering text");
  if (!SHA256_PATTERN.test(handoff.handoff_digest) || handoff.handoff_digest !== computeValidatorHandoffDigest(handoff)) {
    err(errors, "validator_handoff_digest", `${at}.validator_handoff.handoff_digest`, "must match the canonical handoff content digest");
  }
  let expected;
  try {
    const historical = ["stale", "failed", "cancelled"].includes(run.status);
    expected = deriveValidatorHandoff(compiled, node.node_id, artifactRegistry, {
      validatorAgentInstanceId: run.agent_instance_id,
      coordinatorAgentInstanceId: coordinatorAgentId,
      launchReceipt: handoff.launch_context?.launch_receipt,
      ...(historical ? { preservedArtifactBindings: handoff.artifact_bindings } : {}),
    });
  } catch (error) {
    err(errors, "artifact_binding", `${at}.validator_handoff.artifact_bindings`, error.message);
    return;
  }
  if (stableStringify(handoff) !== stableStringify(expected)) err(errors, "validator_handoff", `${at}.validator_handoff`, "must equal the deterministic factual handoff derived from approved contracts and exact accepted artifacts");
  if (stableStringify(run.launch_context) !== stableStringify(handoff.launch_context)) err(errors, "validator_context", `${at}.launch_context`, "must match the digest-bound factual Validator launch context");
  if (stableStringify(run.input_artifacts) !== stableStringify(handoff.artifact_bindings)) err(errors, "artifact_binding", `${at}.input_artifacts`, "must exactly match the handoff artifact ids, versions, and digests");
}

function validateValidationObservations(compiled, node, run, at, errors) {
  const task = compiled.bundle.tasks.find((item) => item.task_id === node.task_ref);
  const declared = new Map(list(task?.validation_brief?.boundary_checks).map((check) => [check.id, check]));
  const observations = list(run.validation_observations);
  const observedIds = new Set();
  for (const [index, observation] of observations.entries()) {
    const observationAt = `${at}.validation_observations[${index}]`;
    const check = declared.get(observation?.boundary_check_id);
    if (!check) {
      err(errors, "validation_evidence", `${observationAt}.boundary_check_id`, "does not reference a declared boundary check");
      continue;
    }
    if (observedIds.has(check.id)) err(errors, "validation_evidence", `${observationAt}.boundary_check_id`, "duplicate boundary observation");
    observedIds.add(check.id);
    if (observation.dimension_ref !== check.dimension_ref) err(errors, "validation_evidence", `${observationAt}.dimension_ref`, "must match the declared dimension reference");
    const cases = list(observation.cases);
    if (cases.length < check.minimum_cases) err(errors, "validation_evidence", `${observationAt}.cases`, `requires at least ${check.minimum_cases} generated cases`);
    const coveredPartitions = new Set(cases.map((item) => item?.partition));
    for (const partition of check.partitions) if (!coveredPartitions.has(partition)) err(errors, "validation_evidence", `${observationAt}.cases`, `missing generated case for partition ${partition}`);
    for (const [caseIndex, generated] of cases.entries()) {
      const caseAt = `${observationAt}.cases[${caseIndex}]`;
      for (const field of ["case_id", "partition", "generated_input_or_fixture_ref", "expected_fact", "observed_fact", "evidence_ref"]) if (!isNonEmpty(generated?.[field])) err(errors, "validation_evidence", `${caseAt}.${field}`, "is required");
      if (!["passed", "failed"].includes(generated?.status)) err(errors, "validation_evidence", `${caseAt}.status`, "must be passed or failed");
      if (["accepted", "integrated"].includes(run.status) && generated?.status !== "passed") err(errors, "validation_evidence", `${caseAt}.status`, "accepted validator runs require every generated case to pass");
    }
  }
  for (const checkId of declared.keys()) if (!observedIds.has(checkId)) err(errors, "validation_evidence", `${at}.validation_observations`, `missing observation for ${checkId}`);
  if (!Array.isArray(run.coverage_gaps)) err(errors, "validation_evidence", `${at}.coverage_gaps`, "must be an array, empty only when no factual gaps remain");
  else if (["accepted", "integrated"].includes(run.status) && run.coverage_gaps.length > 0) err(errors, "validation_evidence", `${at}.coverage_gaps`, "accepted validator runs cannot retain coverage gaps");
}

export function assertNodeSubmission(task, nodeRun, artifactRegistry) {
  const checks = new Map(list(nodeRun.self_checks).map((check) => [check.gate, check]));
  for (const gate of ["test_gate", "lint_gate"]) {
    const check = checks.get(gate);
    if (check?.status !== "passed" || !isNonEmpty(check.evidence_ref)) throw new Error(`${gate} has not passed with evidence`);
  }
  const artifacts = list(artifactRegistry.artifacts);
  for (const output of task.outputs) {
    if (!artifacts.some((item) => item.artifact_contract_id === output.artifact_contract_ref && item.producer?.node_run_id === nodeRun.node_run_id && ["submitted", "accepted"].includes(item.status))) {
      throw new Error(`missing submitted output ${output.artifact_contract_ref}`);
    }
  }
}

function descendantIds(compiled, nodeId) {
  const result = [];
  const pending = [...(compiled.topology.outgoing.get(nodeId) ?? [])];
  const seen = new Set();
  while (pending.length) {
    const id = pending.shift();
    if (seen.has(id)) continue;
    seen.add(id); result.push(id);
    pending.push(...(compiled.topology.outgoing.get(id) ?? []));
  }
  return result;
}

function latestNodeRun(nodeRunRegistry, nodeId) {
  return list(nodeRunRegistry?.entries).filter((run) => run.node_id === nodeId).sort((a, b) => b.attempt - a.attempt)[0];
}

export function formatInterventionNotice(details) {
  const paused = details.paused_descendants.length ? details.paused_descendants.join(", ") : "none";
  const artifacts = details.preserved_artifacts.length ? details.preserved_artifacts.join(", ") : "none";
  const reason = redactFailureReason(details.reason);
  return `Node ${details.node_id} needs user intervention after ${details.attempts} attempt(s). Category: ${details.category}. Reason: ${reason}. Paused: ${paused}. Preserved artifacts: ${artifacts}. Actions: continue, revise, cancel, corrective-input.`;
}

export function recordNodeFailure(compiled, state, nodeRunRegistry, artifactRegistry, nodeId, failure, { recordedAt } = {}) {
  const node = compiled.bundle.graphPlan.nodes.find((item) => item.node_id === nodeId);
  const nodeState = state.nodes?.[nodeId];
  const run = latestNodeRun(nodeRunRegistry, nodeId);
  if (!node || !nodeState || !run) throw new Error(`cannot record failure for unknown or unstarted Node ${nodeId}`);
  if (run.status !== "active" && run.status !== "submitted") throw new Error(`Node ${nodeId} has no active or submitted attempt to fail`);
  const policy = normalizeRetryPolicy(node.retry_policy);
  const category = classifyFailure(failure);
  const fingerprint = failureFingerprint(failure);
  const priorFailures = list(nodeRunRegistry.entries).filter((item) => item.node_id === nodeId && item.attempt < run.attempt && item.failure).sort((a, b) => b.attempt - a.attempt);
  let consecutive = 1;
  for (const prior of priorFailures) {
    if (prior.failure.fingerprint !== fingerprint) break;
    consecutive += 1;
  }
  let decision = "automatic-retry";
  let decisionReason = "retryable-below-limits";
  if (category === "non-retryable") { decision = "user-intervention"; decisionReason = "non-retryable"; }
  else if (category === "user-action-required") {
    const code = String(failure?.code ?? failure?.type ?? "").toLowerCase();
    const recognizedUserActionCode = /^(external[_-]?state|corrective[_-]?input|user[_-]?input|credential[_-]?refresh)$/.test(code);
    decision = "user-intervention";
    decisionReason = failure?.category === "user-action-required" || (!Object.hasOwn(failure ?? {}, "category") && recognizedUserActionCode)
      ? "user-action-required"
      : "unknown-failure";
  }
  else if (run.attempt >= policy.max_attempts) { decision = "user-intervention"; decisionReason = "maximum-attempts-exhausted"; }
  else if (consecutive >= policy.consecutive_equivalent_failure_limit) { decision = "user-intervention"; decisionReason = "equivalent-failure-threshold-reached"; }
  const failureDecision = {
    category,
    reason: redactFailureReason(failure?.reason ?? failure?.message ?? failure?.error),
    fingerprint,
    consecutive_equivalent_failures: consecutive,
    decision,
    decision_reason: decisionReason,
    ...(recordedAt ? { recorded_at: recordedAt } : {}),
  };
  run.status = "failed";
  run.failure = failureDecision;
  if (recordedAt) run.ended_at = recordedAt;
  state.nodes[nodeId] = { ...nodeState, status: decision === "automatic-retry" ? "ready" : "user_intervention_required", attempt: run.attempt, retry_policy: policy, retry_decision: failureDecision };
  if (decision === "automatic-retry") return { ...failureDecision, retry_policy: policy, next_attempt: run.attempt + 1 };

  const descendants = descendantIds(compiled, nodeId);
  const pausedDescendants = [];
  for (const id of descendants) {
    const current = state.nodes[id];
    if (!current || ["accepted", "integrated", "paused", "skipped", "cancelled"].includes(current.status)) continue;
    state.nodes[id] = { ...current, status: "paused", paused_by: nodeId, status_before_pause: current.status };
    pausedDescendants.push(id);
    for (const descendantRun of list(nodeRunRegistry.entries).filter((item) => item.node_id === id && item.status === "active")) descendantRun.status = "paused";
  }
  state.plan_status = "user_intervention_required";
  state.intervention = { node_id: nodeId, reason: decisionReason, attempts: run.attempt, paused_descendants: pausedDescendants };
  const preserved = list(artifactRegistry?.artifacts).filter((artifact) => artifact.producer?.node_id === nodeId).map((artifact) => artifact.artifact_id).filter(Boolean).sort();
  const notice = {
    node_id: nodeId,
    attempts: run.attempt,
    category,
    reason: failureDecision.reason,
    paused_descendants: pausedDescendants,
    preserved_artifacts: preserved,
    allowed_actions: ["continue", "revise", "cancel", "corrective-input"],
  };
  return { ...failureDecision, retry_policy: policy, notice: { ...notice, message: formatInterventionNotice(notice) } };
}

export function applyInterventionAction(compiled, state, nodeRunRegistry, approval, nodeId, actionInput) {
  const allowed = ["continue", "revise", "cancel", "corrective-input"];
  if (!isObject(actionInput) || !allowed.includes(actionInput.action)) throw new Error("intervention action must be exactly one of continue, revise, cancel, or corrective-input");
  const plan = { ...compiled.bundle.graphPlan, plan_hash: compiled.hash };
  if (!executionAuthorized(compiled, approval) || state.plan_hash !== compiled.hash) throw new Error("intervention action requires the unchanged authorized plan identity");
  if (state.plan_status !== "user_intervention_required" || state.nodes?.[nodeId]?.status !== "user_intervention_required") throw new Error(`${nodeId} is not awaiting user intervention`);
  if (!isNonEmpty(actionInput.actor) || !isNonEmpty(actionInput.recorded_at) || Number.isNaN(Date.parse(actionInput.recorded_at))) throw new Error("intervention action requires an actor and ISO timestamp");
  if (actionInput.changes_plan === true && actionInput.action === "continue") throw new Error("scope or contract changes require revise and a new Plan version with approval");
  const currentAttempt = state.nodes[nodeId].attempt;
  const record = {
    record_id: `${state.execution_run_id}-${nodeId}-intervention-${list(nodeRunRegistry.intervention_records).length + 1}`,
    node_id: nodeId,
    action: actionInput.action,
    actor: actionInput.actor,
    recorded_at: actionInput.recorded_at,
    plan_id: plan.plan_id,
    plan_version: plan.plan_version,
    plan_hash: compiled.hash,
    ...(isNonEmpty(actionInput.reason) ? { reason: redactFailureReason(actionInput.reason) } : {}),
  };
  if (actionInput.action === "continue") {
    if (!isNonEmpty(actionInput.blocking_condition_changed)) throw new Error("continue requires a factual blocking_condition_changed record");
    record.blocking_condition_changed = redactFailureReason(actionInput.blocking_condition_changed);
    record.resume_from_attempt = currentAttempt;
    record.next_attempt = currentAttempt + 1;
    state.nodes[nodeId] = { ...state.nodes[nodeId], status: "ready", resumed_by_record_id: record.record_id };
    for (const [id, current] of Object.entries(state.nodes)) if (current.status === "paused" && current.paused_by === nodeId) {
      state.nodes[id] = { ...current, status: current.status_before_pause === "stale" ? "stale" : "blocked" };
      delete state.nodes[id].paused_by; delete state.nodes[id].status_before_pause;
    }
    state.plan_status = "running";
    delete state.intervention;
  } else if (actionInput.action === "revise") {
    record.requires_new_plan_version = true;
    state.plan_status = "revision_requested";
  } else if (actionInput.action === "cancel") {
    state.nodes[nodeId] = { ...state.nodes[nodeId], status: "cancelled" };
    for (const [id, current] of Object.entries(state.nodes)) if (current.status === "paused" && current.paused_by === nodeId) state.nodes[id] = { ...current, status: "cancelled" };
    state.plan_status = "cancelled";
  } else {
    if (!isNonEmpty(actionInput.corrective_input_ref)) throw new Error("corrective-input requires a non-sensitive corrective_input_ref");
    record.corrective_input_ref = actionInput.corrective_input_ref;
  }
  if (!Array.isArray(nodeRunRegistry.intervention_records)) nodeRunRegistry.intervention_records = [];
  nodeRunRegistry.intervention_records.push(record);
  if (!Array.isArray(state.interventions)) state.interventions = [];
  state.interventions.push(structuredClone(record));
  return record;
}

export function staleDescendants(compiled, state, changedNodeId) {
  const descendants = descendantIds(compiled, changedNodeId);
  for (const id of descendants) if (!["skipped", "cancelled"].includes(state.nodes[id].status)) state.nodes[id].status = "stale";
  return descendants;
}

export function invalidateArtifactDescendants(compiled, state, artifactContractId) {
  const contract = compiled.bundle.artifactCatalog.artifacts.find((item) => item.artifact_contract_id === artifactContractId);
  if (!contract) throw new Error(`unknown artifact contract: ${artifactContractId}`);
  return staleDescendants(compiled, state, contract.producer.node_id);
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function loadBundle(directory) {
  const taskDirectory = path.join(directory, "tasks");
  const taskFiles = (await readdir(taskDirectory)).filter((file) => file.endsWith(".json")).sort();
  const tasks = await Promise.all(taskFiles.map((file) => readJson(path.join(taskDirectory, file))));
  const bundle = {
    graphPlan: await readJson(path.join(directory, "graph-plan.json")),
    agentTypes: await readJson(path.join(directory, "agent-types.json")),
    tasks,
    artifactCatalog: await readJson(path.join(directory, "artifacts", "catalog.json")),
  };
  try { bundle.approval = await readJson(path.join(directory, "approval.json")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  return bundle;
}
