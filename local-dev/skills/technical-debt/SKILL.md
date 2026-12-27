---
# English translation of @ifrankwang/openspec-agents 0.133.2 assets/skills/technical-debt/SKILL.md
# (MIT License, Copyright (c) 2025 ifrankwang; see ../NOTICE). Served to DSH by the review-skills row of cordis.patch.yml.
name: technical-debt
description: >-
  Stack-agnostic technical debt identification (architecture dimension): outdated tech choices, migration debt,
  parallel implementations, entrenched temporary solutions, contract inconsistency; signals, criteria, interest,
  grading. Use when reviewing for tech debt.
capabilities: ["architecture"]
---

> **Project conventions take precedence**: the conventions in this skill are recommended standards. If the project already has explicit conventions that differ from this skill, the project conventions win.
> This document lists the **minimum baseline for technical debt identification in the architecture dimension**; it is not limited to the listed areas. AI reviewers must extend coverage with their own architectural knowledge.

## Positioning

This skill is the technical debt identification framework of the architecture dimension: it identifies debt, assesses its interest (cost) and gives a disposition grade. It covers only the debt types that belong to the architecture dimension and does not replace the conventions of the other dimensions: each identified issue goes to the convention that owns it, and the same issue is not reported in several dimensions.

### Ownership boundaries

| Debt signal | Owner |
|---------|------|
| Test debt (missing tests, loosened assertions, coverage gaps) | Testing and behavior verification responsibility |
| Code-level duplication, dead code, magic numbers, structural debt (method length, class responsibilities), unused dependencies | Maintainability dimension |
| Performance debt (N+1, missing caching, async misuse) | Performance dimension |
| Security debt (including known vulnerabilities of EOL components) | Security dimension |
| Stubs/degradations introduced in this change that do not actually take effect (only a status marker is set, nothing really happens) | Behavior authenticity verification responsibility |
| Long-lived existing temporary solutions (in effect, but in a temporary substitute/degraded form) | This skill (entrenched temporary solutions) |

## Debt types

### Outdated technology choices

Frameworks, middleware or core libraries that are EOL (End of Life) or officially deprecated are used, or legacy selection decisions make the upgrade cost grow over time.

- Signals: the framework/middleware/core library version is no longer officially supported; the vendor has announced deprecation and given a replacement path; new code keeps being written on a technology stack that is going to be replaced
- Criterion: the official support period has ended or deprecation has been clearly announced, and the project stays on the old version for a long time with no upgrade plan
- Interest: security vulnerabilities without official fixes, missing new features, upgrade cost growing over time
- Disposition: an EOL/deprecated technology choice with no upgrade plan → issue of at least Medium severity

### Technology migration debt

Coexistence of old and new versions of a technology stack and leftovers of an interrupted migration: a migration across major versions stopped halfway, old and new technology stacks run in parallel, only some modules were migrated.

- Signals: two major versions of the same technology stack coexist; migrated modules run in parallel with not-yet-migrated ones; transitional state left behind by an interrupted migration
- Criterion: there is a clear target technology stack (migration direction), but existing code still runs on the old stack with no plan to finish
- Interest: dual-track maintenance cost, risk of inconsistent behavior; the longer the migration stays interrupted, the higher the cost of restarting it
- Disposition: an interrupted migration with no completion plan → issue of at least Medium severity

### Parallel implementations without migration

Several solutions for the same kind of capability coexist with no migration plan: a new implementation overlapping an existing one is introduced without changing the original, and several solutions for the same capability coexist.

This debt type is described from the identification and grading point of view; the reuse and migration requirements for introducing a new implementation at the design level are design convention constraints. Identification and requirements complement each other and are not repeated in this skill.

- Signals: the same kind of capability has ≥2 implementations; a newly introduced implementation overlaps an existing one; old and new coexist with no migration plan
- Criterion: another implementation is built although the capability already has an existing one; the coexistence has no migration plan
- Interest: doubled maintenance and cognitive cost, fixes that go out of sync, new scenarios that miss a call
- Disposition: a parallel introduction with no migration plan → issue of at least Medium severity

### Entrenched temporary solutions

Architecture-level temporary solutions stay for a long time: direct connections bypassing the layering, emergency hacks, stub/degraded forms that reached production with no follow-up.

- Signals: direct connections/hacks that bypass architecture constraints; a temporary stub or degraded form has reached production; something carries a temporary marker but has not been followed up for a long time
- Criterion: explicitly marked as temporary but kept longer than a reasonable period; or running in a temporary form for a long time with no replacement plan
- Interest: risk of behavior deviation, broken architectural consistency, later changes piling up on top of it
- Disposition: a temporary solution entrenched for a long time → issue of at least Medium severity

### Contract inconsistency and model drift

A data field with the same business meaning has inconsistent types or representations across interfaces/modules. For example, one interface expresses a status as an enum and another expresses the same status as a numeric code, so callers must maintain two mental models and conversions.

A poor type choice for a single field (the choice of field type/representation within one interface) belongs to the naming and ubiquitous language conventions; only inconsistency across interfaces/modules belongs to this debt type.

- Signals: a field with the same meaning has different types in the DTOs of different interfaces/modules; the same status/type concept has several representations (enum/numeric code/string); reading values across interfaces requires extra conversion logic
- Criterion: the same business meaning has ≥2 representations and there is no unification plan
- Interest: callers' cognitive and conversion cost, risk of semantic drift (ambiguous mapping between numeric codes and enums), new interfaces easily copying the wrong representation
- Disposition: contract inconsistency with no unification plan → issue of at least Medium severity

## Handling existing debt

Existing technical debt (not introduced in this round) is identified the same way as new debt and must not be silently dropped because it was not introduced in this round. Identifiable existing debt → issue of at least Low+ severity; a purely advisory optimization → Info.
