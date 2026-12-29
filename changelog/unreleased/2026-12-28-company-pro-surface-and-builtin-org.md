# Company surface: Pro mark, no app-info entry, AI-assistant wording and the built-in company

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `web`, `organization`, `plugins/agent-company`, `ui`

[中文](2026-12-28-company-pro-surface-and-builtin-org.zh.md)

The company tab's 「内测版」 tag is now 「Pro版」, the account menu's 「应用信息」 row is hidden for good (the dialog itself still opens from the update flow), and 「数字分身」 is renamed 「AI助理」 everywhere it reaches a reader — the mirror-company example copy, the CEO's initialization briefing, and the `agent-company` skills' prose.

## The built-in company

Entering company mode with no organization anywhere now files one company by itself and opens its CEO's desk: the first screen after sign-in is a company waiting for its CEO, not a choice of examples. Its mission is the AI-assistant mirror brief — one assistant per real colleague, each assistant's desk bound to that colleague's IM bot, answering what it can alone and relaying the rest, automatic-drive by default under the board's control. A `localStorage` flag remembers the browser already had it, so deleting the company is not undone by the next load; a second browser is a second first run. Creation sends the Project's own model (its default, else the first chat-eligible one) because a fresh install has no `default_model` yet, and a 409 from a racing tab is remembered rather than retried.
