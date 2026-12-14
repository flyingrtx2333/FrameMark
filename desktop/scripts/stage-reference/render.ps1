# Run against a newly generated, isolated FrameMark comparison project.
param(
    [string]$Editor = "C:/Program Files/Epic Games/UE_5.6/Engine/Binaries/Win64/UnrealEditor-Cmd.exe",
    [switch]$Narrow
)
$ErrorActionPreference = 'Stop'
$Project = Join-Path $PSScriptRoot 'FrameMark.uproject'
$Frames = Join-Path $PSScriptRoot 'Frames'
$Spec = Get-Content -LiteralPath "$PSScriptRoot/layout.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($Narrow -and !$Spec.pathSamples) { throw 'Narrow requires a Path Tracer project' }
if (!(Test-Path -LiteralPath $Editor -PathType Leaf)) { throw "Missing UnrealEditor-Cmd.exe" }
if (Test-Path -LiteralPath $Frames) { throw "Frames already exists. Use an empty project directory." }
$BuildLog = Join-Path $PSScriptRoot 'prepare.log'
$RenderLog = Join-Path $PSScriptRoot 'render.log'
& $Editor $Project -run=pythonscript "-script=$PSScriptRoot/sequence.py" -nullrhi -unattended -nop4 -nosound -nosplash -stdout -FullStdOutLogOutput *> $BuildLog
if ($LASTEXITCODE -ne 0 -or !(Select-String -Path $BuildLog -SimpleMatch 'FM_STAGE_READY' -Quiet)) {
    throw "Sequence creation failed. See $BuildLog"
}
if ($Spec.live) {
    if (!(Select-String -Path $BuildLog -SimpleMatch 'FM_LIVE_PLAYER /Game/Shot.Shot' -Quiet)) { throw 'Missing live player' }
    # Begin after RHI startup. One loop lasts 120 fixed ticks. Discard the
    # first two loops, including the screenshot and any startup work.
    $Flags = '-ExecCmds=r.ScreenPercentage 100,r.DynamicRes.OperationMode 0,r.VSync 0,r.DynamicGlobalIlluminationMethod 0,r.ReflectionMethod 0,r.AmbientOcclusionLevels 0,r.MotionBlurQuality 0,csvprofile frames=600,Shot'
    & $Editor $Project '/Game/Stage' -game -d3d12 -RenderOffscreen -windowed -ResX=1920 -ResY=1080 -ForceRes -unattended -nop4 -nosound -nosplash -stdout -FullStdOutLogOutput -benchmark -deterministic -fps=30 -novsync -csvGpuStats -ExitAfterCsvProfiling -benchmarkseconds=35 $Flags *> $RenderLog
    if ($LASTEXITCODE -ne 0) { throw "Playback failed. See $RenderLog" }
    $Files = @(Get-ChildItem -LiteralPath "$PSScriptRoot/Saved/Profiling/CSV" -Filter '*.csv')
    if ($Files.Count -ne 1) { throw 'Expected a single CSV profile' }
    $Rows = Import-Csv -LiteralPath $Files[0].FullName | Select-Object -Skip 240 -First 360
    if ($Rows.Count -ne 360) { throw 'Incomplete capture' }
    foreach ($Column in 'FrameTime','GPUTime') {
        $Ms = @($Rows | ForEach-Object { [double]$_.$Column } | Sort-Object)
        if ($Ms[0] -le 0) { throw "Invalid timing for $Column" }
        Write-Output "$Column ms  P50 $($Ms[179])  P95 $($Ms[341])"
    }
    return
}
$Extension = 'png'
$Extra = @()
if ($Spec.pathSamples) {
    if (!(Select-String -Path $BuildLog -SimpleMatch "FM_PATH_TRACER $($Spec.pathSamples)" -Quiet)) { throw 'Missing path tracer preset' }
    $Extension = 'exr'
    $Flags = '-ExecCmds=r.ScreenPercentage 100,r.DynamicRes.OperationMode 0,r.VSync 0'
    if ($Narrow) { $Flags += ',r.PathTracing.Denoiser 0,r.PathTracing.FilterWidth 1.732051' }
    $Extra += $Flags
}
& $Editor $Project '/Game/Stage' -game '-LevelSequence=/Game/Shot.Shot' '-MoviePipelineConfig=/Game/Reference.Reference' -d3d12 -RenderOffscreen -windowed "-ResX=$($Spec.resolution[0])" "-ResY=$($Spec.resolution[1])" -ForceRes -unattended -nop4 -nosound -nosplash -stdout -FullStdOutLogOutput @Extra *> $RenderLog
if ($LASTEXITCODE -ne 0) { throw "Rendering failed. See $RenderLog" }
for ($Index=0; $Index -lt $Spec.frames.Count; $Index++) {
    $Name = 'shot_{0:000000}.{1}' -f $Index, $Extension
    if (!(Test-Path -LiteralPath "$Frames/$Name" -PathType Leaf)) { throw "Missing frame $Name" }
}
Write-Output "Rendered $($Spec.frames.Count) frames to $Frames"
