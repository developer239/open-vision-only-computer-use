; Windows installer for Familiar, built by tools/package.ts, which defines Version, Build and Model.

[Setup]
AppName=Familiar
AppVersion={#Version}
AppPublisher=Michal Jarnot
DefaultDirName={autopf}\Familiar
DefaultGroupName=Familiar
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#Build}
OutputBaseFilename=Familiar-Setup
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\familiar-engine.exe

[Files]
Source: "{#Build}\familiar-engine.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Build}\familiar.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Build}\whisper-cli.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Model}"; DestDir: "{app}\models"; Flags: ignoreversion

[Tasks]
Name: "startup"; Description: "Start Familiar when I sign in"; Flags: unchecked

[Icons]
; No arguments starts the engine as the app, with listening and input on.
Name: "{group}\Familiar"; Filename: "{app}\familiar-engine.exe"
Name: "{userstartup}\Familiar"; Filename: "{app}\familiar-engine.exe"; Tasks: startup

[Run]
Filename: "{app}\familiar-engine.exe"; Description: "Start Familiar"; Flags: nowait postinstall skipifsilent
