# Local knowledge runs in the background by default and reaches the system prompt

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `plugins/agent-sag`, `library/knowledge`

[中文版](2026-12-28-sag-default-background-index.zh.md)

A fresh install no longer needs local knowledge to be switched on by hand: the SAG background service starts with the product and is registered for Windows autostart, and the index keeps itself current. The whole bootstrap is fire-and-forget during boot, so it never blocks application startup, and an index whose scope the user already configured is left alone.

## Default on, reachable from the prompt

- The plugin is now preinstalled, and every new Agent installs the `sag` MCP server and the `sag-kb` skill by default, so searching the machine works with no configuration.
- Skill metadata (name/description/version) is injected into the Agent's system prompt through `{{SKILL_METADATA}}`; the description tells the model to call `folders()` before `search`. The index can therefore be consulted as soon as it is needed, instead of embedding corpus content in the prompt.
- When the index has no roots yet, the product seeds its built-in whole-disk scope (system directories excluded) in the background. A large corpus may still be indexing on the first search, and the skill says so rather than inventing answers.

## Data directory

- `SAG_DATA_DIR` > `$PENGUIN_HOME/data/sag` > `<cwd>/data/sag`. The desktop shell's `PENGUIN_HOME` lets the CLI, the MCP server and the plugin share one index instead of each landing under a different data root.

## Loadable as a built-in

- The package ships a real code entry (`dist/index.js`, built by `tsup`), so it is staged into the builtin plugin prefix, listed for each Project by the preinstall pass, and imported by the loader — which is what runs `setup()` and starts the background task. A card alone made the skill visible but executed nothing.
- `sag add` runs with a short `--timeout` (10 s): the CLI's own default waits up to 600 s for the scan, which parked boot and could record a healthy root as a failure. The service keeps indexing after the call returns.
