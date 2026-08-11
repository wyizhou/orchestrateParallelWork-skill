#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  compileBundle,
  createDirectBrief,
  decideEntryRoute,
  applyInterventionAction,
  createAgentHandoff,
  createAgentLaunchEnvelope,
  createValidatorHandoff,
  createValidatorLaunchEnvelope,
  loadBundle,
  resolveBareApproval,
  resolveDirectApproval,
  recordNodeFailure,
  resolveControlMode,
  validateRuntimeRegistries,
  validateDirectBrief,
} from "./graph-core.mjs";

function usage() {
  return `Usage:
  node graphctl.mjs route-entry <routing-request-file> [--json]
  node graphctl.mjs direct-brief <direct-brief-input-file> [--json]
  node graphctl.mjs validate-direct-brief <direct-brief-file> [--json]
  node graphctl.mjs resolve-direct-approval <direct-brief-file> --reply <exact-token> --approved-by <identity> [--approved-at <iso-time>]
  node graphctl.mjs validate <plan-directory> [--require-approval] [--json]
  node graphctl.mjs summary <plan-directory> [--json]
  node graphctl.mjs hash <plan-directory>
  node graphctl.mjs resolve-approval <plan-directory> --reply <exact-token> --approved-by <identity> [--approved-at <iso-time>]
  node graphctl.mjs agent-launch-envelope <plan-directory> --node <id> --agent-instance <id>
  node graphctl.mjs agent-handoff <plan-directory> --node <id> --artifact-registry <file> --agent-instance <id> --coordinator-agent <id> --launch-receipt <file>
  node graphctl.mjs validator-launch-envelope <plan-directory> --node <id> --validator-agent <id>
  node graphctl.mjs validator-handoff <plan-directory> --node <id> --artifact-registry <file> --validator-agent <id> --coordinator-agent <id> --launch-receipt <file>
  node graphctl.mjs check-state <plan-directory> --artifact-registry <file> --node-run-registry <file> [--json]
  node graphctl.mjs retry-decision <plan-directory> --state <file> --artifact-registry <file> --node-run-registry <file> --node <id> --failure <file>
  node graphctl.mjs intervention-action <plan-directory> --state <file> --node-run-registry <file> --node <id> --action-record <file>

The tool is read-only. It prepares and verifies evidence; it never calls the host, starts Agents, or changes plan state.`;
}

function parseArgs(argv) {
  const flags = new Map();
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (!value.startsWith("--")) positional.push(value);
    else if (["--json", "--require-approval", "--help"].includes(value)) flags.set(value, true);
    else {
      const next = argv[++index];
      if (!next || next.startsWith("--")) throw new Error(`${value} requires a value`);
      flags.set(value, next);
    }
  }
  return { positional, flags };
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

