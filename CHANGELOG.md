# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

## [3.0.1] - 2026-12-24

### Changed
- The license in `package.json` is now Apache-2.0, the same as in the LICENSE file
- `screenshot-desktop` is fixed at 1.15.8. Some sites still show a [withdrawn malware report](https://github.com/advisories/GHSA-q2mc-9hgr-vmx2) for 1.16.0, which was a false alarm

## [3.0.0] - 2026-12-24

The agent, the server and the dashboard were rewritten. Most features of 2.x depended on retired AI models or were not finished. The chat apps are tested against simulated servers so far; please report problems with real accounts.

### Added
- WhatsApp Business (Cloud API) and Slack (Socket Mode), next to Telegram and Discord, with permission buttons, files, pictures and voice notes
- Answers from local documents (PDF, Word, Excel, PowerPoint, text) with file and page, by meaning and by exact words
- Team accounts with the roles admin, member and viewer
- Docker image and Docker Compose
- MCP servers as a source of tools
- Permissions: ask, always or never for each kind of action, on every channel
- Undo for file changes, and a log of everything the bot did
- `samarthya doctor`, `model`, `slack`, `whatsapp`, `link`, `email` and `config`
- Included database: MongoDB no longer has to be installed
- A complete Hindi version of the dashboard, the commands and the messages, and `/language`
- Automatic tests on Linux, Windows and macOS

### Changed
- Native tool calling replaces commands parsed from text. Lookups that do not depend on each other run in parallel
- Current default models for every provider; `samarthya model` reads the live list
- The browser is controlled through Playwright and the page's accessibility tree instead of screenshots and CSS selectors
- New, faster dashboard
- Telegram uses long polling, so no tunnel is needed
- The npm package shrank from about 100 MB to about 0.2 MB

### Security
- **The server was open to everyone who could reach it.** It now listens on this computer only, and remote access needs a token
- Chat apps answer only accounts linked with a one-time code
- Requests to the private network, links that lead out of the workspace, and requests from other websites are blocked
- Memory encryption is now authenticated (AES-256-GCM)

### Removed
- The Go worker, which was shipped as binaries, and tools that only pretended to work
- Demo login and passwords

### Upgrading from 2.x
- Settings move to `~/.samarthya/.env` on the first start
- `DISCORD_ALLOW_FROM` has no effect any more. Connect each account under Settings > Connected apps
- Node.js 20.19 or newer is needed

## [2.3.0] - 2026-06-01

### Added — Cross-Platform
- **Runtime OS detection** — new `backend/services/system/platform.js` is the single source of truth for OS-specific shell, open command, browser discovery, clipboard and port management across Windows / macOS / Linux
- **Native Node fallback for the Go worker** — `devops_execute_stream` now works on every OS even when the Go binary isn't built for the host (auto-falls back, no more restart loops)
- **Host OS in the system prompt** — the LLM is told the exact OS so it only emits valid commands

### Added — New Skills (10)
- `open_path` (cross-platform start/open/xdg-open), `http_request` (any REST API), `password_generate` (crypto-secure), `qr_generate`, `currency_convert`, `crypto_price`, `url_shorten`, `ip_geolocate`, `translate_text` (Hindi & more), `clipboard_copy`, `hash_text`, `base64_tool`, `timezone_now` — **34 built-in skills total**

### Added — Chat Slash-Commands
- `/help`, `/status`, `/tools`, `/pack`, `/model`, `/whoami`, `/memory`, `/new`, `/version` — work on Web, Telegram & Discord, instantly, with no LLM call

### Security
- **Workspace sandbox now enforced** in `file_read` / `file_write` / `file_list` (was previously bypassed)
- **Chained-command blacklist** — every segment of `&&`, `||`, `;`, `|`, `$()` and backticks is validated, closing the `echo x && rm -rf /` bypass; added Windows-destructive patterns and `sudo` prefix coverage
- `http_request` blocks non-`http(s)` schemes (e.g. `file://`)

### Fixed
- CLI: removed Unix-only `2>/dev/null` from the onboard install step (broke Windows `cmd`); use `--omit=dev`
- CLI: spawn the server via `process.execPath` and run `npm` through the platform-correct shim
- Browser automation: broader Chrome/Edge/Brave/Chromium discovery + `--no-sandbox` on Linux


## [2.2.0] - 2026-03-05

### Added
- **Extreme SEO & GEO Optimization** — 85+ NPM keywords, structured data, Open Graph tags
- **GitHub Community Files** — CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md
- **Issue & PR Templates** — Structured bug reports, feature requests
- **Frontend SEO** — JSON-LD structured data, Open Graph meta, robots.txt, sitemap.xml
- **GEO-Optimized README** — FAQ section, authority statements, use-case examples
- `samarthyabot` CLI alias — both `samarthya` and `samarthyabot` now work

### Changed
- Expanded package description for NPM search discoverability
- Updated `package.json` with homepage, bugs, funding URLs


## [2.1.0] - 2026-03-04

### Added
- **Premium CLI Experience** — Large ASCII banner with Indian flag colors (saffron, white, green)
- **Interactive Setup Wizard** (`samarthya onboard`) — Step-by-step guided API key and channel configuration
- **Loading Spinners & Progress Bars** — Animated terminal output during setup and boot
- **New CLI Commands** — `samarthya telegram`, `samarthya discord`, `samarthya config`, `samarthya model`
- **Auto-Tunnel** — Automatic LocalTunnel + Telegram webhook setup from `samarthya onboard`
- **Model Selector** — Interactive multi-provider model switching with 9 providers and 20+ models
- **Boot Sequence Animation** — Professional startup with step-by-step status indicators


## [2.0.0] - 2026-03-03

### Added
- **Multi-Provider LLM Hub** — Gemini, Claude, DeepSeek, Qwen, OpenRouter, Ollama support
- **Discord Bot Integration** — Full two-way Discord chat with mention-only mode
- **Workspace Security Sandbox** — File/exec restricted to configurable workspace folder
- **Heartbeat Periodic Tasks** — Autonomous task execution from `HEARTBEAT.md` every N minutes
- **Groq/Whisper Voice Transcription** — Voice notes → text in Telegram
- **Sub-Agent Spawn Service** — Non-blocking background agents for long-running tasks
- **Go Micro-Worker** — Live terminal streaming via WebSocket for `npm build`, `git push`, etc.
- **Plugin System** — Drop a `.js` file, get a new AI tool — zero restart
- **Puppeteer Browser Controller** — Real DOM interaction, scraping, clicking, navigating
- **SSH Deployment** — Deploy to remote VPS via password or PEM key from chat
- **Screen Vision** — Gemini Vision analyzes screenshots for UI understanding

### Changed
- Complete React dashboard redesign with dark theme and glassmorphism
- ReAct autonomous planner with multi-step reasoning


## [1.1.4] - 2026-02-28

### Added
- God-Mode features on landing page (Browser DOM, Go Worker, SSH previews)

### Changed
- Moved God Mode UI into frontend Capabilities module


## [1.0.0] - 2026-02-25

### Added
- Initial release
- Gemini AI integration
- Telegram bot with webhook
- Basic file management
- Email sending via Nodemailer
- MongoDB encrypted memory
- AES-256-CBC encryption for memories
- Express REST API + Socket.IO realtime
- React web dashboard


[2.2.0]: https://github.com/mebishnusahu0595/SamarthyaBot/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/mebishnusahu0595/SamarthyaBot/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/mebishnusahu0595/SamarthyaBot/compare/v1.1.4...v2.0.0
[1.1.4]: https://github.com/mebishnusahu0595/SamarthyaBot/compare/v1.0.0...v1.1.4
[1.0.0]: https://github.com/mebishnusahu0595/SamarthyaBot/releases/tag/v1.0.0
