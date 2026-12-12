@echo off
setlocal
set "VS="
for /f "usebackq delims=" %%I in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%I"
if not defined VS exit /b 1
call "%VS%\Common7\Tools\VsDevCmd.bat" -no_logo -arch=x64 -host_arch=x64
if errorlevel 1 exit /b 1
cl /nologo /O2 /MT /EHsc /std:c++17 "%~dp0dx12.cpp" d3d12.lib dxgi.lib d3dcompiler.lib /Fe:stage-trace.exe
exit /b %errorlevel%
