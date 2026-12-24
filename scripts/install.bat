@echo off
rem Build the server from this checkout, start it, and have it start with the
rem computer, before anyone signs in. Without Docker. The Windows twin of
rem scripts/install.sh.
rem
rem   scripts\install.bat             build, install and start. Again after new
rem                                   code or moving this folder: it updates
rem   scripts\install.bat uninstall   stop it, and no longer start it with the
rem                                   computer. Config, key and database stay
rem
rem Run it as the account the server should run as. Windows asks for an
rem administrator only to register the scheduled task, MastersClosetServer. The
rem task runs as this account, and no password is stored.
rem
rem The computer starts the program built here; nothing is built at boot. After
rem a crash, or scripts\run.bat stop, it is back at the next boot, or with
rem scripts\install.bat. scripts\login.bat works with it as usual.
rem
rem Like scripts\run.bat, this has none of docker\run.sh's isolation. Use
rem Docker for anything internet-facing.
setlocal
rem Lines that print a URL turn delayed expansion on just for themselves, as in
rem scripts\run.bat.
cd /d "%~dp0.."

set "TASK=MastersClosetServer"
set "BINARY=%CD%\masters-closet.exe"
set "RUN_DIR=%CD%\.run"
set "BUILT=%RUN_DIR%\masters-closet.exe"
set "LOG_FILE=%RUN_DIR%\server.log"
set "TASK_FILE=%RUN_DIR%\task.xml"
set "SCRIPT=%CD%\scripts\install.bat"
set "RUN_EXE=%BINARY%"
if not exist "%RUN_DIR%" mkdir "%RUN_DIR%"

if /i "%~1"=="boot" goto boot
if /i "%~1"=="uninstall" goto uninstall
if "%~1"=="" goto install
echo usage: scripts\install.bat [uninstall]
exit /b 1

rem What the task runs. The server and the exit are one line: cmd reads a batch
rem file as it goes, and an update may have changed this one by then.
:boot
if exist "%LOG_FILE%" move /y "%LOG_FILE%" "%RUN_DIR%\server.previous.log" >nul
"%BINARY%" > "%LOG_FILE%" 2>&1 & exit

:uninstall
schtasks /Query /TN "%TASK%" >nul 2>&1
if not errorlevel 1 goto remove
echo It is not installed.
exit /b 0
:remove
set "TASK_ARGS=/Delete /TN %TASK% /F"
call :as_administrator
if not errorlevel 1 goto removed
echo ERROR: the task was not removed. Nothing was stopped or changed.
exit /b 1
:removed
call :stop_server
echo Uninstalled. The config, key and database are still here.
exit /b 0

:install
rem The same build scripts\run.bat makes, into .run\ so a running server's .exe
rem is never touched.
where go >nul 2>&1
if not errorlevel 1 goto have_go
echo ERROR: go is not on PATH. Install Go from https://go.dev/dl/ and re-run.
exit /b 1
:have_go
echo Building...
set "VERSION=dev"
set "COMMIT=unknown"
for /f "delims=" %%v in ('powershell -NoProfile -Command "(Get-Date).ToUniversalTime().ToString('yyyy.MM.dd-HHmm')" 2^>nul') do set "VERSION=%%v"
for /f "delims=" %%c in ('git rev-parse --short HEAD 2^>nul') do set "COMMIT=%%c"
set "SKILL="
set "SKILL_COMMIT="
for /f "usebackq tokens=1,* delims=: " %%a in (`findstr /b /c:"skill:" .skill-origin.yaml 2^>nul`) do set "SKILL=%%~b"
for /f "usebackq tokens=1,* delims=: " %%a in (`findstr /b /c:"commit:" .skill-origin.yaml 2^>nul`) do set "SKILL_COMMIT=%%~b"
go build -buildvcs=false -trimpath -ldflags "-X main.version=%VERSION% -X main.commit=%COMMIT% -X main.skill=%SKILL% -X main.skillCommit=%SKILL_COMMIT%" -o "%BUILT%" .
if not errorlevel 1 goto built
echo.
echo ERROR: the build failed (above). Nothing was stopped or changed.
exit /b 1
:built

