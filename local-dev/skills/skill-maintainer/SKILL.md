---
name: skill-maintainer
description: Create or refine task skills from verified reusable experience.
---

# Maintain useful task skills

Turn a successful, non-obvious procedure into a skill another session can find
and use. Apply when a user asks to preserve a method, a task reveals a reusable
working approach, or using a skill exposes a concrete omission or stale step.
Two more triggers patch the skill in the same turn: a workaround found after an
error or dead end that later demonstrably worked, and a user correction of the
*method* (the order, tool, parameter or check). A correction of *behaviour or
policy* is not a skill change: keep it as a `rule-friction:` memory note for the
user-requested `/evolve`. An ordinary task, many tool calls, or an error by itself
is not a learning signal.

## Choose the smallest useful change

1. Establish what actually worked: the task class, prerequisites, decisive step,
   observed result and a non-sensitive source/check reference. Separate verified
   facts from hypotheses. Do not encode an unresolved workaround as a working skill.
2. Inspect the active host's skill index and read the closest matching skill
   before creating anything. Reuse it unchanged when it already covers the method;
   patch its affected step or existing topic reference when it almost fits.
3. Create one new skill only for a useful gap. A one-line fact belongs in the
   existing project memory; a procedure belongs in a skill. Repeated successful
   use strengthens evidence but is not a fixed count requirement.

Task-skill maintenance is part of the authorized task: carry out safe, reversible
local changes without requesting a separate approval for every create or patch.
This does not authorize publishing, installing unrelated software, changing global
profiles, or weakening project rules. Behaviour-policy friction belongs in the
existing memory as `rule-friction:` and in the user-requested `/evolve` workflow;
do not hide an override of `LLM-RULES.md`, `AGENTS.md` or protected rules in a skill.

## Resolve the real destination

Use an exposed native skill manager when it supports the needed operation;
inspect its live schema. Otherwise use ordinary file reads and targeted edits.
No native manager is required for a Markdown skill.

Resolve the active host's discovered, writable skill directory from its current
instructions, skill listing or documented project configuration. Prefer project
scope for project procedures. Use an existing authorized shared scope only for
methods that apply there. Do not invent a tool name, copy another host's home path,
or change a profile/configuration to make a destination writable.

Read the edit target first and preserve concurrent changes. Prefer the manager's
`patch` action (exact find/replace of one step) when the host exposes it; a full
rewrite is for structural changes only. Where the manager accepts a `files` map,
a skill may carry `SKILL.md` plus topic-named `references/`; otherwise keep one
`SKILL.md` and say so. Keep a reviewable diff
or the prior content needed to reverse this change. Do not mutate an immutable
vendor skill or generated cache. Use its authorized source or a supported local
override with verified precedence; do not leave ambiguous duplicate skill names.
If no eligible directory is loaded by this host, report the exact discovery gap;
a file saved in an arbitrary folder is only a candidate, not an installed skill.

## Write the method, not the incident log

Start `SKILL.md` with YAML `name` and `description`. Match the directory to a short
lowercase-hyphenated name. Put the task and trigger early in the description so a
compact skill index can route to it. Preserve supported metadata when patching.
Optional `metadata.requires` lists tool, MCP or environment names the procedure
depends on (for example `requires: [edt-mcp, agent-browser]`); it is advisory, so
a host may mark the skill unavailable, and the body still says what to do without them.

Lessons, not logs — check before saving:

- sections in this order, each kept short: when to use, procedure, pitfalls,
  verification;
- a pitfall is a generalizable rule plus one clause of *why*, attached to the step
  it affects and stated once;
- no dates, timestamps, PR/issue numbers, quoted chat or transcript excerpts: the
  rule must stand without the story behind it;
- `description` is one discriminating sentence (≤1024 characters) naming the task
  and its trigger; `name` is lowercase kebab-case (≤64 characters);
- nothing that is loaded every turn anyway (`AGENTS.md`, tool schemas, repository
  policy) and no reproduced passages of an external source;
- `references/` files are named by topic and extended in place, never one file
  per session.

Keep only what changes the next agent's decisions:

- when the method applies, its prerequisites and meaningful exclusions;
- the verified procedure and exact tools/commands where order or syntax matters;
- the observed pitfall, its cause and the working correction at the relevant step;
- one observable success check and any remaining uncertainty.

Keep general instructions in `SKILL.md`. Put substantial conditional detail in
topic-named `references/` files and say when to load each one. Add a `scripts/`
helper only for repeated deterministic work and execute its relevant check before
claiming it works. All local links resolve relative to the skill directory.
Do not repeat repository policy, tool schemas, transcripts or full external manuals.
Never save secrets, raw private data or machine-specific account identifiers.

Prefer a small patch to a full rewrite. Keep one current explanation of each
method; update its existing reference instead of adding a file for every session.
Store provenance and outcomes in the existing memory/evidence mechanism with a
pointer to the skill; the skill may carry a short source/check reference needed
to understand applicability. A self-assessed confidence score is not evidence.

## Check, expose and use again

Check frontmatter, resource paths and the affected procedure. Reuse valid evidence
for unchanged steps. For a simple clarification, structural checks and the observed
successful task are enough. For changed triggers or a materially changed procedure,
use a few focused cases (normally two or three): intended use, a nearby non-match
when relevant, and the previous behaviour or no-skill baseline. Prefer an isolated
fixture or fresh context; inspect actions and output, not only the final claim.
When the host offers `/skill-eval <name>`, use it: it runs the prompts in fresh
isolated sessions against the active and previous revision and writes a report;
otherwise run the same comparison by hand.
Do not rerun a costly live operation merely to test prose, or start a recurring
evaluation/background model loop. Stop after the relevant check passes; fix and
recheck only a demonstrated defect within the project's existing budget.

Use the host's supported refresh/reload if needed, then confirm the skill appears
in its index/list and opens by its actual name/path. If discovery occurs only in a
new session, say so; do not present a written file as already loaded. Report the
skill path, the change, verification and how to invoke it on this host. A prompt
template or reference file is not automatically a registered slash command.
When the native manager separates staging, checking and activation, complete its
check and enable steps before claiming availability; retain its disable/rollback
path. Inspect the live API instead of assuming these operations have fixed names.

On the next relevant task, read the current skill and apply its procedure. If that
use confirms a better step or reveals drift, patch only that part and verify the
correction. Record the outcome through the existing memory owner as
`skill-outcome: <skill> — confirmed|counterexample — <one line>` when durable
feedback is useful; deduplicate earlier notes. Reuse with no new finding needs no
rewrite. Unresolved failure stays a limitation, not a new rule.
