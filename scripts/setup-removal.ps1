$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'runtime.ps1')
$python = Resolve-AtelierRuntime -Root $root -Kind python
$source = Join-Path $root 'workspace/powerpaint-src'
$runtime = Join-Path $root 'workspace/runtime/pp310'
$revision = '5b4c3d52291709fcec2a1870d987da693fd3549c'
if (!(Test-Path -LiteralPath $source)) {
    git clone https://github.com/open-mmlab/PowerPaint.git $source
    if ($LASTEXITCODE) { throw 'PowerPaint clone failed' }
    git -C $source checkout --detach $revision
}
if ((git -C $source rev-parse HEAD) -ne $revision) { throw "Expected PowerPaint $revision at $source" }
uv pip install --target $runtime --python $python --no-deps diffusers==0.27.0 transformers==4.39.3 huggingface-hub==0.25.2 tokenizers==0.15.2 accelerate==0.29.3 peft==0.10.0 mmengine==0.10.7 addict==2.4.0 yapf==0.43.0 termcolor==3.3.0 rich==15.0.0 platformdirs==4.12.4
if ($LASTEXITCODE) { throw 'PowerPaint dependencies failed' }
& $python (Join-Path $PSScriptRoot 'setup-removal.py')
if ($LASTEXITCODE) { throw 'Removal model installation failed' }

