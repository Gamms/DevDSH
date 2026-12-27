# Development memory

The Memory tab connects to Cognee and OpenViking. Set `COGNEE_URL` and
`OPENVIKING_URL` in the host environment to use custom service addresses.
Optional `COGNEE_API_KEY` and `OPENVIKING_API_KEY` stay on the host. Cognee
uploads use the selected dataset. OpenViking uploads use vector indexing and
the Processing action shows the provider's queue when supported.

The bundle extends native compaction with development checkpoint instructions
and bounded restoration of recent project context. Set `compactionInstruction`
on the `dev-memory-context-restore` entry to customize the summary instructions,
or set `enabled: false` to disable these extensions. Manual `/compact`, pressure
compaction, and provider overflow recovery use the preset's native engine.

A preset can opt into a smaller default summary reserve by changing its
compaction engine entry to `dev-memory/context-compaction`. This engine keeps
native compaction and defaults to an 8192-token reserve. Explicit engine and
model policy settings still apply.

Run `node --test test/memory.test.js` from this package directory using Node 24.
