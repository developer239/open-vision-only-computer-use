// Builds the installer for this platform from a finished `bun run build`:
//   macOS:   bun tools/package.ts --identity "Developer ID Application: Name (TEAM)" [--notary-profile <profile>]
//            bun tools/package.ts --adhoc        (runs only on this Mac; Gatekeeper blocks it elsewhere)
//   Windows: bun tools/package.ts               (needs Inno Setup's iscc on PATH)
// It writes build/Vision.dmg or build/Vision-Setup.exe.
import { chmod, cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { productName, version } from '../package.json'

const BUILD = join(import.meta.dir, '../build')
const MODEL = join(BUILD, 'models/ggml-base.en.bin')
const PROGRAMS = ['computer-use-engine', 'computer-use', 'whisper-cli']
// CMakeLists.txt builds for this macOS and no older.
const MINIMUM_MACOS = '14.0'

const run = async (command: string[]): Promise<void> => {
  const exitCode = await Bun.spawn(command, { stdout: 'inherit', stderr: 'inherit' }).exited

  if (exitCode !== 0) {
    throw new Error(`${command.join(' ')} exited with code ${exitCode}`)
  }
}

const requireFile = async (path: string, hint: string): Promise<void> => {
  if (!(await Bun.file(path).exists())) {
    throw new Error(`${path} is missing: ${hint}`)
  }
}

const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Vision</string>
  <key>CFBundleDisplayName</key><string>${productName}</string>
  <key>CFBundleIdentifier</key><string>com.michaljarnot.computer-use</string>
  <key>CFBundleExecutable</key><string>computer-use-engine</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>${MINIMUM_MACOS}</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Vision listens for you to speak to it.</string>
</dict>
</plist>
`

// Bun's compiled programs generate code at run time, and the engine records the microphone.
const ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
  <key>com.apple.security.device.audio-input</key><true/>
</dict>
</plist>
`

const packageMac = async (identity: string, notaryProfile: string | undefined): Promise<void> => {
  const staging = join(BUILD, 'dmg')
  const app = join(staging, `${productName}.app`)
  const programs = join(app, 'Contents/MacOS')
  const entitlements = join(BUILD, 'entitlements.plist')
  const dmg = join(BUILD, 'Vision.dmg')

  await rm(staging, { recursive: true, force: true })
  await mkdir(join(app, 'Contents/Resources/models'), { recursive: true })
  await mkdir(programs, { recursive: true })
  await writeFile(join(app, 'Contents/Info.plist'), INFO_PLIST)
  await writeFile(entitlements, ENTITLEMENTS)
  await Promise.all(PROGRAMS.map((name) => cp(join(BUILD, name), join(programs, name))))
  await cp(MODEL, join(app, 'Contents/Resources/models/ggml-base.en.bin'))
  await symlink('/Applications', join(staging, 'Applications'))

  // Inside out: each program first, then the bundle that seals them.
  const sign = ['codesign', '--force', '--options', 'runtime', '--timestamp', '--entitlements', entitlements]
  const signing = identity === '-' ? ['codesign', '--force', '--entitlements', entitlements] : sign

  await Promise.all(PROGRAMS.map((name) => run([...signing, '--sign', identity, join(programs, name)])))
  await run([...signing, '--sign', identity, app])
  await rm(dmg, { force: true })
  await run(['hdiutil', 'create', '-volname', productName, '-srcfolder', staging, '-format', 'UDZO', dmg])

  if (identity !== '-') {
    await run(['codesign', '--force', '--timestamp', '--sign', identity, dmg])
  }

  if (notaryProfile) {
    await run(['xcrun', 'notarytool', 'submit', dmg, '--keychain-profile', notaryProfile, '--wait'])
    await run(['xcrun', 'stapler', 'staple', dmg])
  }

  console.log(`Wrote ${dmg}`)
}

const packageWindows = async (): Promise<void> => {
  const script = join(import.meta.dir, 'computer-use.iss')

  await run(['iscc', `/DName=${productName}`, `/DVersion=${version}`, `/DBuild=${BUILD}`, `/DModel=${MODEL}`, script])
  console.log(`Wrote ${join(BUILD, 'Vision-Setup.exe')}`)
}

const { values } = parseArgs({
  options: { 'identity': { type: 'string' }, 'adhoc': { type: 'boolean' }, 'notary-profile': { type: 'string' } },
})

await requireFile(MODEL, 'run bun tools/fetch-whisper.ts')

await Promise.all(
  PROGRAMS.map((name) =>
    requireFile(join(BUILD, process.platform === 'win32' ? `${name}.exe` : name), 'run bun run build')
  )
)

if (process.platform === 'darwin') {
  if (!values.identity === !values.adhoc) {
    throw new Error('Give either --identity "<Developer ID Application identity>" or --adhoc')
  }

  await chmod(join(BUILD, 'computer-use'), 0o755)
  await packageMac(values.identity ?? '-', values['notary-profile'])
} else if (process.platform === 'win32') {
  await packageWindows()
} else {
  throw new Error('Vision packages for macOS and Windows')
}
