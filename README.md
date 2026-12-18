# Diptych

**The AI models you choose, in one fast, full-screen terminal app.**

Diptych lets you chat with ChatGPT, Claude, DeepSeek and more without leaving your terminal. It comes with no AI built in: you add the models you want as extensions, and nothing else. Switch models in a keystroke, watch replies stream in with full markdown and code highlighting, and see exactly what every message costs. Your keys stay on your machine, and requests go straight from your computer to the provider.

Diptych is built by [Anfractus](https://github.com/Anfractus).

## Why Diptych

- **Replies keep going.** Close the window in the middle of a long answer and Diptych finishes it anyway. Open Diptych again and the full reply is waiting. You can also start a new chat while another reply is still being written.
- **Your shell, right next to your chats.** Open a real terminal inside Diptych with `/terminal`. Terminals run in diptych-core, our terminal engine written in Rust, so programs in them keep running after you close Diptych, and are right where you left them when you come back. Open terminals on your own servers too, right next to the ones on your computer, and browse their files and see what changed without leaving Diptych.
- **Only the AI you choose.** Diptych starts empty. Add Claude, ChatGPT, DeepSeek or the OpenAI API as extensions, side by side, and press `ctrl+p` to pick another model mid-conversation. Anyone can write an extension for another model.
- **Extensions can't look around.** Each extension runs in a process of its own that can read only its own folder: it cannot open your files, write anywhere or start programs. It gets your key with each request and never keeps it.
- **Use the ChatGPT plan you already pay for.** Sign in with your ChatGPT Plus or Pro account and chat on your subscription. No API key needed.
- **Know what you spend.** Every pay-as-you-go reply shows its token count and cost, plus a running total for the chat. DeepSeek's peak and off-peak prices are applied automatically, and you can show costs in your own currency too.
- **See the model think.** Thinking models stream their reasoning live. Fold it away with `ctrl+r`, toggle thinking with `ctrl+t`, and set the effort to low, high or max.
- **Made for the keyboard.** A chat list, a model picker and slash commands, all reachable without touching the mouse.
- **Smooth, flicker-free rendering.** Synchronized output and a full-screen layout keep long, fast-streaming replies steady.
- **Private by design.** Keys and sessions are stored locally in a file only your user can read. Diptych has no servers between you and the model.

## Models

Every AI model comes to Diptych as an extension. These are made by Anfractus:

| Extension | How you connect | Billing |
|---|---|---|
| **DeepSeek** | API key | Pay as you go, cost shown per message |
| **ChatGPT** | Sign in with your ChatGPT account | Your Plus or Pro plan |
| **OpenAI API** | API key | Pay as you go |
| **Claude** | API key | Pay as you go, cost shown per message |

DeepSeek includes the latest `deepseek-flash` (V4.1 Flash) and the most capable `deepseek-v4-pro`. Claude includes Opus, Sonnet, Haiku and Fable. Claude, ChatGPT and OpenAI models are loaded live from your account, so new models show up as soon as they are available to you.

## Install

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
git clone https://github.com/Anfractus/diptych.git
cd diptych
npm install
npm run build   # also builds the extensions, into extensions/<name>/dist
npm link        # makes the `diptych` command available everywhere
diptych
```

Prefer not to link? Run `npm start` from the project folder instead.

Diptych runs in any modern terminal: Windows Terminal, iTerm2, kitty, WezTerm, GNOME Terminal and others.

## Get started

First add the models you want. Each extension is a folder in `extensions/`, built by `npm run build`. From the folder you cloned Diptych into, type:

```
/extensions add extensions/deepseek/dist
/extensions add extensions/claude/dist
```

Add `extensions/chatgpt/dist` and `extensions/openai/dist` the same way. `/extensions` lists what you added, and `/extensions remove deepseek` takes one away again; your chats stay. Add only extensions you trust: one added from a folder has not been reviewed by anyone.

Then set each one up:

### DeepSeek

1. Create an API key at [platform.deepseek.com](https://platform.deepseek.com/api_keys) and add some balance.
2. In Diptych, type `/key deepseek`, paste the key and press Enter.
3. Start chatting. Press `ctrl+p` to switch models.

### ChatGPT (with your subscription)

1. Type `/login chatgpt`. Your browser opens.
2. Sign in with your ChatGPT account and allow Diptych to use your plan.
3. Back in the terminal, your ChatGPT models are ready.

Plan usage is available on ChatGPT Plus and Pro, and counts toward your plan's usage limits. You can check what's left at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage). To disconnect, type `/logout chatgpt`.

### OpenAI API

Type `/key openai`, paste a key from [platform.openai.com](https://platform.openai.com/api-keys), then pick a model.

### Claude

1. Create an API key in the [Claude Console](https://platform.claude.com/keys/api-keys) and add some credit.
2. Type `/key claude`, paste the key and press Enter.
3. Press `ctrl+p` and pick a Claude model.

Every reply shows what it cost, prompt caching included. On models that support it, a request one model declines is answered by another Claude model, and the reply names the model that wrote it.

## Terminals

Diptych can open real shell terminals next to your chats. Terminals are run by [diptych-core](https://github.com/Anfractus/diptych-core), a small program written in Rust that keeps them alive in the background: close Diptych, even close your terminal window, and your builds, servers and agents keep running.

Install diptych-core with one line. On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Anfractus/diptych-core/main/install.ps1 | iex
```

On macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/Anfractus/diptych-core/main/install.sh | sh
```

The script downloads the latest release for your system, checks it against the release's checksums and installs it where Diptych finds it: on your `PATH` on Windows, in `~/.local/bin` on macOS and Linux. Run it again to update. You can also [download it yourself](https://github.com/Anfractus/diptych-core/releases/latest) and put it on your `PATH`, or set `DIPTYCH_CORE` to its full path. diptych-core is not code-signed yet, so with Windows' Smart App Control on it can't run for now; [its README](https://github.com/Anfractus/diptych-core#install) has the details.

1. In Diptych, type `/terminal`, or press `tab` and pick **+ New terminal**. The terminal opens in the folder you started Diptych from, running your usual shell.
2. Everything you type goes to the terminal, `ctrl+c` included. Press `ctrl+]` to step back to the list, where `enter` opens a chat or another terminal and `x` closes the selected terminal.

Scroll back with the mouse wheel or `shift+pgup` to see the terminal's whole history, including everything printed while Diptych was closed. Move with `↑ ↓ pgup pgdn`, press `esc` to return, or just keep typing: you are taken back and the key goes to the program.

The mouse works the way you expect: click a terminal to type into it, click a chat or terminal in the list to open it, and programs that use the mouse, such as editors and system monitors, get your clicks and scrolls. While a terminal is on screen, hold `shift` as you drag to select text.

Every terminal diptych-core is running shows up in the list, including ones you started from its own command line. When a program ends, its last screen stays readable until you close it.

**Back after a restart.** Restart your computer and your terminals are back in the list, with their names and folders. Shells open again by themselves. Other programs wait for you, marked `↻`: open one to see the exact command it would run, then press `enter` to run it again, or `s` to open a shell in its folder instead. Programs can ask to come back a certain way, such as an editor reopening the files you had open (with the OSC 7577 escape sequence), and nothing runs until you say so.

**Your own servers.** Add a server once with diptych-core (`diptych-core machine add me@my-server`, see its README), and it gets a section of its own in the list, with its terminals and its own **+ New terminal**. You can also type `/terminal my-server`. These terminals run on the server itself, so builds and agents keep going even while your laptop is off, and everything here works the same way: history, the mouse, status marks, and coming back after the server restarts. Diptych talks to each server over a single SSH connection, however many of its terminals you have open. A server that cannot be reached is marked in the list, and Diptych keeps checking on it.

**Know when an agent needs you.** Programs and coding agents that report their status (with the OSC 7501 escape sequence) show it right in Diptych: `◌` while they work, `✓` when they are done, `!` when they wait for your approval or answer, and `✗` when they fail. The terminal's title bar shows what they are doing, such as `working 40%: Building the app`. When a terminal in the background finishes, fails or starts waiting for you, Diptych tells you in the status bar and rings the bell, so you can get on with something else while your agents work.

## Files

See what is in a project without leaving Diptych. Type `/files` to browse the folder you started Diptych from, `/files ~/notes` for any other folder, or `/files my-server` for your home folder on one of your servers. In the list, press `f` on a terminal to open the folder it is in.

Folders sit on the left and open in place with `→` or `enter`. The selected file is shown on the right with line numbers, so you can read code, logs and configs as they are. Scroll it with `shift+↑ ↓` or `pgup pgdn`, press `backspace` to go up a folder, and `esc` to go back. The view keeps itself up to date: when a build writes a file or an agent edits one, the tree and the file on screen change with it, on your servers too. Files are only ever read, never changed, and names and text that try to pass escape sequences to your terminal are shown as plain symbols.

## Changes

See what you or your agents changed since the last commit. Type `/diff` in a git repository, `/diff ~/code/web` for another one, or `/diff my-server ~/app` for one on your servers. Press `d` on a terminal in the list to see the changes in its folder, or `d` in the file view.

Changed files are listed on the left with what happened to them (`M` changed, `A` added, `D` deleted, `R` renamed, `?` not added to git yet) and how many lines each gained and lost. The selected file's changes are on the right, with the line numbers of the last commit and of the file now. Press `enter` to give the diff the whole view, and `s` to switch between one column and side by side; with room enough, diffs are side by side by themselves. Staged or not, everything that differs from the last commit is shown.

The list keeps up as you work: save a file, let an agent edit one, or make a commit, and it changes with it. Press `f` to see the selected file in the file view. Diptych only reads your repository: git runs without taking any lock, so it never gets in the way of the git commands you or your agents run.

## Commands

| Command | What it does |
|---|---|
| `/new` | Start a new chat |
| `/model` | Pick a model |
| `/extensions` | List the AI models you added |
| `/extensions add <folder>`, `/extensions remove <name>` | Add a model's extension from a folder, or remove one |
| `/key <name>` | Set an extension's API key, e.g. `/key claude` |
| `/login <name>`, `/logout <name>` | Sign in or out, e.g. `/login chatgpt` for your ChatGPT plan |
| `/think [on\|off]` | Toggle thinking mode |
| `/effort low\|high\|max` | Set the thinking effort |
| `/system <text>` | Set a system prompt (leave empty to clear it) |
| `/currency <code> <rate>` | Also show costs in your currency, e.g. `/currency EUR 0.92` (`/currency off` to stop) |
| `/delete` | Delete the current chat |
| `/terminal [machine]` | Open a new terminal, on this computer or on one of your servers |
| `/files [machine] [folder]` | Browse files, on this computer or on one of your servers |
| `/diff [machine] [folder]` | See what changed since the last git commit |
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
| `tab` | Jump to the list of chats and terminals and back |
| `ctrl+]` | Leave a terminal and go back to the list |
| `x` | Close the terminal selected in the list |
| `f` | Browse the folder of the terminal selected in the list |
| `d` | See what changed in the git repository of the terminal selected in the list |
| `enter`, `s` | In the changes: give the diff the whole view, show it side by side |
| `shift+pgup`, mouse wheel | Scroll back through a terminal's history |
| `enter`, `s` | In a terminal marked `↻`: run its program again, or open a shell instead |
| `↑ ↓`, `pgup pgdn` | Scroll through messages |
| `esc` | Stop a streaming reply, close a panel |
| `ctrl+c` | Quit (inside a terminal it goes to the program) |

## The background service

Your chats, keys and sign-ins are handled by a small Diptych service that runs in the background on your computer. Every Diptych window connects to it, which is why a reply keeps going after you close the window, and why two windows show the same chats live.

You never have to manage it: Diptych starts it when needed, and it exits by itself after 30 minutes with no window open and nothing running. If you want to check on it:

```bash
diptych service status   # is it running, and is anything being written?
diptych service stop     # stop it (replies in progress are saved first)
```

The service only accepts connections from your own user account on this computer.

## Your data

Everything Diptych stores lives in one folder on your computer:

- Windows: `%APPDATA%\diptych\Config\`
- macOS: `~/Library/Preferences/diptych/`
- Linux: `~/.config/diptych/`

`settings.json` holds your preferences, `credentials.json` holds your keys and ChatGPT session (readable only by your user), `chats/` holds your conversations, and `extensions/` the extensions you added. `service-token` lets Diptych windows prove to the background service that they belong to you, and `service.log` records when the service starts and stops (never your messages or keys). Set `DIPTYCH_HOME` to use a different folder.

If one of these files is ever damaged, Diptych never overwrites it. It moves the file aside as `<name>.corrupt-<time>`, tells you where it went, and starts fresh, so your keys and chats can always be recovered.

## Roadmap

- [ ] **Diptych for desktop** on Windows, macOS and Linux, with two sides: **Chat** for conversations and **Code** for terminals and coding agents
- [x] Real shell terminals inside Diptych, powered by [diptych-core](https://github.com/Anfractus/diptych-core)
- [x] Chats that keep running after you close the window
- [ ] Coding agents that keep running after you close the window. Start a chat in your terminal and pick it up in the desktop app
- [x] A file tree and file viewer that follow every change, on your computer and your servers
- [x] See what your agents changed with side-by-side diffs
- [x] Terminals on your own servers over SSH: your agents keep running there, even while your laptop is off
- [x] See at a glance when an agent is working, done or waiting for you
- [x] Terminals that come back after you restart your computer
- [ ] Desktop notifications the moment an agent finishes or needs you
- [x] Claude (with an API key)
- [x] AI models as extensions, each in a process of its own that can read only its own folder
- [ ] A catalog of extensions, added in one click from Diptych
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
| `packages/host` | The background chat service: keys, chat history, and running the extensions |
| `packages/extension` | What an extension is written with: it answers Diptych's requests over stdin and stdout |
| `extensions/*` | The extensions made by Anfractus, and `extensions/example`, a starting point for your own |
| `packages/client` | How the apps reach the chat service and diptych-core: terminals, files and changes, and finding the math in a reply |
| `packages/tui` | The `diptych` terminal app |
| `apps/desktop` | The desktop app, an early preview with chats (math in replies is typeset), terminals, files and changes in one window, and your keys and sign-ins in Settings |

The tests never call the real APIs, and talk to a stand-in for diptych-core. To also test against the real one, point `DIPTYCH_CORE` at it:

```bash
DIPTYCH_CORE=/path/to/diptych-core npm test
```

To try the desktop app (it needs Node 22.12 or newer; the first run downloads Electron):

```bash
npm run desktop       # builds and opens it
npm run desktop:dev   # changes to the window show up as you save
npm run desktop:dist  # packages it for your system, in apps/desktop/release/dist
```

The package is an installer on Windows, a dmg and a zip on macOS, and an AppImage and a deb on Linux. It is not signed yet, so Windows and macOS ask before you open it the first time.

Without diptych-core, the desktop app offers to install it for you, in the same place the install script uses.

On macOS and Linux you can also drive the full interface in a virtual terminal and save screenshots of every step:

```bash
pip install pyte pillow
python3 test/tui_check.py /tmp/diptych-screens
```

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## License

Copyright 2026 Anfractus.

Diptych is open source under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). The `packages/protocol` package, which apps use to talk to the Diptych service, `packages/extension`, which extensions are written with, and the `extensions/example` extension are under the more permissive [Apache License 2.0](packages/protocol/LICENSE), so you can build your own apps, integrations and extensions on them under the license you choose.

"Diptych" and "Anfractus" are trademarks of Anfractus; see the [trademark policy](TRADEMARKS.md).
