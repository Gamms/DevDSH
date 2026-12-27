## Context

The source bundle uses older tool registration APIs. Desktop settings can include user credentials.

## Goals / Non-Goals

Preserve local settings and use existing Harness services. Exclude 1C integrations and automatic remote connections.

## Decisions

Compose ordered Cordis fragments in prepare.mjs. Use Junctions for packages, native OPS tools for file access and a shared per-project preset store. Keep the Windows runtime local. Require explicit permission before launching the relay.

## Risks / Trade-offs

Browser bundles increase profile size. Recheck client registration after upstream upgrades. Restore the timestamped Desktop patch backup with the app closed if activation fails.
