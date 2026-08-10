# Codex runtime adapter

Read this after `runtime-generic.md` when the host runtime is Codex.

## Instructions and capabilities

Read the applicable Codex instruction chain, including global and project `AGENTS.md` or `AGENTS.override.md` files and any configured fallback instruction filenames. Apply the most specific instruction for the unit's exact workdir.

Inspect the current session's callable subagent tools, configured or live concurrency limit, available models and reasoning settings, sandbox and approval policy, and worktree support. Current-session capabilities take precedence over remembered interface details.

## Configuration and context

Agent Types remain stateless templates under Codex; they do not carry identity, conversation history, or mutable Node state. Only a newly launched Agent Instance performs a Node activation.

Prefer the parent model and reasoning configuration when permitted, but never inherit parent conversation turns. Set an explicit model or reasoning override only when the current spawn interface exposes it, the value is available, and applicable instructions allow it. Never substitute an unavailable explicit requirement silently.

For every Codex Node launch and every role, create a fresh Agent Instance and set `fork_turns: "none"` explicitly, with normalized evidence `context_mode: "fresh"` and `inherited_turn_count: 0`. Omitting `fork_turns`, using `"all"`, or using any positive bounded-turn value is prohibited. A complete task-local factual handoff supplies the Task Contract, authoritative inputs, exact accepted upstream Artifact bindings, scope, gates, and approved effects. Model or reasoning configuration inheritance does not authorize conversation-history inheritance.

Every Codex Validator launch also obeys the stricter `validation.md` manifest allowlist. Do not supplement it with conversation context, implementation narrative, known results, or repair framing. Use a fresh Validator Agent Instance that has not coordinated, implemented, produced any Artifact under test, or served another validation Node. Validator retries always use another fresh fact-only, read-only instance.

Use a two-step audit flow for every role: before the host call, the Coordinator creates the exact approved Node/Agent launch envelope with `context_mode: "fresh"`, `fork_turns: "none"`, `inherited_turn_count: 0`, source plan identity, task-local input bindings, and `envelope_digest`; after the call, it records the actual Codex host launch ID and receipt reference, its own Agent identity, observed zero-history fields, the envelope digest, and a canonical `receipt_digest`. Pass the envelope's settings to the real Codex subagent tool. Repository scripts never invoke, simulate, or impersonate that host tool. For Validators, `graphctl.mjs validator-launch-envelope ...` and `graphctl.mjs validator-handoff ... --launch-receipt <file>` provide the schema-backed form of this flow.

Each completed Node Run retains both launch objects as its audit evidence. Runtime enforcement rejects a missing receipt, omitted `fork_turns`, `"all"`, every positive bounded value, nonzero inherited turns, cross-Node Agent identity reuse, mismatched host/Coordinator/Agent provenance, or any digest mismatch. Validator `handoff_digest` additionally covers its `validator_handoff.launch_context`; populate exact Artifact bindings for each accepted Artifact's contract ID, Artifact ID, version, and SHA-256 digest and copy them into validation `input_artifacts`. Existing runs without required launch evidence are historical only and require a new attempt.

On failure, `graphctl retry-decision` produces the typed category, canonical redacted fingerprint, counters, stop/retry decision, paused scope, preserved Artifact identities, and concise notice without writing files. `graphctl intervention-action` previews the audited transition. The Coordinator atomically records the result. Continue is admitted only for the unchanged approval after a factual blocking-condition change; the resumed Codex launch must use a new Agent Instance, `fork_turns: "none"`, and zero inherited turns.

Subagents inherit parent permission and sandbox constraints unless the current interface explicitly documents a supported narrower configuration. Actions requiring unavailable approval fail rather than expanding authority.

## Delegation and isolation

Use Codex subagents only from the top-level coordinator. Check live thread capacity before every scheduler tick, include the coordinator and Validators in the effective-capacity count, reserve the Coordinator slot, and dispatch only the Node-ID-lexical capacity-fitting subset after Agent Type and conflict checks. Leave overflow Nodes ready. Effective capacity one fails closed before any subagent launch because a required fresh Validator cannot be the Coordinator. Before every launch and `active` transition, also enforce the selected Agent Type's `max_instances` against its concurrently active instances. Never exceed either limit even when Codex exposes more slots.

For write-heavy code units, create separate branches and worktrees from the accepted integration baseline unless the current Codex surface already provides an equivalent verified isolation mechanism. Pass each executor the exact absolute workdir and branch, and prohibit writes to the coordinator checkout.

If the callable Codex interface differs from these mappings, follow `runtime-generic.md`, use verified current-session behavior, and record the deviation.
