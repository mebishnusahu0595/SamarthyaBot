# Contributing

Bug reports, fixes, translations and new tools are welcome.

```bash
git clone https://github.com/mebishnusahu0595/SamarthyaBot.git
cd SamarthyaBot
npm install
npm test
npm start
```

The tests need no API key: they run the real server against stand-ins for the AI and the chat apps.

| Where | What |
| :--- | :--- |
| `backend/services/planner` | The agent loop |
| `backend/services/tools/toolRegistry.js` | The tools |
| `backend/services/channels` | Telegram, Discord, Slack, WhatsApp |
| `backend/services/security` | Sandbox and permissions |
| `backend/config/providers.js` | AI providers and default models |
| `frontend/src` | Dashboard. All its text is in `i18n.js`, English and Hindi |

- Keep pull requests small, and add a test for behaviour that can break.
- Every text a person reads needs English and Hindi. A test checks the names of tools and permissions.
- After changing the dashboard, run `npm run build` and commit `backend/public`.
- An extra tool for your own use is better as a [plugin or MCP server](README.md#extend-it).

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md).
