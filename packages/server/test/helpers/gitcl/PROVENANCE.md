# Test-only inlined Git CLI engine

These three files are verbatim copies of `plugins/agent-state-gitcl/src/{binary,git-cli,git-engine}.ts`
from the pinned upstream snapshot (`vendor/penguin-harness`, manifest commit recorded in
`vendor/penguin-harness.manifest.json`). They exist because the plugin itself is trimmed out of the
downstream product, while `library/workbench`'s Agent State suites still need a real `GitEngine`
against the host `git`.

Do not import them from production code, and do not treat them as the plugin's supported surface:
if the plugin returns upstream, re-point `helpers/agent-state-git-engine.ts` at
`@penguinharness/agent-state-gitcl` and delete this directory.
