# Task delivery gates and fact-only independent validation

Read this reference while compiling every Task Contract and again before accepting a Node or launching a Validator.

## Require two self-check gates

Every executable Node declares both a test gate and a lint gate before approval. Each gate records reproducible steps, pass conditions, and an evidence Artifact Contract. A conventional command is preferred; when it is genuinely inapplicable, declare an equivalent check, reason, steps, pass condition, and evidence in the plan so the user approves the exception.

Execution Agents cannot add, weaken, skip, or reinterpret an exception. A gate that is missing, not run, failed, or lacks raw evidence prevents `submitted`, `accepted`, and downstream release.

| Task type | Test gate | Lint gate or equivalent |
| --- | --- | --- |
| Software | Focused behavior/regression tests | Applicable lint, type, build, package, or static check |
| Data | Assertions and key-result recomputation | Schema, missing-value, anomaly, denominator, and definition checks |
| Research | Key-fact cross-check and source reproduction | Source authenticity, citation mapping, and evidence-completeness check |
| Documentation | Render or sample-review procedure | Structure, terminology, link, citation, and format check |
| Operations | Dry-run and before/after assertion | Permission, configuration, rollback, and audit check |

Store the exact command or step, exit code or observation, timestamp, result, and evidence reference. Completion prose is never evidence.

## Generate a fact-only Validator brief

Generate every Validator handoff deterministically from approved factual contracts, never from implementer or Coordinator narrative. Each activation launches a fresh Agent Instance in a fresh context with no inherited conversation history, under the all-role envelope/receipt policy in `runtime-generic.md`. Store the complete manifest as Node Run `validator_handoff`; it permits only:

- `schema_version`, `validation_id`, `node_id`, and `context_mode: "fresh"`;
- `validator_agent_instance_id` and `coordinator_agent_instance_id` provenance;
- a canonical `launch_context` containing the pre-launch envelope and the actual host launch receipt, including zero-inherited-context evidence, host receipt reference, Coordinator recorder identity, and their canonical digests;
- `source_contract` containing the exact approved `plan_id`, `plan_version`, and `plan_hash`;
- feature point IDs and factual expected behavior;
- module names and paths;
- authoritative input references;
- exact Artifact bindings containing the Artifact contract ID, Artifact ID, accepted version, and SHA-256 digest;
- reproducible conformance verification steps; and
- factual boundary invariants with independently chosen inputs and reproducible steps; and
- the canonical `handoff_digest` of the factual handoff content.

Reject missing manifest fields and extra prose or fields containing implementation summaries, self-assessments, rationale, recommendations, expected conclusions, known results, suspected defects, known-issue steering, repair narratives, or parent-history content. Do not give the Validator another Agent's conclusion, claimed test status, or any prior conversation before its blind first pass.

The Validator must use a new `agent_instance_id` that has not acted as Coordinator, any non-validation Agent, producer of an Artifact under test, or Validator for a distinct validation Node in the execution run. Retries default to a fresh instance. Reuse is permitted only for a later attempt of the same validation Node when an explicit approval-bound exception names that Node, rationale, and boundaries, and the retry remains fact-only and read-only; a different validation Node always requires a distinct Agent Instance. The Validator defaults to read-only, cannot delegate, and cannot fix the deliverable.

Create the deterministic launch envelope before asking the host to launch the Validator. Repository scripts may prepare and validate it but do not invoke, simulate, or impersonate the host launch tool. After the actual host launch, the Coordinator records the host result as a receipt and binds it to the exact envelope digest. Only then canonicalize the complete manifest and calculate its SHA-256 `handoff_digest`; the digest covers `launch_context`, including both envelope and receipt. Resolve every `artifact_bindings` entry against the accepted Artifact Registry and copy the same contract ID, Artifact ID, version, and digest into the validation Node's `input_artifacts`. A missing, stale, or mismatched binding blocks activation. The stored `validator_handoff` is the audit evidence for context mode, launch provenance, handoff digest, exact bindings, source plan, and both Agent identities. Missing launch evidence, inherited history, a non-fresh identity, or a manifest/digest mismatch prevents `active`, `accepted`, and `integrated` status.

## Require conformance and boundary validation

Do not limit independent validation to replaying implementer tests or checking only the examples named in the requirement. For every non-Validator Task, derive at least one applicable `boundary_dimensions` entry from the data types, state transitions, interfaces, and invariants of the covered feature/module. Declare:

- `id`, `category`, and a factual `subject`;
- named `partitions` that make omitted cases visible;
- `minimum_cases`, never lower than the partition count; and
- `sampling`: `representative`, `boundary-pair`, `adjacent-pair`, or `exhaustive-declared`.

Every Validator `boundary_checks` entry references one of these dimensions through `<task_id>:<dimension_id>` and repeats the required partitions and minimum case count. The compiler rejects category mismatches, missing partitions, and weaker case counts. Use standalone `external:<dimension-id>` only when the Validator checks an authoritative external fact rather than an upstream Task.

Before compiling, make a feature-by-feature risk scan. A broad dimension does not cover a different failure mechanism merely because both concern the same feature. In particular:

- split timestamp calendar validity from represented precision, adjacent ordering, offsets, equality, and tie-breaking;
- split per-value numeric validity from accumulation overflow, non-finite aggregate results, units, and rounding;
- split happy-path interface equivalence from invalid inputs, partial writes, resource limits, and recovery;
- split repeatability from ordering ties and idempotent repeated effects.

If a feature performs aggregation, comparison, parsing, serialization, state transition, external I/O, or bounded resource use, declare every materially applicable category rather than choosing a single representative category.

Consider these categories and include every materially applicable one:

- valid, invalid, empty, missing, minimum, maximum, and just-outside input partitions;
- numeric precision, accumulation overflow, underflow, units, rounding, and non-finite results;
- timestamp precision, offsets, ordering, equality, and tie-breaking;
- deterministic ordering, repeatability, idempotence, and cross-interface equivalence;
- concurrency, partial failure, stale state, bounded resources, and size limits;
- permission boundaries, untrusted text, path handling, compatibility, and recovery.

The Planner states the invariant and partitions, not the expected conclusion, suspected defect, or concrete test values. The Validator chooses concrete cases without receiving implementer summaries. For timestamps, explicitly partition whole-second, millisecond, finer supported precision, adjacent representable values, offset-equivalent instants, and ties when applicable. A check is not satisfied merely because the existing suite is green.

Use two independent Validator Nodes—contract conformance and boundary/property probing—when the deliverable is high-risk, spans multiple trust boundaries, or has enough surface area that one context would dilute coverage. For smaller work, one Validator Node may run both sections, but its brief must still contain `verification_steps` and non-empty `boundary_checks`.

## Require factual Validator output

For each checked feature/module, require:

```text
Feature ID and module:
Status:
Verification command or step:
Exit code when applicable:
Expected fact:
Observed fact:
Evidence reference:
Coverage gap, if any:
```

For each boundary check, write a `validation_observations` record containing its check ID and dimension reference plus actual generated cases. Every case records `case_id`, partition, generated input or fixture reference, expected fact, observed fact, `passed`/`failed`, and evidence reference. Also write `coverage_gaps` as a factual array. An accepted or integrated Validator Run requires every declared check, every partition, the minimum number of cases, all cases passed, and an empty gap list.

Route failures to the Coordinator. After repair, rerun affected self-checks, integration checks, and a targeted independent recheck. Mark the plan complete only when terminal deliverables and required Validator nodes are accepted.
