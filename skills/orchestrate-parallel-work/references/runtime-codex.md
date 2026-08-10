# Codex runtime adapter

Read this after `runtime-generic.md` when the host runtime is Codex.

## Instructions and capabilities

Read the applicable Codex instruction chain, including global and project `AGENTS.md` or `AGENTS.override.md` files and any configured fallback instruction filenames. Apply the most specific instruction for the unit's exact workdir.

Inspect the current session's callable subagent tools, configured or live concurrency limit, available models and reasoning settings, sandbox and approval policy, and worktree support. Current-session capabilities take precedence over remembered interface details.

## Configuration and context

Prefer parent inheritance. Set an explicit model or reasoning override only when the current spawn interface exposes it, the value is available, and applicable instructions allow it. Never substitute an unavailable explicit requirement silently.

When the current Codex collaboration interface uses `fork_turns`, omitting it or using `"all"` creates a full-history fork that inherits the parent runtime and cannot take explicit model or reasoning overrides. For non-Validator units, use `"none"` or a supported positive bounded-turn value when an explicit override is necessary, and provide a complete task-local handoff instead of relying on hidden parent context.

Every blind first-pass Codex Validator launch must set `fork_turns: "none"` explicitly. Omitting `fork_turns`, using `"all"`, or using any positive bounded-turn value is prohibited because each exposes inherited parent history. Pass the complete deterministic factual manifest required by `validation.md`; do not supplement it with conversation context, implementation narrative, known results, or repair framing. Use a fresh Validator Agent instance that has not coordinated, implemented, produced any Artifact under test, or served another validation Node. Retries of that same validation Node may reuse its Agent instance.

Use the CLI as a two-step audit flow. Before the host call, run `graphctl.mjs validator-launch-envelope ...`; it emits the exact approved Node/Agent envelope with `context_mode: "fresh"`, `fork_turns: "none"`, `inherited_turn_count: 0`, source plan identity, and `envelope_digest`. Pass those settings to the real Codex subagent tool. The repository script never invokes that host tool. After the tool returns, the Coordinator records a receipt containing the actual host launch ID and receipt reference, `receipt_source: "codex-host-launch-result"`, its own Agent identity, the observed zero-history fields, the envelope digest, and a canonical `receipt_digest`. Supply that file to `graphctl.mjs validator-handoff ... --launch-receipt <file>`.

The completed Node Run `validator_handoff.launch_context` stores both exact objects, and `handoff_digest` covers them. Runtime validation rejects a missing receipt, omitted `fork_turns`, `"all"`, every positive bounded value, nonzero inherited turns, mismatched host/Coordinator/Agent provenance, or any digest mismatch. Populate exact Artifact bindings for each accepted Artifact's contract ID, Artifact ID, version, and SHA-256 digest and copy them into validation `input_artifacts`. Existing Validator Runs without this launch evidence are historical only and must be regenerated as a new attempt before they can pass the current runtime schema.

Subagents inherit parent permission and sandbox constraints unless the current interface explicitly documents a supported narrower configuration. Actions requiring unavailable approval fail rather than expanding authority.

## Delegation and isolation

Use Codex subagents only from the top-level coordinator. Check live thread capacity before every scheduler tick, include the coordinator and Validators in the effective-capacity count, and reserve enough coordinator capacity to integrate and validate results. Never exceed the approved capacity even when Codex exposes more slots.

For write-heavy code units, create separate branches and worktrees from the accepted integration baseline unless the current Codex surface already provides an equivalent verified isolation mechanism. Pass each executor the exact absolute workdir and branch, and prohibit writes to the coordinator checkout.

If the callable Codex interface differs from these mappings, follow `runtime-generic.md`, use verified current-session behavior, and record the deviation.
