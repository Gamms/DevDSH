---
# English translation of @ifrankwang/openspec-agents 0.133.2 assets/skills/architecture-evolution/SKILL.md
# (MIT License, Copyright (c) 2025 ifrankwang; see ../NOTICE). Served to DSH by the review-skills row of cordis.patch.yml.
name: architecture-evolution
description: >-
  Stack-agnostic architecture evolution review: fit with the overall architecture, long-term iteration,
  extensibility and compatibility, refactoring that keeps existing behavior semantics. Use when reviewing a
  design or change.
capabilities: ["architecture"]
---

> **Project conventions take precedence**: the conventions in this skill are recommended standards. If the project already has explicit conventions that differ from this skill, the project conventions win.
> This document lists the **minimum baseline for architecture evolution review in the architecture dimension**; it is not limited to the listed areas. AI reviewers must extend coverage with their own architectural knowledge.

## Positioning

This skill is a forward-looking review framework for the architecture dimension: it evaluates how well a design/change fits the project's overall architectural direction and whether its evolution is sound. It covers only evolution-type issues that belong to the architecture dimension and does not replace the conventions of the other dimensions: each identified issue goes to the convention that owns it, and the same issue is not reported in several dimensions.

### Ownership boundaries

| Evolution signal | Owner |
|-----------|------|
| Identification and disposition grading of existing debt (outdated choices / leftovers of an interrupted migration / parallel implementations / entrenched temporary solutions / contract inconsistency) | Technical debt identification |
| Code-level duplication, dead code, structural debt | Maintainability dimension |
| Terminology/naming drifting from the ubiquitous language | Naming and ubiquitous language conventions |
| Layering rule compliance, dependency direction violations (bypassing layers with direct connections) | Architecture layering conventions |
| The design does not reuse existing capabilities / introduces a parallel new implementation | Solution reuse and parallel implementation conventions |
| The adjacent boundaries between this skill's five check categories and the responsibilities above are given in the boundary note of each category | This skill |

## Check categories

### 1. Fit with the overall architecture

Whether the design/change continues the project's overall architectural direction: layering style, module boundaries, continuity of the architectural style, and boundary relations with existing modules.

- Signals: a new module/implementation contradicts the project's existing architectural style; it breaks existing module boundaries; it conflicts with the project's established architectural roadmap
- Criterion: the design/change clearly conflicts with the project's overall architecture and no reason is given
- Disposition: the design/change conflicts with the project's overall architectural direction without a reason → issue of at least Medium severity
- Boundary: layering rule compliance (whether the layer dependency direction is violated) belongs to the architecture layering conventions; this category covers directional conflicts (style/boundaries/roadmap)

### 2. Long-term iteration logic

Whether the design supports later iterative evolution: whether extending to new scenarios/types/channels requires rework, whether it blocks evolution paths, whether it matches the project's iteration direction.

- Signals: extending to a new scenario requires changes in many places of the core flow; the design hard-codes a single-scenario assumption; evolution paths are structurally blocked
- Criterion: foreseeable later iterations would need structural rework under the current design, and the design does not consider this
- Disposition: foreseeable later iterations need structural rework not considered by the design → issue of at least Medium severity

### 3. Extensibility and compatibility

Whether the change breaks existing contracts (interface signatures, data formats, behavior semantics); whether there is a compatibility or transition arrangement when it does; whether an extension point that should have been reserved is missing.

- Signals: an existing interface signature/response structure/field semantics changes and callers are not updated in sync; stored data/historical behavior becomes incompatible; a breaking change has no transition plan
- Criterion: an existing contract is broken with no compatibility/transition arrangement
- Disposition: an existing contract is broken with no compatibility/transition arrangement → issue of at least Medium severity
- Boundary: inconsistent expression of the same semantics across interfaces/modules (enum vs numeric code) belongs to the contract inconsistency responsibility; this category covers a change breaking existing contracts and the compatibility arrangements for it

### 4. Refactoring faithful to historical logic

Whether refactoring keeps existing behavior semantics and historical caller contracts: whether behavior changes are declared explicitly, whether existing semantics are changed unintentionally.

- Signals: refactoring changes existing behavior logic/boundary conditions/error-handling semantics; behavior after the refactoring differs from before and this is not declared; a contract is changed under the guise of refactoring
- Criterion: refactoring changes existing behavior semantics without an explicit declaration
- Disposition: refactoring changes existing behavior semantics without an explicit declaration → issue of at least Medium severity
- Boundary: breaking a contract in a refactoring scenario belongs to this category; breaking a contract outside refactoring belongs to category 3. Introducing a parallel new implementation (building a separate one) belongs to the solution reuse and parallel implementation conventions

### 5. Data model relocation and data carry-over

When fields/entities move to a different carrying location, the data carry-over and migration design must be explicit: the new carrying location, the write target of produced fields, migration of existing data, compatibility and cleanup of the old location. Missing parts, or a missing carrying point for a produced field, are handled by the contract-breaking / refactoring-fidelity precedents.
