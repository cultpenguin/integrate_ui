; Inno Setup script of the Windows installer (ADR-0017). Built in CI by `iscc` with
;   /DAppVersion=<version> /DAppDir=<folder holding app\> /DOutDir=<output folder>
; Per-user install (no admin rights), Start-menu entry, optional desktop icon, uninstaller.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6F3D2B57-8E4A-4C2B-9C7E-2F1A9B0C4D11}
AppName=INTEGRATE UI
AppVersion={#AppVersion}
AppPublisher=INTEGRATE
AppPublisherURL=https://github.com/cultpenguin/integrate_ui
DefaultDirName={localappdata}\Programs\INTEGRATE UI
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutDir}
OutputBaseFilename=INTEGRATE-UI-{#AppVersion}-setup
Compression=lzma2/normal
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
UninstallDisplayName=INTEGRATE UI {#AppVersion}

[Tasks]
Name: "desktopicon"; Description: "Create a desktop icon"; Flags: unchecked

[Files]
Source: "{#AppDir}\app\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\INTEGRATE UI"; Filename: "{app}\python\pythonw.exe"; Parameters: "-m integrate_ui_desktop.app"; WorkingDir: "{userdocs}"
Name: "{autodesktop}\INTEGRATE UI"; Filename: "{app}\python\pythonw.exe"; Parameters: "-m integrate_ui_desktop.app"; WorkingDir: "{userdocs}"; Tasks: desktopicon

[UninstallDelete]
; byte code written at run time
Type: filesandordirs; Name: "{app}\python"
