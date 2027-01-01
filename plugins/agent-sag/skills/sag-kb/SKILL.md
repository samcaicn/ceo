---
name: sag-kb
description: Answer questions about this machine's own files from its automatically maintained local index. The background service keeps the index current, so call `folders()` then `search` (or `match`) before answering a fact question; quote each claim as path:startLine-endLine with the matched text, prefer semantic search and fall back to fixed-string when no judge model is configured, and say "not in the index (yet)" rather than guessing while indexing catches up.
version: 2026.12.28.1
---

# Local Knowledge (SAG)

The product ships the SAG kernel and starts its background service at boot: a local index of the machine's own files, kept current by background indexing, with system directories excluded so the index holds documents and code rather than Windows internals. On a fresh install the whole-disk scope is seeded automatically; afterwards the service maintains whatever roots are registered. This skill makes searching it the default move for any question whose answer should come from files on this machine — what a repository does, what a document says, where a value was defined — instead of from memory or the network.

Search results are **evidence**, not answers. Every evidence block carries the file and the line interval it came from; a claim you state must trace to one, and you say which file and lines you read. Never present an ungrounded number as coming from the index.

## Before you start

If the message only names this skill without a concrete question, ask what is wanted: a file to find, a decision to trace, a value to quote, a folder to check. Once there is a question, call `folders()` first to see what the index covers, then `search` (or `match` for identifiers); do not announce what "should" be indexed before reading what is.

## How to search

Through the MCP server (`sag`, contributed by the agent-sag plugin):

- `search(query)` — semantic search when a judge model (JEV) is configured, otherwise lexical. `mode` pins one (`auto` | `semantic` | `fixed`); `dir` limits the scope; `maxResults` caps the blocks.
- `match(pattern, regexp?)` — purely lexical: extended regexp by default (`regexp: false` gives a fixed string). Use it for identifiers and exact strings.
- `folders()` — the indexed roots, their status and document counts. Call it first when nothing turns up: an empty result usually means the directory is not in the index yet, not that the file does not exist.

There is also the CLI, which drives the same kernel and can be used when a task needs scripting:

```bash
penguin kb search "retry budget"                 # auto: semantic, else lexical fallback
penguin kb search "PENGUIN_HOME" --mode fixed    # pin the lexical matcher (auto|semantic|fixed)
penguin kb index                                  # coverage and readiness of a directory
penguin kb status                                 # service state and every registered root
penguin kb add-path ./docs                        # register a directory
penguin kb exclude ./node_modules                 # drop it again; files stay on disk
```

Two rules that matter:

- **Say which mode answered.** A semantic hit is a relevance judgement; a `-F`/`-E` hit is an exact string. When you quote a file:line pair, say whether it came from semantic or lexical matching.
- **A directory is indexed only if the user put it there.** The product indexes whole disks except system directories, but per-directory inclusion is the user's choice; check `folders()` before telling someone their folder "should" have been found.

## Writing the answer

For each finding, cite `path:startLine-endLine` and include the matched text verbatim when it is short. Lead with what the evidence supports and stop there; if the index holds nothing on the question, say so plainly rather than approximating from what similar-looking results say. When a fact matters and the evidence is ambiguous across several files, name all of them and their lines.

## Cautions

- **Do not read the standalone SAG Wiki application's data.** Its database lives under the user's roaming profile and uses a different configuration schema; pointing this product at it breaks both programs. This product's index is resolved from `SAG_DATA_DIR`, else `$PENGUIN_HOME/data/sag`, else `data/sag` under the working directory — and nothing else.
- **System directories are out of scope by design.** `C:\Windows`, `ProgramData`, `$Recycle.Bin`, `/System`, `/Library` and their kin are excluded from scanning; do not try to search them through the index, and do not propose adding them.
- **A missing result is not a negative.** The index is eventual: a just-created file may take an indexing pass to appear. Say "not in the index (yet)" and, when a specific file is named, read it directly.
- **Fresh installs answer sooner than a full-disk scan suggests.** The first indexing pass runs in the background after setup; a search that returns nothing may simply be racing it. Check `folders()` for each root's status/count before concluding the corpus has nothing.
