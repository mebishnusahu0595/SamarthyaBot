# Security

## Reporting a vulnerability

Please do not open a public issue. Use [private vulnerability reporting](https://github.com/mebishnusahu0595/SamarthyaBot/security/advisories/new) and describe the problem, how to reproduce it, and what it allows.

Only the latest version gets fixes. Versions before 3.0 have known security problems, so please update.

## What protects you

- The server listens on 127.0.0.1. Other devices need a token; only its hash is stored. Requests that come through a proxy or tunnel, or from other websites, are never treated as local.
- Chat apps answer only accounts linked with a one-time code. WhatsApp requests must carry Meta's signature.
- Risky tools ask first. Payments, orders and deletions on websites always ask.
- File tools stay in the workspace, also through symbolic links. The settings folder, plugins and `HEARTBEAT.md` are closed to the AI.
- Web tools cannot reach private network addresses.
- Memories are encrypted with AES-256-GCM. The log hides passwords and keys.

## What it cannot do

- **An approved command runs with your rights.** The filter for commands catches obvious damage. It is not a jail. Use Docker or a separate user account if you need one.
- **Prompt injection is not solved** by any AI agent. Text on a web page can still try to mislead the model. Do not set terminal or email to "always" if the bot reads pages you do not trust.
- API keys are kept as plain text in `~/.samarthya/.env`, readable only by your user account.
- Everyone who can use the computer the bot runs on is its owner, unless `REQUIRE_LOGIN=true`.
