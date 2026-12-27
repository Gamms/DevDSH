---
# English translation of @ifrankwang/openspec-agents 0.133.2 assets/skills/api-conventions/SKILL.md
# (MIT License, Copyright (c) 2025 ifrankwang; see ../NOTICE). Served to DSH by the review-skills row of cordis.patch.yml.
name: api-conventions
description: >-
  Stack-agnostic REST API design conventions: URL paths, HTTP verbs, layer responsibilities, input validation,
  HTTP status error mapping, unified response structure. Use when adding a REST endpoint or designing error
  responses.
capabilities: ["api-design", "architecture"]
---

> **Project conventions take precedence**: the conventions in this skill are recommended standards. If the project already has explicit conventions that differ from this skill, the project conventions win.

## Path conventions

| # | Rule | Notes |
|---|------|-------|
| 1 | All paths use the `{context-path}/api/v1/` prefix + kebab-case | e.g. `{context-path}/api/v1/orders/{orderId}/items` |
| 2 | RESTful style | Do not push everything through POST; GET to query, POST to create, PUT/PATCH to update, DELETE to delete |

## Interface layer responsibilities

Responsibility boundaries of the interface layer (Controller / Handler):

| Responsibility | Notes |
|------|------|
| Parameter validation | Validate input (required, format, length, enum values); return 4xx when validation fails |
| Call the lower layer | After validation passes, call application-layer services to orchestrate the business logic |
| Response conversion | Convert the business result into the response format (DTO) |
| **Forbidden** | No business logic, no direct access to the persistence layer |

## Unified response structure

All endpoints return one unified structure with three parts:

- `code`: business error code (number); the agreed success value on success
- `message`: error description, supports dynamic placeholder parameters
- `data`: generic business data

Special cases such as file downloads may be exceptions.

## Error response scheme

The interface layer does not handle exceptions itself; a global exception handler intercepts them uniformly. Mapping of exception semantics to HTTP status codes:

| Exception semantics | HTTP status code | Meaning |
|---------|------------|------|
| Resource not found | 404 | The requested resource was not found |
| State conflict | 409 | e.g. duplicate submission, the current state does not allow the operation |
| Invalid file type | 415 | Unsupported media type |
| Parameter validation failed | 400 | Invalid input |
| Server-side business exception | 500 | Business processing error |
| External service exception | 500 | A call to a dependent external service failed |
| Any other uncaught exception | 500 | Fallback |

The business error code is a separate numeric field in the response body, decoupled from the HTTP status code. The HTTP code lets clients/gateways judge the broad category; the business error code lets the front end branch precisely.

## General design principles (non-binding)

The following are recommended patterns, not mandatory:

| Principle | Notes |
|------|------|
| Input validation | Limit the length and special characters of input String fields (InfoSec compliance) |
| Upload MIME | Upload endpoints validate MIME/Content-Type at the interface layer; the allowed types are set by project configuration |
