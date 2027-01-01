; MNEBY Smart DNS — End-User Windows Installer (Inno Setup 6)
; Compiles a single self-contained Russian/English setup executable with
; safe fresh install, safe upgrade, and safe uninstall (restores OS DNS).

#define MyAppName "MNEBY Smart DNS"
#define MyAppVersion "0.21.0"
#define MyAppVerName "MNEBY Smart DNS 0.21"
#define MyAppPublisher "MNEBY"
#define MyAppExeName "mnebydns-windows.exe"
#define MyServiceHelper "mnebydns-setup.exe"
#define MyServiceBin "mnebydns-health-service.exe"
#define MyServiceName "MnebyDnsHealth"

[Setup]
AppId={{8E4C7A2F-4D53-4B79-9E5C-6F1B9D3A0C21}}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppVerName}
AppPublisher={#MyAppPublisher}
; Keep GUI directory separate from %ProgramFiles%\mnebyDNS, which is created
; and owned exclusively by mnebydns-setup.exe install for the Windows services.
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
PrivilegesRequired=admin
OutputDir=out
OutputBaseFilename=MNEBY-Smart-DNS-Setup-{#MyAppVersion}
SetupIconFile=..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
WizardStyle=modern
WizardImageFile=wizard-banner.bmp
WizardSmallImageFile=wizard-small.bmp
Compression=lzma2/ultra64
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#MyAppVersion}.0
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=Установщик {#MyAppName}

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
russian.LaunchApp=Запустить {#MyAppName}
english.LaunchApp=Launch {#MyAppName}
russian.AutostartTask=Запускать интерфейс {#MyAppName} при входе в Windows
english.AutostartTask=Start {#MyAppName} UI at Windows sign-in
russian.WebView2Missing=На этом компьютере не обнаружен Microsoft Edge WebView2 Runtime. Он нужен для отображения окна {#MyAppName}.%n%nВы можете продолжить установку сейчас и позже установить WebView2 с официального сайта Microsoft:%nhttps://developer.microsoft.com/microsoft-edge/webview2/
english.WebView2Missing=Microsoft Edge WebView2 Runtime was not detected. It is required to display the {#MyAppName} window.%n%nYou can continue installation now and install WebView2 from Microsoft later:%nhttps://developer.microsoft.com/microsoft-edge/webview2/
russian.ServiceInstallError=Не удалось автоматически установить или обновить системную службу DNS (код %1).%n%nВозможная причина: другой DNS-клиент уже занимает локальный порт 53 или предыдущее подключение не было отключено.%n%nОтключите сторонний DNS-клиент и выполните установку или обновление повторно.
english.ServiceInstallError=Could not automatically install or upgrade the system DNS service (exit code %1).%n%nPossible cause: another DNS client is already using local port 53, or an active DNS session was not disabled.%n%nDisable the conflicting DNS client and try again.
russian.ServiceRemoveError=Не удалось безопасно удалить системную службу DNS (код %1).%n%nЧтобы не потерять интернет, резервные копии исходного DNS сохранены. Отключите Smart DNS вручную перед повторным удалением.
english.ServiceRemoveError=Could not safely remove the system DNS service (exit code %1).%n%nOriginal DNS backups were preserved so you do not lose connectivity. Disable Smart DNS manually before trying again.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "{cm:AutostartTask}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\portable-build\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\portable-build\{#MyServiceHelper}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\portable-build\{#MyServiceBin}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "MnebySmartDns"; ValueData: """{app}\{#MyAppExeName}"""; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchApp}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
const
  WebView2Key = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2KeyWow = 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function IsWebView2Installed: Boolean;
var
  Ver: String;
begin
  Result :=
    (RegQueryStringValue(HKLM, WebView2KeyWow, 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0')) or
    (RegQueryStringValue(HKLM, WebView2Key, 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, WebView2Key, 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0'));
end;

function ServiceExists(const ServiceName: String): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(
    ExpandConstant('{sys}\sc.exe'),
    'query "' + ServiceName + '"',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  ) and (ResultCode = 0);
end;

procedure StopGuiProcess;
var
  ResultCode: Integer;
begin
  Exec(
    ExpandConstant('{sys}\taskkill.exe'),
    '/F /IM {#MyAppExeName}',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

function InitializeSetup: Boolean;
begin
  Result := True;
  if not IsWebView2Installed then
  begin
    SuppressibleMsgBox(
      CustomMessage('WebView2Missing'),
      mbInformation,
      MB_OK,
      IDOK
    );
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  StopGuiProcess;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  HelperPath: String;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    HelperPath := ExpandConstant('{app}\{#MyServiceHelper}');
    if ServiceExists('{#MyServiceName}') then
    begin
      { Restore original OS DNS first if an active Smart DNS session exists. }
      Exec(HelperPath, 'disable', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
      if not Exec(HelperPath, 'upgrade', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
      begin
        SuppressibleMsgBox(
          FmtMessage(CustomMessage('ServiceInstallError'), [IntToStr(ResultCode)]),
          mbError,
          MB_OK,
          IDOK
        );
      end;
    end
    else
    begin
      if not Exec(HelperPath, 'install', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
      begin
        SuppressibleMsgBox(
          FmtMessage(CustomMessage('ServiceInstallError'), [IntToStr(ResultCode)]),
          mbError,
          MB_OK,
          IDOK
        );
      end;
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  HelperPath: String;
  ServiceDir: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    StopGuiProcess;
    HelperPath := ExpandConstant('{app}\{#MyServiceHelper}');
    if FileExists(HelperPath) and ServiceExists('{#MyServiceName}') then
    begin
      { Always restore original Windows DNS before removing the services. }
      Exec(HelperPath, 'disable', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
      if Exec(HelperPath, 'uninstall', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0) then
      begin
        ServiceDir := ExpandConstant('{commonpf}\mnebyDNS');
        if DirExists(ServiceDir) then
          DelTree(ServiceDir, True, True, True);
      end
      else
      begin
        SuppressibleMsgBox(
          FmtMessage(CustomMessage('ServiceRemoveError'), [IntToStr(ResultCode)]),
          mbError,
          MB_OK,
          IDOK
        );
      end;
    end;
  end;
end;
