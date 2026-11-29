# Familiar

**Talk to your computer, and Claude Code does it while showing you on screen what it sees and does.**

Familiar is a voice-controlled agent for macOS and Windows. It watches the screen, marks and labels what it means over the top of it, speaks its answers, and uses the mouse and keyboard. It runs the Claude Code you already have installed and signed in, and uses only what is on screen and what the system openly exposes.

- **Using it?** [Install it](#install), then [talk to it](#use-it).
- **Changing what it does or which models it uses?** See [Settings](#settings).
- **Working on the code?** See [Develop](#develop) and [How Familiar works](docs/how-it-works.md).

Pre-release: macOS is the main platform; Windows builds in CI and is less tested.

## Install

1. Install [Claude Code](https://claude.com/claude-code) and sign in, so `claude` works in a terminal.
2. Download `Familiar.dmg` (macOS) or `Familiar-Setup.exe` (Windows) from the [releases](https://github.com/developer239/familiar/releases), or [build it yourself](#package-an-installer).
3. On macOS, drag Familiar to Applications and open it. Allow the microphone, Screen Recording, Accessibility and Input Monitoring when macOS asks, then open Familiar again.

Familiar runs in the menu bar (the system tray on Windows), from where you can listen, switch always-on listening, open the settings folder or quit.

## Use it

- Say "Hey Familiar, ..." or press **ctrl+shift+space** and speak. A new request cuts off whatever Familiar was doing.
- Press **ctrl+shift+l** for always-on listening: Familiar hears everything said and acts only on what is meant for it. Press it again to stop.
- Press **F12** to stop Familiar at once, wherever you are.
- `familiar log` follows what the agent is thinking and doing, and `familiar help` lists the commands the agent uses. The command is inside the app, at `/Applications/Familiar.app/Contents/MacOS/familiar` on macOS and in the install folder on Windows.

## Settings

Familiar keeps its settings in `config.toml` in its folder: `~/Library/Application Support/Familiar` on macOS and `%APPDATA%\Familiar` on Windows (or the folder `FAMILIAR_HOME` names). Put only the keys you change there; [`app/defaults/config.toml`](app/defaults/config.toml) lists every key with its default and what it does. That is where you choose:

- the Claude model and effort, for example a stronger Opus model for harder work;
- the speech to text program, model and language;
- the voice, the hotkeys and the timings.

Familiar refuses to start on a key or a value type it does not know, and says which.

Its personality and behaviour, including when to ignore speech that is not meant for it, are in [`app/defaults/personality.md`](app/defaults/personality.md). To change them, copy that file into the Familiar folder, edit it, and name it in `config.toml` under `[agent]` as `personality`. The agent keeps what it learns about each app in `memory/<app>.md` in the same folder.

## Develop

You need [Bun](https://bun.sh), CMake, Ninja and a C++23 compiler (Xcode on macOS, MSVC on Windows).

```sh
bun install
bun run build                              # engine, whisper-cli and the familiar command, into build/
bun tools/fetch-whisper.ts                 # the speech to text model, into build/models/
bun run familiar start --listen --allow-input
bun run test                               # end-to-end tests on saved screens and sounds
bun run typecheck && bun run lint && bun run format:check
```

### Package an installer

```sh
bun run package --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile <profile>   # macOS
bun run package --adhoc                                                                                # macOS, this Mac only
bun run package                                                                                        # Windows, needs Inno Setup
```

This writes `build/Familiar.dmg` or `build/Familiar-Setup.exe`. Pushing a `v*` tag builds both in CI and publishes them as a release.
