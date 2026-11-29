# Vision - Open Source Computer Use

**Talk to your computer: Claude Code does what you ask and draws its thinking on the screen as it goes.**

Vision (this repository is `open-vision-only-computer-use`) is a voice-controlled Claude Code agent for macOS and Windows. It watches the screen, marks and labels things on an overlay to show you its answers, speaks, and uses the mouse and keyboard. It runs the Claude Code you already have installed and signed in, and uses only what is on screen and what the system openly exposes.

- **Using Vision?** [Install it](#install), then [talk to it](#talk-to-it).
- **Changing its model, voice or personality?** Read [Change Vision's settings](docs/settings.md).
- **Working on the code?** Start with [Develop](#develop) and [How Vision works](docs/how-it-works.md).

Early release: macOS is the main platform; Windows works but is less tested. The Windows installer is not code-signed, so Windows asks you to confirm before it runs.

## Install

You need Claude Code installed and signed in, so `claude` works in a terminal, and macOS 14 or later, or 64-bit Windows 10 or later on a processor with AVX2.

1. Install [Claude Code](https://claude.com/claude-code) and sign in.
2. Get `Vision.dmg` (macOS) or `Vision-Setup.exe` (Windows) from the [latest release](https://github.com/developer239/open-vision-only-computer-use/releases/latest), or [build it](docs/release.md).
3. On macOS, drag Vision to Applications and open it. Allow the microphone, Screen Recording, Accessibility and Input Monitoring when macOS asks, then open Vision again. A build you sign ad hoc yourself opens only after you allow it in System Settings.
4. On Windows, run `Vision-Setup.exe`; if Windows says it protected your PC, choose **More info**, then **Run anyway**. It installs for your user, can start Vision when you sign in, and needs no screen or input permissions.

Vision runs in the menu bar (the system tray on Windows) as a magenta ring. Its menu turns always-on listening on or off, opens your settings or quits. If Vision stops on an error, it shows the end of its log and where the whole log is.

## Talk to it

- Hold **ctrl+shift+space** while you speak, and let go when you are done. Vision says "Okay", shows what it heard and gets to work. Short answers such as "yes" count too.
- Pressing it cuts off whatever Vision was saying or doing.
- Press **ctrl+shift+l** for always-on listening: Vision hears everything said in the room and acts only on what is meant for it. When it is not sure, it stays quiet. Press it again to stop.
- Press **F12** to stop Vision at once, wherever you are.

Vision tells you what it understood before it starts, says what it finds as it goes, and marks the answer on screen: the place you asked about, or numbered steps. It takes the obvious next steps on its own, and asks before anything hard to undo that you did not ask for, such as deleting, sending, paying or closing unsaved work.

`computer-use log` follows what the agent is thinking and doing. The `computer-use` command is inside the app, at `/Applications/Vision - Open Source Computer Use.app/Contents/MacOS/computer-use` on macOS, and in the install folder on Windows.

## Settings

Vision keeps your settings in `config.toml` in its folder: `~/Library/Application Support/Vision - Open Source Computer Use` on macOS and `%APPDATA%\Vision - Open Source Computer Use` on Windows, or the folder `COMPUTER_USE_HOME` names. **Settings** in the menu opens that folder, creating a `config.toml` with every setting commented out if there is none. Change only the keys you need, then quit and open Vision again.

That is where you choose the Claude model and effort, the speech model and language, the voice, the hotkeys and the timings. [`app/defaults/config.toml`](app/defaults/config.toml) lists every key with its default. Vision refuses to start on a key or a value it does not know, and says which.

Its personality and behaviour are in [`app/defaults/personality.md`](app/defaults/personality.md), and you can replace them with your own file. [Change Vision's settings](docs/settings.md) has examples for each change, the personality and what Vision remembers about your apps.

## Develop

You need [Bun](https://bun.sh), CMake, Ninja and a C++23 compiler (Xcode on macOS, MSVC on Windows).

```sh
bun install
bun run build                              # engine, whisper-cli and the computer-use command, into build/
bun tools/fetch-whisper.ts                 # the speech to text model, into build/models/
bun run computer-use start --listen --allow-input
bun run test                               # end-to-end tests on saved screens and sounds
bun run typecheck && bun run lint && bun run format:check
```

`bun run computer-use help` lists the commands the agent uses. CI runs the checks, the build and the tests on macOS and Windows for every push to `main`. [How Vision works](docs/how-it-works.md) covers listening, turns, reflexes, marks, the processes and the engine's test options.

## Package and release

`bun run package` writes `build/Vision.dmg` or `build/Vision-Setup.exe`, and a `v*` tag builds both in CI and publishes them as a release. [Package and release Vision](docs/release.md) has the signing, notarization and Windows steps.