call :read_config
if not defined config_file exit /b 1
if "%config_exists%"=="true" goto have_config
"%BUILT%" config init -file .\config\config.yaml >nul
if errorlevel 1 exit /b 1
call :read_config
if not defined config_file exit /b 1
echo Wrote %config_file%
echo   and %secret_file% -- back it up: nothing else can read the database.
rem A browser drops a Secure cookie from an http:// address, and signing in then
rem silently does nothing.
if not "%secure_cookies%"=="true" goto config_done
if not "%url:~0,7%"=="http://" goto config_done
"%BUILT%" config set -file .\config\config.yaml server.secure_cookies false >nul
if errorlevel 1 exit /b 1
echo   server.secure_cookies is false, for a plain http address. Set it to true
echo   behind HTTPS.
goto config_done
:have_config
if not "%secure_cookies%"=="true" goto config_done
if not "%url:~0,7%"=="http://" goto config_done
echo WARNING: server.secure_cookies is true but the URL is plain http, so signing in
echo          will silently do nothing. See %config_file%.
:config_done

rem Everything that can be refused is, before the running server is stopped.
if "%secret_exists%"=="true" goto secret_ok
if not "%database_exists%"=="true" goto secret_ok
echo ERROR: %secret_file% is missing, and %database% exists.
echo        Restore secret.key from your backup: a new key cannot read the database.
exit /b 1
:secret_ok

where docker >nul 2>&1
if errorlevel 1 goto docker_ok
for /f "usebackq tokens=1,* delims==" %%a in (`"%BUILT%" config shell -format bat docker`) do set "%%a=%%b"
set "DOCKER_UP="
for /f "delims=" %%n in ('docker ps --filter "name=^%docker_container%$" --format "{{.Names}}" 2^>nul') do set "DOCKER_UP=true"
if not defined DOCKER_UP goto docker_ok
echo ERROR: the %docker_container% docker container is running. It has its own database
echo        and already starts with the computer. Stop it first to use this instead.
exit /b 1
:docker_ok

set "PORT_OWNER="
for /f "delims=" %%o in ('powershell -NoProfile -Command "$c = Get-NetTCPConnection -State Listen -LocalPort %port% -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p.Path -ne $env:RUN_EXE) { $name = if ($p.Path) { $p.Path } else { $p.ProcessName }; $name + ' (pid ' + $c.OwningProcess + ')' } }" 2^>nul') do set "PORT_OWNER=%%o"
if not defined PORT_OWNER goto port_ok
echo ERROR: port %port% (server.port) is already in use by %PORT_OWNER%.
echo        Stop it, or change server.port in %config_file% to a free port.
exit /b 1
:port_ok

rem The log of a first start holds the owner's login link: only this account,
rem the system and administrators may read .run\.
powershell -NoProfile -Command "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; icacls $env:RUN_DIR /inheritance:r /grant:r ('*' + $me + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null; exit $LASTEXITCODE"
if not errorlevel 1 goto private_ok
echo ERROR: could not make %RUN_DIR% private.
exit /b 1
:private_ok

rem The task. S4U is "whether signed in or not" with no stored password. Its
rem security descriptor lets this account start it without an administrator.
rem Without these settings Windows would not start it on battery, and would end
rem it after three days.
set "XML=<Task version='1.2' xmlns='http://schemas.microsoft.com/windows/2004/02/mit/task'>"
set "XML=%XML%<RegistrationInfo><SecurityDescriptor>D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;@SID@)</SecurityDescriptor><Description>Runs the Masters Closet server.</Description></RegistrationInfo>"
set "XML=%XML%<Triggers><BootTrigger><Enabled>true</Enabled></BootTrigger></Triggers>"
set "XML=%XML%<Principals><Principal id='Author'><UserId>@SID@</UserId><LogonType>S4U</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>"
set "XML=%XML%<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority></Settings>"
set "XML=%XML%<Actions Context='Author'><Exec><Command>@CMD@</Command><Arguments>/d /c @Q@@Q@@BAT@@Q@ boot@Q@</Arguments></Exec></Actions></Task>"
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $text = $env:XML.Replace('@SID@', $sid).Replace('@CMD@', [Security.SecurityElement]::Escape($env:ComSpec)).Replace('@Q@', [string][char]34).Replace('@BAT@', [Security.SecurityElement]::Escape($env:SCRIPT)); [IO.File]::WriteAllText($env:TASK_FILE, $text, [Text.Encoding]::Unicode)"
if errorlevel 1 exit /b 1
set "TASK_ARGS=/Create /TN %TASK% /XML @Q@%TASK_FILE%@Q@ /F"
call :as_administrator
if not errorlevel 1 goto registered
echo ERROR: the task was not registered. The server was not stopped or changed.
exit /b 1
:registered
del "%TASK_FILE%" >nul 2>&1

