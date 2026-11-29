; Windows installer for Familiar, built by tools/package.ts, which defines Version, Build and Model.

[Setup]
AppName=Familiar
AppVersion={#Version}
AppPublisher=Michal Jarnot
DefaultDirName={autopf}\Familiar
DefaultGroupName=Familiar
PrivilegesRequired=lowest
; x64 Windows only: whisper-cli is untested under ARM64 emulation.
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
OutputDir={#Build}
OutputBaseFilename=Familiar-Setup
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\familiar-engine.exe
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
    MsgBox('Familiar needs a processor with AVX2, which this computer does not have.', mbError, MB_OK);
end;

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
