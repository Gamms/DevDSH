---
# English translation of @ifrankwang/openspec-agents 0.133.2 assets/skills/security-baseline/SKILL.md
# (MIT License, Copyright (c) 2025 ifrankwang; see ../NOTICE). Served to DSH by the review-skills row of cordis.patch.yml.
name: security-baseline
description: >-
  Data security review baseline, not limited to the list: credentials, log masking, injection, file upload, LLM
  calls, auth and sessions, CORS, error leakage, rate limiting, XSS encoding. Use when reviewing
  security-relevant code.
capabilities: ["security"]
---

> **Project conventions take precedence**: the conventions in this skill are recommended standards. If the project already has explicit conventions that differ from this skill, the project conventions win.
> This document lists the **minimum review baseline**; it is not limited to the listed areas. AI reviewers must extend coverage with their own security knowledge, and any security area the list may have missed must be included in the review.

## Credential management

- API keys / tokens / passwords are read from environment variables or an external configuration center; hard-coding them in code, configuration files or comments is forbidden
- Cross-environment credential consistency: the credentials of each environment (dev/staging/prod) must match the corresponding configuration files
- Sensitive files (.env / .secrets) must not be committed to the repository; if committed, rotate them immediately and remove them
- Rotate keys regularly; default/weak credentials are forbidden
- API keys / tokens / sensitive identifiers are passed in an HTTP header (`Authorization` / `X-API-Key`) or in the body; passing them in GET query parameters is forbidden (prevents leaks through logs, URL caches and the Referrer)

## Log masking

- Never write to logs: passwords, tokens, API keys, ID card numbers, phone numbers, bank card numbers and other PII and authentication credentials
- Turn off detailed request/response logging in production (e.g. log-requests / log-responses of LLM calls)
- Build log messages with parameterized logging APIs; string concatenation that brings in sensitive data is forbidden
- Audit logs must be masked before they are written to disk

## Timeouts and retries for external calls

- Every HTTP / LLM / message queue / RPC call must have a timeout configured; blocking waits without a timeout are not allowed
- Synchronous external calls inside a loop must be batched above the loop level or made asynchronous and concurrent; per-item synchronous calls inside a loop are a High severity problem
- External calls must have a retry policy (with backoff and circuit breaking); unlimited retries must be avoided

## File upload security

- Limit uploaded file size and configure rate limiting
- Validate MIME / Content-Type according to the project's actual needs; hard-coded allowlists unrelated to the project are not allowed
- Upload endpoints exposed externally must require authentication; internal endpoints should also verify the source
- File storage paths must prevent path traversal (use random names or isolate by user ID; do not use the file name supplied by the user)
- Store uploaded files in a non-executable directory to prevent RCE

## Injection protection in data access

- All SQL / NoSQL / GraphQL queries must use parameter binding or prepared statement APIs; string concatenation is strictly forbidden
- Double defense with allowlist validation + parameterized APIs; do not rely on denylists/escaping
- Use batch queries or JOINs instead of per-item queries in a loop (N+1 prevention)
- For deterministic markers such as status/category, prefer an enum mapping; do not test magic numbers in business code

## LLM call security

- Read the API key from environment variables; hard-coding is forbidden
- Turn off detailed prompt/response logging in production
- Calls must have a timeout configured; LLM calls inside a loop must be asynchronous or protected by a timeout
- Automated tests assert only the response structure (JSON schema / HTTP status), not the content of LLM output
- Prompt injection protection: do not splice user input directly into the system prompt; isolate the boundaries of user message input

## Authentication and session security

- JWT: the signing key strength is compliant, tokens have an expiry time, the payload holds no sensitive data
- Cookie-based auth must enable CSRF protection
- Sessions have a timeout policy (idle timeout + absolute timeout)
- Authentication credentials do not appear in URL parameters, logs or response bodies
- Passwords must be transmitted encrypted (HTTPS) and stored as salted hashes
- Login/OTP endpoints must not reveal whether a user exists or not (enumeration attack protection)

## CORS and security response headers

- CORS: `Access-Control-Allow-Origin: *` must not be combined with credentials (credentials: include)
- Configure at least: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY/SAMEORIGIN`, `Content-Security-Policy`
- Deny by default and allow specific origins through an allowlist

## Error handling and information leakage

- In production, never output stack traces, SQL statements, internal file names/paths or other internal structure information
- Use a unified error response body; do not expose enumerable information such as whether a user exists or the database structure
- Debug endpoints, admin endpoints and Swagger UI must not be registered on production routes

## Input validation (across injection types)

- Systematically cover every injection surface: SQL injection, command injection (shell concatenation), path traversal (file path concatenation), template injection, NoSQL injection
- Unified defense principle: allowlist validation + safe APIs (parameterization/escaping); do not rely on denylists
- Limit input length; use allowlist validation for numbers, enums, file extensions and similar fields

## Rate limiting

- Authentication endpoints such as login, registration, password reset and OTP verification must be rate limited
- For general APIs, rate limiting per user/resource is recommended to prevent bulk scraping
- When the limit is triggered, return 429 + a Retry-After header

## Output encoding (XSS protection)

- Encode outbound data according to the output context: HTML entity, JS string, URL and CSS contexts each differ
- Never splice user-controllable content directly into HTML / XML / JavaScript / CSS output
- The file name in the Content-Disposition of a file download must be filtered or encoded to prevent reflected XSS
- Strings in JSON API responses must be encoded safely for their context

## Third-party dependency security (SCA)

- Regularly scan project dependencies for known vulnerabilities (CVE) as part of the CI/CD pipeline
- SCA tooling blocks the introduction of High+ vulnerabilities and fails the build
- Maintain a software bill of materials (SBOM, SPDX/CycloneDX format) archived with each release
- Guard against dependency confusion attacks: the private package registry takes priority over public ones, and a name collision fails the build
- Check dependency license compliance (assess copyleft licenses such as GPL/AGPL) according to the project's open-source policy
- Do not introduce deprecated or unmaintained dependencies
