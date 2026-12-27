# Model roles

Set `roles` in the `dev-model-orchestration` plugin configuration. Each route is `provider/model`, using the provider and model IDs from the Harness model catalog.

```yaml
roles:
  development: my-provider/code-model
  review: my-provider/review-model
```

Enter `/model-role` to list the configured roles, or `/model-role review` to select its model in the current root session. The selection uses the same session state as the model picker. To switch again, use the picker or select another role. Configure team and subagent routes in `dsh-llm-fallbacks`.

The supported roles are `classification`, `search`, `research`, `planning`, `development`, `testing`, and `review`. The aliases `researcher`, `planner`, `writer`, `work`, `verifier`, and `reviewer` also work.

Run the unit tests from `local-dev/plugins/dev-models` with `node --test`. After building the Harness workspace packages, run `node --test integration/model-role.js` from the same directory to verify native command registration and session model selection.
