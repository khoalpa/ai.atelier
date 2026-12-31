$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root 'workspace/runtime/florence-449'
& (Join-Path $root '.venv-sam2/Scripts/python.exe') -m pip install --no-deps --upgrade --target $dest 'transformers==4.49.0' 'tokenizers==0.21.4' 'huggingface-hub==0.34.6'
if ($LASTEXITCODE) { throw 'Florence installation failed' }
