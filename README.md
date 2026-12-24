<div align="center">

<img src="https://raw.githubusercontent.com/mebishnusahu0595/SamarthyaBot/main/docs/logo.png" width="170" alt="SamarthyaBot">

**A self-hosted AI agent that does the work, not just the talking.**

It uses the browser, files, terminal and email on your own computer, and asks before it does anything risky.
Talk to it in English, Hindi or Hinglish, from a web dashboard, Telegram, Discord, Slack or WhatsApp.

[![npm](https://img.shields.io/npm/v/samarthya-bot)](https://www.npmjs.com/package/samarthya-bot)
[![downloads](https://img.shields.io/npm/dt/samarthya-bot)](https://www.npmjs.com/package/samarthya-bot)
[![CI](https://github.com/mebishnusahu0595/SamarthyaBot/actions/workflows/ci.yml/badge.svg)](https://github.com/mebishnusahu0595/SamarthyaBot/actions/workflows/ci.yml)
[![stars](https://img.shields.io/github/stars/mebishnusahu0595/SamarthyaBot)](https://github.com/mebishnusahu0595/SamarthyaBot/stargazers)

[Quick start](#quick-start) · [What it can do](#what-it-can-do) · [Chat apps](#chat-apps) · [Your documents](#ask-your-own-documents) · [Security](#security) · [Docker](#docker) · [Extend](#extend-it)

<img src="https://raw.githubusercontent.com/mebishnusahu0595/SamarthyaBot/main/docs/demo.gif" width="860" alt="The bot compares the weather of three cities, saves a CSV file, asks for permission and runs a command">

</div>

## Quick start

You need [Node.js](https://nodejs.org) 20.19 or newer. A database is included.

```bash
npm install -g samarthya-bot
samarthya onboard     # choose an AI and paste its key
samarthya gateway     # start, then open http://localhost:5000
```

Google Gemini has a [free key](https://aistudio.google.com/apikey). For a setup where nothing leaves your computer, choose Ollama.

Then ask for something real:

- "Find the three best-rated laptops under 50,000 rupees and put them in a table."
- "Every morning at 8, send me the weather and the top five news stories."
- "Open the state electricity board's site, find my bill page and stop before payment."
- "What does my rent agreement say about the deposit?"
- "GSTR-3B ki due date se teen din pehle yaad dilana."

## What it can do

| | |
| :--- | :--- |
| **Browser** | Opens pages in a real Chrome, Edge or Brave, reads them, clicks, fills in forms and takes screenshots. Keeps you signed in between tasks. |
| **Files and terminal** | Creates, edits and searches files, runs commands, and works on servers over SSH. File changes can be undone with one click. |
| **Schedules** | Reminders and complete tasks, once or repeating. Results arrive in the dashboard and in your chat app. |
| **Documents** | Answers from your PDF, Word, Excel, PowerPoint and text files, and names the file and page. |
| **Web and email** | Searches and reads the web, calls APIs, sends email with attachments. |
| **Pictures and voice** | Understands screenshots, photos and voice notes. |
| **India** | GST due dates and amounts, UPI payment QR codes made offline, and Aadhaar and PAN masking. |
| **Memory** | Remembers what you tell it, encrypted with AES-256-GCM. |
| **Team** | Admin, member and viewer roles. Everyone has separate files, chats and memory. |

It makes a plan, runs independent lookups at the same time, checks every result, and tries another way when a step fails. After 25 steps it stops and asks whether to go on.

<table>
<tr>
<td width="50%"><img src="https://raw.githubusercontent.com/mebishnusahu0595/SamarthyaBot/main/docs/approval.png" alt="The bot asks for permission before it runs a command"></td>
<td width="50%"><img src="https://raw.githubusercontent.com/mebishnusahu0595/SamarthyaBot/main/docs/hindi.png" alt="The dashboard in Hindi"></td>
</tr>
<tr>
<td align="center">It asks before it runs a command</td>
<td align="center">The whole app in Hindi</td>
</tr>
</table>

## AI providers

Google Gemini, Anthropic Claude, OpenAI, Groq, DeepSeek, Mistral, Qwen, OpenRouter, Ollama (offline), and any server with an OpenAI-compatible API, such as LM Studio or vLLM.

`samarthya model` shows the models your provider offers today, so you are not tied to a list in this repository. If a model is retired, the bot tells you, and with Gemini it switches to a current one.

## Chat apps

Each command tells you where to get the keys and checks them.

| App | Set up | Needs a public address |
| :--- | :--- | :--- |
| Telegram | `samarthya telegram` | No |
| Discord | `samarthya discord` | No |
| Slack | `samarthya slack`, with [this app manifest](docs/slack-manifest.yml) | No |
| WhatsApp Business (Cloud API) | `samarthya whatsapp` | Yes. `samarthya tunnel` gives a temporary one |

Then open **Settings > Connected apps** in the dashboard and send the code it shows to the bot. The bot ignores every account that is not connected this way.

In any chat, `/help` lists the commands. Useful ones: `/jobs`, `/undo`, `/stop`, `/permissions`, `/language hindi`. On Slack and Discord, write `!` instead of `/`.

## Ask your own documents

Put files into the `knowledge` folder on the Files page. They are indexed on their own, and again whenever they change. Search combines meaning and exact words, so a question in Hindi finds an answer in an English document.

- Documents in `shared` can be read by the whole team.
- `samarthya config set KNOWLEDGE_DIRS /path/one,/path/two` adds more folders for the admin.
- Meaning-based search needs a Gemini, OpenAI, Mistral or Qwen key, or Ollama. Without one, search uses exact words.

## Team

**Settings > Team** creates an account and a sign-in link for each person.

| Role | Can do |
| :--- | :--- |
| Admin | Everything, including managing the team |
| Member | Own files, browser, reminders. Terminal, email and plugins only if an admin allows them |
| Viewer | Ask questions and read documents |

The dashboard listens only on your own computer. To open it to your network, run `samarthya config set HOST 0.0.0.0`; other devices then need a token. Anyone who uses the computer it runs on is the owner, unless you set `REQUIRE_LOGIN` to `true`.

## Security

- **You decide.** Terminal commands, email, sending data to APIs, desktop access and plugins ask first. Each can be set to always, ask or never.
- **Some things always ask**, whatever the settings: buttons on websites that pay, order, transfer money or delete.
- **Sandbox.** File tools stay inside the workspace folder. Destructive commands are blocked. Tools cannot reach your private network.
- **Web pages are data, not orders.** Text on a page or in a document is not treated as an instruction from you.
- **Everything is logged** on the Activity page, with passwords and keys hidden.
- **Emergency stop** on the Tasks page ends all running work and schedules.

Files, chats, memory and logs stay on your computer. Your messages and the content needed for a task go to the AI provider you chose, unless you use Ollama. No agent is free of mistakes: a command you approve runs with your rights, so read it first. More in [SECURITY.md](SECURITY.md).

## Docker

```bash
git clone https://github.com/mebishnusahu0595/SamarthyaBot.git && cd SamarthyaBot
docker compose up -d
docker compose exec bot samarthya onboard
docker compose exec bot samarthya config get ACCESS_TOKEN   # to sign in at http://localhost:5000
```

This starts the bot with its own Chromium, and MongoDB. The bot sees only its own files, not those of your computer.

## Extend it

**MCP servers.** Add any [Model Context Protocol](https://modelcontextprotocol.io) server to `~/.samarthya/mcp.json` and restart:

```json
{ "mcpServers": { "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "..." } } } }
```

**Plugins.** One file in the `plugins` folder of the workspace (`~/SamarthyaBot_Files/plugins/dice.js`) is one tool:

```js
module.exports = {
    name: 'roll_dice',
    description: 'Roll a dice and return the number.',
    parameters: { sides: { type: 'number', description: 'Default 6' } },
    async execute({ sides = 6 }) {
        return { success: true, result: String(1 + Math.floor(Math.random() * sides)) };
    },
};
```

**Standing tasks.** Every line that starts with `- ` in `HEARTBEAT.md` in the workspace is done every 30 minutes.

## Settings

`samarthya config set NAME VALUE` changes a setting, and [.env.example](.env.example) lists all of them. They are kept in `~/.samarthya/.env`. If something does not work, `samarthya doctor` checks the AI, the browser and the chat apps.

## Develop

```bash
npm install && npm test      # real server, stand-ins for the AI and the chat apps
npm start
npm --prefix frontend install && npm --prefix frontend run dev
```

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). If SamarthyaBot is useful to you, a star helps others find it.

## License

[Apache License 2.0](LICENSE). Made in India by [Bishnu Prasad Sahu](https://github.com/mebishnusahu0595).