function print(value, json) {
  if (json || typeof value !== "string") process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(`${value}\n`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, directoryValue] = positional;
  if (!command || !directoryValue || flags.has("--help")) {
    process.stdout.write(`${usage()}\n`);
    return flags.has("--help") ? 0 : command ? 0 : 2;
  }
  const json = flags.has("--json");
  if (command === "route-entry") {
    print(decideEntryRoute(await readJson(path.resolve(directoryValue))), true);
    return 0;
  }
  if (command === "direct-brief") {
    print(createDirectBrief(await readJson(path.resolve(directoryValue))), true);
    return 0;
  }
  if (command === "validate-direct-brief") {
    const result = validateDirectBrief(await readJson(path.resolve(directoryValue)));
    if (!result.valid) {
      const error = new Error("Direct Brief is invalid");
      error.errors = result.errors;
      throw error;
    }
    print(json ? { valid: true, brief_hash: result.hash, route: result.decision.route, validator_mode: result.decision.validator_mode } : `valid ${result.hash}`, json);
    return 0;
  }
  if (command === "resolve-direct-approval") {
    const reply = flags.get("--reply"), approvedBy = flags.get("--approved-by");
    if (reply === undefined || !approvedBy) throw new Error("resolve-direct-approval requires an exact reply and approving identity");
    print(resolveDirectApproval(reply, [await readJson(path.resolve(directoryValue))], { approvedBy, approvedAt: flags.get("--approved-at") ?? new Date().toISOString() }), true);
    return 0;
  }
  const directory = path.resolve(directoryValue);
  const bundle = await loadBundle(directory);
  const compiled = compileBundle(bundle, { requireApproval: flags.has("--require-approval") || ["agent-launch-envelope", "agent-handoff", "validator-launch-envelope", "validator-handoff", "retry-decision", "intervention-action"].includes(command) });

  if (command === "validate") {
    print(json ? { valid: true, plan_hash: compiled.hash, control_mode: resolveControlMode(compiled.bundle.graphPlan), approval_required: resolveControlMode(compiled.bundle.graphPlan) === "approval", summary: compiled.summary, waves: compiled.topology.waves } : `valid ${compiled.hash}`, json);
    return 0;
  }
  if (command === "summary") {
    print({ ...compiled.summary, control_mode: resolveControlMode(compiled.bundle.graphPlan), approval_required: resolveControlMode(compiled.bundle.graphPlan) === "approval", waves: compiled.topology.waves }, true);
    return 0;
  }
  if (command === "hash") {
    print(compiled.hash, false);
    return 0;
  }
  if (command === "resolve-approval") {
    const reply = flags.get("--reply");
    const approvedBy = flags.get("--approved-by");
    if (reply === undefined || !approvedBy) throw new Error("resolve-approval requires an exact reply and approving identity");
    print(resolveBareApproval(reply, [bundle], { approvedBy, approvedAt: flags.get("--approved-at") ?? new Date().toISOString() }), true);
    return 0;
  }
  if (command === "agent-launch-envelope") {
    const nodeId = flags.get("--node");
    const agentInstanceId = flags.get("--agent-instance");
    if (!nodeId || !agentInstanceId) throw new Error("agent-launch-envelope requires node and agent instance");
    print(createAgentLaunchEnvelope(compiled, nodeId, { agentInstanceId, approval: bundle.approval }), true);
    return 0;
  }
  if (command === "agent-handoff") {
    const artifactFile = flags.get("--artifact-registry");
    const nodeId = flags.get("--node");
    const agentInstanceId = flags.get("--agent-instance");
    const coordinatorAgentInstanceId = flags.get("--coordinator-agent");
    const launchReceiptFile = flags.get("--launch-receipt");
    if (!artifactFile || !nodeId || !agentInstanceId || !coordinatorAgentInstanceId || !launchReceiptFile) throw new Error("agent-handoff requires node, artifact registry, agent instance, coordinator agent, and actual host launch receipt");
    print(createAgentHandoff(compiled, nodeId, await readJson(path.resolve(artifactFile)), { agentInstanceId, coordinatorAgentInstanceId, launchReceipt: await readJson(path.resolve(launchReceiptFile)), approval: bundle.approval }), true);
    return 0;
  }
  if (command === "validator-launch-envelope") {
    const nodeId = flags.get("--node");
    const validatorAgentInstanceId = flags.get("--validator-agent");
    if (!nodeId || !validatorAgentInstanceId) throw new Error("validator-launch-envelope requires node and validator agent");
    print(createValidatorLaunchEnvelope(compiled, nodeId, { validatorAgentInstanceId, approval: bundle.approval }), true);
    return 0;
  }
  if (command === "validator-handoff") {
    const artifactFile = flags.get("--artifact-registry");
    const nodeId = flags.get("--node");
    const validatorAgentInstanceId = flags.get("--validator-agent");
    const coordinatorAgentInstanceId = flags.get("--coordinator-agent");
    const launchReceiptFile = flags.get("--launch-receipt");
    if (!artifactFile || !nodeId || !validatorAgentInstanceId || !coordinatorAgentInstanceId || !launchReceiptFile) throw new Error("validator-handoff requires node, artifact registry, validator agent, coordinator agent, and launch receipt");
    print(createValidatorHandoff(compiled, nodeId, await readJson(path.resolve(artifactFile)), { validatorAgentInstanceId, coordinatorAgentInstanceId, launchReceipt: await readJson(path.resolve(launchReceiptFile)), approval: bundle.approval }), true);
    return 0;
  }
  if (command === "check-state") {
    const artifactFile = flags.get("--artifact-registry");
    const nodeRunFile = flags.get("--node-run-registry");
    if (!artifactFile || !nodeRunFile) throw new Error("check-state requires both registry files");
    const result = validateRuntimeRegistries(compiled, await readJson(path.resolve(artifactFile)), await readJson(path.resolve(nodeRunFile)));
    if (!result.valid) {
      const error = new Error("runtime registries are invalid");
      error.errors = result.errors;
      throw error;
    }
    print(json ? result : "runtime registries valid", json);
    return 0;
  }
  if (command === "retry-decision") {
    const stateFile = flags.get("--state"), artifactFile = flags.get("--artifact-registry"), nodeRunFile = flags.get("--node-run-registry"), nodeId = flags.get("--node"), failureFile = flags.get("--failure");
    if (!stateFile || !artifactFile || !nodeRunFile || !nodeId || !failureFile) throw new Error("retry-decision requires state, artifact registry, node run registry, node, and failure files");
    const state = await readJson(path.resolve(stateFile));
    const runs = await readJson(path.resolve(nodeRunFile));
    const result = recordNodeFailure(compiled, state, runs, await readJson(path.resolve(artifactFile)), nodeId, await readJson(path.resolve(failureFile)));
    print({ result, state, node_run_registry: runs }, true);
    return 0;
  }
  if (command === "intervention-action") {
    const stateFile = flags.get("--state"), nodeRunFile = flags.get("--node-run-registry"), nodeId = flags.get("--node"), actionFile = flags.get("--action-record");
    if (!stateFile || !nodeRunFile || !nodeId || !actionFile) throw new Error("intervention-action requires state, node run registry, node, and action record files");
    const state = await readJson(path.resolve(stateFile));
    const runs = await readJson(path.resolve(nodeRunFile));
    const record = applyInterventionAction(compiled, state, runs, bundle.approval, nodeId, await readJson(path.resolve(actionFile)));
    print({ record, state, node_run_registry: runs }, true);
    return 0;
  }
  throw new Error(`unknown command: ${command}`);
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  const payload = { valid: false, error: error.message, errors: error.errors ?? [] };
  process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = 1;
});
