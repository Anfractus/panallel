# Panallel

**All your AI models in one fast, full-screen terminal app.**

Panallel lets you chat with ChatGPT, DeepSeek and more without leaving your terminal. Switch models in a keystroke, watch replies stream in with full markdown and code highlighting, and see exactly what every message costs. Your keys stay on your machine, and requests go straight from your computer to the provider.

Panallel is built by [Anfractus](https://github.com/Anfractus).

## Why Panallel

- **Replies keep going.** Close the window in the middle of a long answer and Panallel finishes it anyway. Open Panallel again and the full reply is waiting. You can also start a new chat while another reply is still being written.
- **Every model, one window.** DeepSeek, ChatGPT and the OpenAI API side by side. Press `ctrl+p` and pick another model mid-conversation.
- **Use the ChatGPT plan you already pay for.** Sign in with your ChatGPT Plus or Pro account and chat on your subscription. No API key needed.
- **Know what you spend.** Every pay-as-you-go reply shows its token count and cost, plus a running total for the chat. DeepSeek's peak and off-peak prices are applied automatically, and you can show costs in your own currency too.
- **See the model think.** DeepSeek's thinking mode streams its reasoning live. Fold it away with `ctrl+r`, toggle thinking with `ctrl+t`, and set the effort to low, high or max.
- **Made for the keyboard.** A chat list, a model picker and slash commands, all reachable without touching the mouse.
- **Smooth, flicker-free rendering.** Synchronized output and a full-screen layout keep long, fast-streaming replies steady.
- **Private by design.** Keys and sessions are stored locally in a file only your user can read. Panallel has no servers between you and the model.

## Supported models

| Provider | How you connect | Billing |
|---|---|---|
| **DeepSeek** | API key | Pay as you go, cost shown per message |
| **ChatGPT** | Sign in with your ChatGPT account | Your Plus or Pro plan |
| **OpenAI API** | API key | Pay as you go |

DeepSeek includes the latest `deepseek-flash` (V4.1 Flash) and the most capable `deepseek-v4-pro`. ChatGPT and OpenAI models are loaded live from your account, so new models show up as soon as they are available to you.

## Install

You need [Node.js](https://nodejs.org) 20.6 or newer.

```bash
git clone https://github.com/Anfractus/Panallel.git
cd Panallel
npm install
npm run build
npm link        # makes the `panallel` command available everywhere
panallel
```

Prefer not to link? Run `npm start` from the project folder instead.

Panallel runs in any modern terminal: Windows Terminal, iTerm2, kitty, WezTerm, GNOME Terminal and others.

## Get started

### DeepSeek

1. Create an API key at [platform.deepseek.com](https://platform.deepseek.com/api_keys) and add some balance.
2. In Panallel, type `/key deepseek`, paste the key and press Enter.
3. Start chatting. Press `ctrl+p` to switch models.

### ChatGPT (with your subscription)

1. Type `/login chatgpt`. Your browser opens.
2. Sign in with your ChatGPT account and allow Panallel to use your plan.
3. Back in the terminal, your ChatGPT models are ready.

Plan usage is available on ChatGPT Plus and Pro, and counts toward your plan's usage limits. You can check what's left at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage). To disconnect, type `/logout chatgpt`.

### OpenAI API

Type `/key openai`, paste a key from [platform.openai.com](https://platform.openai.com/api-keys), then pick a model.

## Commands

| Command | What it does |
|---|---|
| `/new` | Start a new chat |
| `/model` | Pick a model |
| `/key deepseek`, `/key openai` | Set an API key |
| `/login chatgpt`, `/logout chatgpt` | Connect or disconnect your ChatGPT plan |
| `/think [on\|off]` | Toggle DeepSeek thinking mode |
| `/effort low\|high\|max` | Set the thinking effort |
| `/system <text>` | Set a system prompt (leave empty to clear it) |
| `/currency <code> <rate>` | Also show costs in your currency, e.g. `/currency EUR 0.92` (`/currency off` to stop) |
| `/delete` | Delete the current chat |
| `/help` | Show all commands and shortcuts |
| `/quit` | Exit |

## Keyboard shortcuts

| Key | Action |
|---|---|
| `enter` | Send (`alt+enter` for a new line) |
| `ctrl+p` | Model picker |
| `ctrl+n` | New chat |
| `ctrl+t` | Toggle thinking mode |
| `ctrl+r` | Show or hide the thinking |
| `tab` | Jump to the chat list and back |
| `↑ ↓`, `pgup pgdn` | Scroll through messages |
| `esc` | Stop a streaming reply, close a panel |
| `ctrl+c` | Quit |

## The background service

Your chats, keys and sign-ins are handled by a small Panallel service that runs in the background on your computer. Every Panallel window connects to it, which is why a reply keeps going after you close the window, and why two windows show the same chats live.

You never have to manage it: Panallel starts it when needed, and it exits by itself after 30 minutes with no window open and nothing running. If you want to check on it:

```bash
panallel service status   # is it running, and is anything being written?
panallel service stop     # stop it (replies in progress are saved first)
```

The service only accepts connections from your own user account on this computer.

## Your data

Everything Panallel stores lives in one folder on your computer:

- Windows: `%APPDATA%\panallel\Config\`
- macOS: `~/Library/Preferences/panallel/`
- Linux: `~/.config/panallel/`

`settings.json` holds your preferences, `credentials.json` holds your keys and ChatGPT session (readable only by your user), and `chats/` holds your conversations. `service-token` lets Panallel windows prove to the background service that they belong to you, and `service.log` records when the service starts and stops (never your messages or keys). Set `PANALLEL_HOME` to use a different folder.

If one of these files is ever damaged, Panallel never overwrites it. It moves the file aside as `<name>.corrupt-<time>`, tells you where it went, and starts fresh, so your keys and chats can always be recovered.

## Roadmap

- [ ] **Panallel for desktop** on Windows, macOS and Linux, with two sides: **Chat** for conversations and **Code** for terminals and coding agents
- [ ] Real shell terminals inside Panallel, powered by [panallel-core](https://github.com/Anfractus/panallel-core)
- [x] Chats that keep running after you close the window
- [ ] Coding agents that keep running after you close the window. Start a chat in your terminal and pick it up in the desktop app
- [ ] See what your agents changed: a file tree, a file viewer and side-by-side diffs
- [ ] Remote machines: run your agents on your own server over SSH, even while your laptop is off
- [ ] Notifications the moment an agent finishes or needs you
- [ ] Claude (with an API key)
- [ ] Local models: Ollama, llama.cpp, LM Studio
- [ ] Gemini
- [ ] Images and file attachments
- [ ] Keys stored in your operating system's keychain
- [ ] Multiple ChatGPT accounts

## Development

```bash
npm install
npm test        # builds every package and runs the tests against a local mock server
```

The project is a set of packages:

| Package | What it is |
|---|---|
| `packages/protocol` | The messages the service and the apps exchange, plus shared types |
| `packages/host` | The background chat service: models, keys, sign-in and chat history |
| `packages/tui` | The `panallel` terminal app |

The tests never call the real APIs. On macOS and Linux you can also drive the full interface in a virtual terminal and save screenshots of every step:

```bash
pip install pyte pillow
python3 test/tui_check.py /tmp/panallel-screens
```
