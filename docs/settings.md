# Change Vision's settings, models and personality

How to choose Vision's Claude model, speech model, voice and hotkeys, and how to give it a different personality. Start with the [README](../README.md) for installing and using it.

## The Vision folder

Vision keeps everything that belongs to you in one folder, and its agent works in that folder:

| System  | Folder                                                            |
| ------- | ----------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/Vision - Open Source Computer Use` |
| Windows | `%APPDATA%\Vision - Open Source Computer Use`                     |
| Either  | The folder `COMPUTER_USE_HOME` names, when it is set              |

It holds:

- `config.toml`, your settings;
- your personality file, if you replace the built-in one;
- `memory/<app>.md`, what the agent has confirmed about each app.

## Edit config.toml

**Settings** in Vision's menu opens the folder. If there is no `config.toml` yet, it creates one with every setting commented out: uncomment the lines you want and change them. Put only the keys you change there, under their section; [`app/defaults/config.toml`](../app/defaults/config.toml) lists every key with its default and what it does.

Vision reads `config.toml` once when it starts, so quit it and open it again after a change. A relative path in the file is relative to the Vision folder.

Vision refuses to start when the file is wrong, and says what is wrong: an unknown section or key, a value of the wrong type, a negative timing, a port outside 1 to 65535, or a hotkey it cannot use.

## Common changes

### A stronger Claude model

```toml
[agent]
model = "claude-opus-5-5"
effort = "high"
```

The model and effort go to Claude Code's `--model` and `--effort`, so any value your Claude Code accepts works. `command` chooses which Claude Code to run, when `claude` on your `PATH` is not the one you want.

### Another speech model or language

Vision transcribes speech with whisper.cpp's `whisper-cli` and a ggml model, which it ships with. To use another model, download it from [whisper.cpp's models on Hugging Face](https://huggingface.co/ggerganov/whisper.cpp) into the Vision folder and name it:

```toml
[hearing]
model = "models/ggml-small.en.bin"
language = "en"
```

Models whose names end in `.en` understand only English; for another `language`, pick a model without `.en`. In a checkout, `bun tools/fetch-whisper.ts <model name>` downloads a model into `build/models` instead.

### Another voice, or none

`[speaking]` `command` is any program that reads its standard input aloud:

```toml
[speaking]
command = ["say", "-v", "Zoe"]
```

Left empty, Vision uses a female system voice: Samantha through `say` on macOS, Zira through System.Speech on Windows. `enabled = false` keeps Vision silent; it still shows its answers on screen.

### Hotkeys and listening

Each hotkey is Ctrl and Shift together with one key, and the two hotkeys must differ:

```toml
[hotkeys]
listen = "ctrl+shift+k"
```

F12 cannot be used, because it stops everything; the error for a hotkey Vision cannot use lists the keys it can. `[hearing]` `alwaysListening = true` starts Vision with always-on listening on.

### Timings and port

`[timing]` sets how long reflex wakes are kept apart, when screen capture stops for lack of use, and when Vision shows what a quiet turn is doing; each comment in the defaults file says why it exists. Change `[server]` `port` if another program already uses Vision's.

## Personality and behaviour

[`app/defaults/personality.md`](../app/defaults/personality.md) is who Vision is and how it behaves: how it tells a request from talk that is not meant for it, how it talks while it works, that it marks its answers on screen, and that it asks before anything hard to undo.

To change it, copy the file into the Vision folder, edit it, and name it:

```toml
[agent]
personality = "personality.md"
```

Your file replaces the built-in one completely. Vision still adds the reference for its commands after it, so the agent keeps knowing how to look, mark and click.

## What Vision remembers

Each start of Vision begins a new conversation with Claude. What lasts between runs is `memory/<app>.md` in the Vision folder: one Markdown file per app or game, where the agent writes places and sequences it has confirmed so it can use them in one step next time. Edit or delete a file to correct what Vision remembers about that app.
