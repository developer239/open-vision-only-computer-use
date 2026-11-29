# Familiar

**Talk to your computer: Claude Code does what you ask and draws its thinking on the screen as it goes.**

Familiar is a voice-controlled Claude Code agent for macOS and Windows. It watches the screen, marks and labels things on an overlay to show you its answers, speaks, and uses the mouse and keyboard. It runs the Claude Code you already have installed and signed in, and uses only what is on screen and what the system openly exposes.

- **Using Familiar?** [Install it](#install), then [talk to it](#talk-to-it).
- **Changing its model, voice or personality?** Read [Change Familiar's settings](docs/settings.md).
- **Working on the code?** Start with [Develop](#develop) and [How Familiar works](docs/how-it-works.md).

Pre-release: no release is published yet, so installers are built from source. macOS is the main platform; Windows passes CI but is less tested in use.

## Install

You need Claude Code installed and signed in, so `claude` works in a terminal, and macOS 14 or later, or 64-bit Windows 10 or later on a processor with AVX2.

1. Install [Claude Code](https://claude.com/claude-code) and sign in.
2. Get `Familiar.dmg` (macOS) or `Familiar-Setup.exe` (Windows) from the [releases](https://github.com/developer239/familiar/releases) once one is published, or [build it](docs/release.md).
3. On macOS, drag Familiar to Applications and open it. Allow the microphone, Screen Recording, Accessibility and Input Monitoring when macOS asks, then open Familiar again. A build signed ad hoc, which is what CI makes, opens only after you allow it in System Settings.
4. On Windows, run `Familiar-Setup.exe`. It installs for your user, can start Familiar when you sign in, and needs no screen or input permissions.

Familiar runs in the menu bar (the system tray on Windows) as a magenta ring. Its menu turns always-on listening on or off, opens your settings or quits. If Familiar stops on an error, it shows the end of its log and where the whole log is.

## Talk to it

- Hold **ctrl+shift+space** while you speak, and let go when you are done. Familiar says "Okay", shows what it heard and gets to work. Short answers such as "yes" count too.
- Pressing it cuts off whatever Familiar was saying or doing.
- Press **ctrl+shift+l** for always-on listening: Familiar hears everything said in the room and acts only on what is meant for it. When it is not sure, it stays quiet. Press it again to stop.
- Press **F12** to stop Familiar at once, wherever you are.

Familiar tells you what it understood before it starts, says what it finds as it goes, and marks the answer on screen: the place you asked about, or numbered steps. It takes the obvious next steps on its own, and asks before anything hard to undo that you did not ask for, such as deleting, sending, paying or closing unsaved work.

`familiar log` follows what the agent is thinking and doing. The `familiar` command is inside the app, at `/Applications/Familiar.app/Contents/MacOS/familiar` on macOS, and in the install folder on Windows.

## Settings

Familiar keeps your settings in `config.toml` in its folder: `~/Library/Application Support/Familiar` on macOS and `%APPDATA%\Familiar` on Windows, or the folder `FAMILIAR_HOME` names. **Settings** in the menu opens that folder, creating a `config.toml` with every setting commented out if there is none. Change only the keys you need, then quit and open Familiar again.

That is where you choose the Claude model and effort, the speech model and language, the voice, the hotkeys and the timings. [`app/defaults/config.toml`](app/defaults/config.toml) lists every key with its default. Familiar refuses to start on a key or a value it does not know, and says which.

Its personality and behaviour are in [`app/defaults/personality.md`](app/defaults/personality.md), and you can replace them with your own file. [Change Familiar's settings](docs/settings.md) has examples for each change, the personality and what Familiar remembers about your apps.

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

`bun run familiar help` lists the commands the agent uses. CI runs the checks, the build and the tests on macOS and Windows for every push to `main`. [How Familiar works](docs/how-it-works.md) covers listening, turns, reflexes, marks, the processes and the engine's test options.

## Package and release

`bun run package` writes `build/Familiar.dmg` or `build/Familiar-Setup.exe`, and a `v*` tag builds both in CI and publishes them as a release. [Package and release Familiar](docs/release.md) has the signing, notarization and Windows steps.
