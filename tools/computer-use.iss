; Windows installer for Vision, built by tools/package.ts, which defines Name, Version, Build and Model.

[Setup]
AppName={#Name}
AppVersion={#Version}
AppPublisher=Michal Jarnot
DefaultDirName={autopf}\{#Name}
DefaultGroupName={#Name}
PrivilegesRequired=lowest
; x64 Windows only: whisper-cli is untested under ARM64 emulation.
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
OutputDir={#Build}
OutputBaseFilename=Vision-Setup
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\computer-use-engine.exe
MinVersion=10.0

[Code]
// whisper.cpp's CPU code is built for AVX2, which every processor Windows 11 supports has.
function IsProcessorFeaturePresent(Feature: Integer): Boolean;
  external 'IsProcessorFeaturePresent@kernel32.dll stdcall';

function InitializeSetup(): Boolean;
begin
  // PF_AVX2_INSTRUCTIONS_AVAILABLE
  Result := IsProcessorFeaturePresent(40);
  if not Result then
    MsgBox('Vision needs a processor with AVX2, which this computer does not have.', mbError, MB_OK);
end;

[Files]
Source: "{#Build}\computer-use-engine.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Build}\computer-use.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Build}\whisper-cli.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Model}"; DestDir: "{app}\models"; Flags: ignoreversion

[Tasks]
Name: "startup"; Description: "Start Vision when I sign in"; Flags: unchecked

[Icons]
; No arguments starts the engine as the app, with listening and input on.
Name: "{group}\{#Name}"; Filename: "{app}\computer-use-engine.exe"
Name: "{userstartup}\{#Name}"; Filename: "{app}\computer-use-engine.exe"; Tasks: startup

[Run]
Filename: "{app}\computer-use-engine.exe"; Description: "Start Vision"; Flags: nowait postinstall skipifsilent