call :stop_server
rem Not a parenthesized block: a ")" in the checkout's path would end it early.
copy /y "%BUILT%" "%BINARY%" >nul
if not errorlevel 1 goto copied
echo ERROR: could not replace %BINARY% -- something else is still running it.
exit /b 1
:copied
rem The task may take a moment to notice that its server ended, and would
rem ignore a start until then.
powershell -NoProfile -Command "for ($i = 0; $i -lt 40; $i++) { if ((Get-ScheduledTask -TaskName $env:TASK).State -ne 'Running') { break }; Start-Sleep -Milliseconds 250 }"
schtasks /Run /TN "%TASK%" >nul
if errorlevel 1 goto not_up

powershell -NoProfile -Command "for ($i = 0; $i -lt 80; $i++) { Start-Sleep -Milliseconds 250; & $env:BUILT health *> $null; if ($LASTEXITCODE -eq 0) { exit 0 } }; exit 1"
if not errorlevel 1 goto up
:not_up
echo ERROR: it is installed, but did not answer on port %port% in 20 seconds.
if not exist "%LOG_FILE%" exit /b 1
echo        The end of %LOG_FILE%:
powershell -NoProfile -Command "Get-Content -Tail 20 -LiteralPath $env:LOG_FILE | ForEach-Object { '    ' + $_ }"
exit /b 1

:up
echo.
echo Installed and running: it starts with the computer.
setlocal EnableDelayedExpansion
echo(  url         !url!
endlocal
echo   config      %config_file%
echo   database    %database%
echo   log         %LOG_FILE%
echo   login link  scripts\login.bat
echo   remove      scripts\install.bat uninstall
if "%database_exists%"=="true" exit /b 0
echo.
if "%control_socket%"=="true" goto first_link
echo The owner's first login link is in the log.
exit /b 0
:first_link
"%BUILT%" manage reissue-login --user-id 1
exit /b %errorlevel%

rem ---------------------------------------------------------------------------
rem as_administrator runs schtasks with TASK_ARGS, asking for an administrator
rem unless this is one already. @Q@ stands for a double quote.
:as_administrator
echo Registering with Windows needs an administrator.
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $list = $env:TASK_ARGS.Replace('@Q@', [string][char]34); $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); $how = @{ FilePath = (Join-Path $env:SystemRoot 'System32\schtasks.exe'); ArgumentList = $list; Wait = $true; PassThru = $true }; if ($admin) { $how.NoNewWindow = $true } else { $how.Verb = 'RunAs'; $how.WindowStyle = 'Hidden' }; try { $p = Start-Process @how; exit $p.ExitCode } catch { Write-Host $_.Exception.Message; exit 1 }"
exit /b %errorlevel%

rem stop_server ends any process running this checkout's masters-closet.exe, as
rem scripts\run.bat does.
:stop_server
powershell -NoProfile -Command "$old = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:RUN_EXE }); foreach ($p in $old) { Write-Host ('Stopping the running server (pid ' + $p.ProcessId + ')...'); Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; foreach ($p in $old) { Wait-Process -Id $p.ProcessId -Timeout 15 -ErrorAction SilentlyContinue }"
exit /b 0

rem read_config is scripts\run.bat's: every value `config shell server` prints.
:read_config
set "config_file="
for /f "usebackq tokens=1,* delims==" %%a in (`"%BUILT%" config shell -format bat server`) do set "%%a=%%b"
if defined config_file exit /b 0
echo.
echo ERROR: the config above does not validate. Fix it and re-run.
exit /b 1
