# Package and release Vision

How to build the installers, `build/Vision.dmg` for macOS and `build/Vision-Setup.exe` for Windows, on your machine or in CI. For everything else, start with the [README](../README.md).

## Before you package

Packaging bundles what a build left in `build/`, so build first and fetch the speech model:

```sh
bun run build
bun tools/fetch-whisper.ts
```

`bun run package` stops and names the missing step if a program or the model is not there. Each installer takes its version from `version` in `package.json`.

## macOS

Sign with a Developer ID, and add `--notary-profile` with a `notarytool` keychain profile to notarize and staple the disk image:

```sh
bun run package --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile <profile>
```

Without a Developer ID, sign ad hoc:

```sh
bun run package --adhoc
```

An ad hoc build runs on the Mac that built it. On any other Mac, Gatekeeper blocks it until the user allows it in System Settings.

Both write `build/Vision.dmg`: `Vision - Open Source Computer Use.app`, holding the engine, the `computer-use` command, `whisper-cli` and the speech model, next to a link to Applications.

## Windows

Put Inno Setup's `iscc` on `PATH`, then run:

```sh
bun run package
```

This writes `build/Vision-Setup.exe`. The installer installs for the current user only and offers to start Vision at sign-in. It refuses to install on a processor without AVX2, because whisper.cpp's CPU code is built for it.

## Release from CI

Pushing a `v*` tag runs the [Release workflow](../.github/workflows/release.yml): it builds both installers and publishes them as a GitHub release with generated notes. Running the workflow by hand from GitHub Actions builds the same installers and keeps them as workflow artifacts instead.

CI signs the macOS installer with the Developer ID and notarizes it, from these repository secrets:

| Secret                                 | What it holds                                                                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `MACOS_CERTIFICATE`                    | The Developer ID Application certificate, its private key and Apple's Developer ID G2 intermediate, as a base64 `.p12` |
| `MACOS_CERTIFICATE_PASSWORD`           | The `.p12` password                                                                                                    |
| `APPLE_API_KEY`                        | An App Store Connect API key (`.p8`) that may notarize                                                                 |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | That key's ID and issuer ID                                                                                            |

The Windows installer is not code-signed, so Windows shows a SmartScreen warning before it runs.
