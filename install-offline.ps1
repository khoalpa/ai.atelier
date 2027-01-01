param(
  [string]$ReleasePath = $PSScriptRoot,
  [string]$InstallPath = (Join-Path $env:LOCALAPPDATA 'AI Atelier'),
  [string]$InpaintModelPath = '',
  [string]$ChromaModelPath = '',
  [switch]$CreateDesktopShortcut
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $ReleasePath).Path
if ([IO.Path]::GetFullPath($InstallPath) -eq [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($InstallPath))) { throw 'Khong the cai vao thu muc goc o dia.' }
& (Join-Path $source 'verify-offline-release.ps1') -ReleasePath $source | Out-Null
$target = [IO.Path]::GetFullPath($InstallPath)
New-Item -ItemType Directory -Path $target -Force | Out-Null
$preserved = @('samples','workspace','models','weights','runtime','node_modules','.git','.venv-ai','.venv-sam2')
Get-ChildItem -LiteralPath $source -Force | Where-Object { $_.Name -notin $preserved } | Copy-Item -Destination $target -Recurse -Force
& (Join-Path $source 'scripts\install-samples.ps1') -SourceRoot $source -TargetRoot $target | Out-Null
foreach ($name in @('workspace','models')) {
  $sourceItem = Join-Path $source $name; $targetItem = Join-Path $target $name
  if ((Test-Path -LiteralPath $sourceItem) -and -not (Test-Path -LiteralPath $targetItem)) { Copy-Item -LiteralPath $sourceItem -Destination $targetItem -Recurse -Force }
}
$configDirectory = Join-Path $target 'workspace'; New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null
$configPath = Join-Path $configDirectory 'config.json'
$existing = @{}
if (Test-Path -LiteralPath $configPath) { $saved=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json; foreach($property in $saved.PSObject.Properties){$existing[$property.Name]=$property.Value} }
if (-not $InpaintModelPath) { $InpaintModelPath = if ($existing['inpaintModel']) { $existing['inpaintModel'] } else { Join-Path $target 'models\controlnet\qwen-image-inpainting' } }
if (-not $ChromaModelPath) { $ChromaModelPath = if ($existing['chromaModel']) { $existing['chromaModel'] } else { Join-Path $target 'models\flux\chroma1-hd' } }
$existing['inpaintModel'] = [IO.Path]::GetFullPath($InpaintModelPath)
$existing['chromaModel'] = [IO.Path]::GetFullPath($ChromaModelPath)
$existing['installedAt'] = (Get-Date).ToString('o')
# Windows PowerShell would add a byte order mark, which the app cannot read as JSON.
[IO.File]::WriteAllText($configPath,($existing | ConvertTo-Json -Depth 5),(New-Object System.Text.UTF8Encoding($false)))
if ($CreateDesktopShortcut) {
  $desktop = [Environment]::GetFolderPath('Desktop'); $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut((Join-Path $desktop 'AI Atelier.lnk')); $shortcut.TargetPath = (Join-Path $target 'open_app.bat'); $shortcut.WorkingDirectory = $target; $shortcut.Save()
}
[pscustomobject]@{ok=$true;installPath=$target;config=$configPath;workspacePreserved=$true;modelsPreserved=$true}
