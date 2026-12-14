@echo off
setlocal
set "VS="
for /f "usebackq delims=" %%I in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%I"
if not defined VS exit /b 1
call "%VS%\Common7\Tools\VsDevCmd.bat" -no_logo -arch=x64 -host_arch=x64
if errorlevel 1 exit /b 1
rem Embed validated Shader Model 6.5 bytecode. The client needs no DXC install.
cl /nologo /O2 /MT /EHsc /std:c++17 "%~dp0emit.cpp" /Fe:emit.exe
if errorlevel 1 exit /b 1
emit.exe > stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -O3 -Fh stage-dxr.h -Vn stageDxr stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -D STAGE_BUDGET=1 -O3 -Fh stage-budget.h -Vn stageBudget stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -D STAGE_BUDGET=1 -D STAGE_DI=1 -O3 -Fh stage-restir.h -Vn stageRestir stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -D STAGE_BUDGET=1 -D STAGE_DI=1 -D STAGE_TREE=1 -O3 -Fh stage-tree.h -Vn stageTree stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -D STAGE_BUDGET=1 -D STAGE_DI=1 -D STAGE_GI=1 -O3 -Fh stage-gi.h -Vn stageGi stage-dxr.hlsl
if errorlevel 1 exit /b 1
dxc.exe -T cs_6_5 -E render -D STAGE_RT=1 -D STAGE_BUDGET=1 -D STAGE_DI=1 -D STAGE_GI=1 -D STAGE_TREE=1 -O3 -Fh stage-gi-tree.h -Vn stageGiTree stage-dxr.hlsl
if errorlevel 1 exit /b 1
cl /nologo /O2 /MT /EHsc /std:c++17 /I. "%~dp0dx12.cpp" d3d12.lib dxgi.lib d3dcompiler.lib /Fe:stage-trace.exe
exit /b %errorlevel%
