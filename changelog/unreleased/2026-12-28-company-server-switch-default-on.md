# Company mode ships on, and its server switch leaves Settings

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `web`, `setting`, `server`, `organization`

[中文版](2026-12-28-company-server-switch-default-on.zh.md)

Company mode is on unless the server says otherwise. A fresh install — and every existing install whose admin never touched the old switch — opens with organizations available, so there is no longer a settings page to visit before the mode can be used.

## What changed

- The server-side default flips to on. An absent or unreadable `companyMode` row reads as on; only a stored `false` turns the mode off. The admin API keeps accepting `companyMode`, so the switch survives as a kill switch even though its UI is gone.
- Settings loses the Company mode page under Server. Its section entry, rail icon, label, explanation and the admin-only component are removed, along with the confirmation that used to guard turning the whole server off.
- The personal switch on the General page stays exactly as it was: off still hides only your own mode switch while organizations keep running.
- Copy that named the removed page — the page title, the switch label, the turn-off confirmation and the server-wide explanation — is deleted from the Chinese and English dictionaries.

## Migration

No action is needed. Installs that had the switch on are unchanged; installs that had it off keep the stored `false` until an admin writes `true` through `PUT /api/admin/settings`.
