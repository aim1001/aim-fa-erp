# Anthropic API 키를 이 PC의 .env에 저장하고, 키가 정상인지 확인한다.
# - 키는 화면에 표시되지 않는다(붙여넣어도 안 보임).
# - 기존 ANTHROPIC_API_KEY 줄이 있으면 교체, 없으면 맨 아래에 추가.
# - 확인은 모델 목록 조회(무료)로만 한다.
#
# 실행 (프로젝트 폴더에서):
#   powershell -ExecutionPolicy Bypass -File .\script\set-anthropic-key.ps1
# 확인만 (저장 없이):
#   powershell -ExecutionPolicy Bypass -File .\script\set-anthropic-key.ps1 -CheckOnly

param([switch]$CheckOnly)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $root ".env"

if (-not (Test-Path $envPath)) {
    Write-Host ".env 파일이 없습니다: $envPath" -ForegroundColor Red
    Write-Host "다른 PC의 .env를 먼저 복사해 오세요 (DATABASE_URL 등)." -ForegroundColor Yellow
    exit 1
}

function Test-Key {
    Write-Host "키 확인 중 (무료 호출)..." -ForegroundColor Cyan
    # node가 stderr에 뭔가 쓰면 PowerShell 5.1이 Stop 모드에서 스크립트를 중단하므로 여기서는 계속 진행
    $ErrorActionPreference = "Continue"
    Push-Location $root
    try {
        $js = "const m=require('@anthropic-ai/sdk');const A=m.default||m;" +
              "if(!process.env.ANTHROPIC_API_KEY){console.log('NOKEY');process.exit(2)}" +
              "new A().models.list({limit:1}).then(()=>console.log('OK'),e=>{console.log('FAIL '+(e.status||'')+' '+(e.message||'').slice(0,120));process.exit(1)})"
        $out = & node --env-file=.env -e $js 2>&1 | Out-String
    } finally {
        Pop-Location
    }
    if ($out -match "^OK") {
        Write-Host "정상: API 키가 동작합니다." -ForegroundColor Green
        Write-Host "개발 서버가 켜져 있다면 다시 켜야 새 키를 읽습니다." -ForegroundColor Yellow
        return $true
    }
    if ($out -match "NOKEY") {
        Write-Host ".env에 ANTHROPIC_API_KEY가 없습니다." -ForegroundColor Red
    } elseif ($out -match "FAIL 401") {
        Write-Host "키가 올바르지 않습니다(401). 콘솔에서 키를 다시 복사하거나 새로 만드세요." -ForegroundColor Red
    } elseif ($out -match "credit balance") {
        Write-Host "키는 맞지만 크레딧이 부족합니다. 콘솔 Billing에서 충전하세요." -ForegroundColor Red
    } else {
        Write-Host "확인 실패: $($out.Trim())" -ForegroundColor Red
    }
    return $false
}

if ($CheckOnly) {
    if (Test-Key) { exit 0 } else { exit 1 }
}

$secure = Read-Host "Anthropic API 키를 붙여넣고 Enter (화면에 안 보임)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim().Trim('"').Trim("'")
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

if (-not $key.StartsWith("sk-ant-")) {
    Write-Host "키는 sk-ant- 로 시작해야 합니다. 저장하지 않았습니다." -ForegroundColor Red
    exit 1
}

# 기존 줄바꿈 형식(LF/CRLF)을 유지하며 ANTHROPIC_API_KEY 줄만 교체/추가
$raw = [IO.File]::ReadAllText($envPath)
$nl = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
$lines = @($raw -split "\r?\n" | Where-Object { $_ -notmatch '^\s*ANTHROPIC_API_KEY\s*=' })
while ($lines.Count -gt 0 -and $lines[-1] -eq "") { $lines = @($lines | Select-Object -First ($lines.Count - 1)) }
$lines += "ANTHROPIC_API_KEY=$key"
[IO.File]::WriteAllText($envPath, (($lines -join $nl) + $nl), (New-Object Text.UTF8Encoding $false))
$key = $null

Write-Host ".env에 저장했습니다: $envPath" -ForegroundColor Green
if (Test-Key) { exit 0 } else { exit 1 }
