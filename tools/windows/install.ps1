# Smoothie Studio 윈도우 설치 - 첫 단계.  install.bat 이 이 파일을 부른다.
#
# 하는 일: 그래픽 카드 확인 -> ComfyUI 공식 윈도우 묶음판(무료) 받아 풀기 -> 그 안의 파이썬으로 setup.py 실행.
#          setup.py 가 모델 받기, 앱 복사, 실행 파일 만들기를 한다.
# 받는 곳: github.com (ComfyUI 공식 배포판, 7-Zip 공식 풀기 도구), huggingface.co (공개 모델). 결제, 가입, 키 없음.
# 주의:   이 파일은 "UTF-8 (BOM 있음)" 으로 저장한다. BOM 이 없으면 윈도우 기본 PowerShell(5.1)이 한글을 깨뜨린다.
#         PowerShell 5.1 에서도 돌도록 새 문법(??, ?., 삼항, &&)은 쓰지 않는다. 점검(tests/smoke.mjs)이 이 둘을 본다.
# 옵션:   install.bat -Dir D:\MyFolder -Models video -Gpu nvidia -Yes
param(
  [string]$Dir = '',
  [string]$Gpu = '',
  [string]$Models = '',
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$Portable = 'ComfyUI_windows_portable'
$GB = [int64]1073741824
$Release = 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download'
$SevenZipUrl = 'https://github.com/ip7z/7zip/releases/latest/download/7zr.exe'
$Packages = @{
  'nvidia'       = 'ComfyUI_windows_portable_nvidia.7z'
  'nvidia_cu126' = 'ComfyUI_windows_portable_nvidia_cu126.7z'
  'amd'          = 'ComfyUI_windows_portable_amd.7z'
  'intel'        = 'ComfyUI_windows_portable_intel.7z'
  'cpu'          = 'ComfyUI_windows_portable_nvidia.7z'
}

function Say([string]$Text, [string]$Color = '') {
  if ($Color) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
}

function Confirm-Step([string]$Question, [bool]$DefaultYes) {
  if ($Yes) { return $true }
  $hint = '(y/N)'
  if ($DefaultYes) { $hint = '(Y/n)' }
  $answer = (Read-Host "$Question $hint").Trim().ToLower()
  if ($answer -eq '') { return $DefaultYes }
  # 한글 자판 상태에서 y 를 누르면 'ㅛ' 가 들어온다.
  return ($answer.StartsWith('y') -or $answer.StartsWith('ㅛ') -or $answer.StartsWith('예') -or $answer.StartsWith('네'))
}

# 그래픽 카드 이름들로 어느 묶음판을 받을지 고른다.
#  - GTX 10 시리즈와 그보다 오래된 NVIDIA 카드는 옛 카드용(cu126)이 필요하다 (ComfyUI 설치 안내).
#  - 내장 그래픽(Intel UHD/Iris/'Arc(TM) Graphics', 'AMD Radeon(TM) Graphics', Vega)은 AI 영상에 쓸 수 없어 cpu 로 본다.
#  - 이름을 가리는 식 다섯 개는 점검(tests/smoke.mjs)이 그래픽 카드 이름 표본으로 맞춰 본다. 순서를 바꾸면 점검도 고친다.
function Get-GpuKindOfName([string]$Name) {
  if ($Name -match 'NVIDIA|GeForce|Quadro|RTX') {
    if ($Name -match 'GTX\s?(10|9|7|6)\d\d(\D|$)|GT\s?\d{3,4}(\D|$)|TITAN X|Quadro [KMP]\d|MX\s?[1-3]\d\d') { return 'nvidia_cu126' }
    return 'nvidia'
  }
  if (($Name -match 'Radeon\s*(\(TM\)\s*)?(RX|PRO W)') -and ($Name -notmatch 'Vega \d{1,2} Graphics')) { return 'amd' }
  if ($Name -match 'Intel(\(R\))?\s*Arc(\(TM\))?\s*(Pro\s*)?[AB]\d{3}') { return 'intel' }
  return 'cpu'
}

function Get-GpuKind([string[]]$Names) {
  $found = @()
  foreach ($n in $Names) { $found += (Get-GpuKindOfName $n) }
  foreach ($k in @('nvidia', 'nvidia_cu126', 'amd', 'intel')) {
    if ($found -contains $k) { return $k }
  }
  return 'cpu'
}

function Get-FreeBytes([string]$Path) {
  $drive = Split-Path -Qualifier $Path
  $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$drive'"
  if ($disk) { return [int64]$disk.FreeSpace }
  return [int64]0
}

# 윈도우가 깔린 드라이브에 60GB 넘게 남아 있으면 거기에, 아니면 가장 많이 남은 드라이브에 깐다.
function Get-DefaultDir() {
  $system = $env:SystemDrive
  $disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3')
  $pick = $null
  foreach ($d in $disks) {
    if ($d.DeviceID -eq $system -and $d.FreeSpace -ge (60 * $GB)) { $pick = $d }
  }
  if (-not $pick) { $pick = $disks | Sort-Object FreeSpace -Descending | Select-Object -First 1 }
  if (-not $pick) { return ($system + '\SmoothieStudio') }
  return ($pick.DeviceID + '\SmoothieStudio')
}

# 윈도우 10(1803)부터 들어 있는 curl.exe 로 받는다. 끊기면 받은 데서부터 이어 받는다.
function Get-File([string]$Url, [string]$Dest) {
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  if (Test-Path $curl) {
    $common = @('-L', '--fail', '--retry', '5', '--retry-delay', '5', '-o', $Dest, $Url)
    $resume = @('-C', '-') + $common
    & $curl @resume
    $code = $LASTEXITCODE
    if (($code -eq 22 -or $code -eq 33) -and (Test-Path $Dest)) {
      # 이어 받기를 받아 주지 않는 경우: 지우고 처음부터 한 번 더.
      Remove-Item -Force $Dest
      & $curl @common
      $code = $LASTEXITCODE
    }
    if ($code -ne 0) { throw "내려받지 못했습니다 (curl 오류 $code): $Url" }
  } else {
    Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing
  }
}

trap {
  Say ''
  Say "설치를 끝내지 못했습니다: $($_.Exception.Message)" Red
  Say '인터넷과 디스크 공간을 확인하고 install.bat 을 다시 실행하면 하던 데서부터 이어 갑니다.'
  exit 1
}

Say ''
Say '=== Smoothie Studio 윈도우 설치 ===' Cyan
Say '무료 프로그램 ComfyUI, 공개 모델, 그리고 앱을 이 PC에 깝니다. 결제나 가입은 없습니다.'

# 폴더 이름에 [ ] 같은 글자가 있어도 되게, 와일드카드로 읽지 않는 방식으로 찾는다.
$Repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not (Test-Path -LiteralPath (Join-Path $Repo 'index.html'))) {
  Say '앱 파일을 찾지 못했습니다. ZIP 을 통째로 푼 폴더 안의 tools\windows\install.bat 을 실행해 주세요.' Red
  exit 1
}

# ---------- 1. 이 PC 살펴보기 ----------
Say ''
Say '[1/4] 이 PC 살펴보기' Cyan
$names = @()
try { $names = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name } | Where-Object { $_ }) } catch { }
$kind = $Gpu
if (-not $kind) { $kind = Get-GpuKind $names }
if (-not $Packages.ContainsKey($kind)) {
  Say '-Gpu 는 nvidia, nvidia_cu126, amd, intel, cpu 중 하나여야 합니다.' Red
  exit 1
}

$vramGb = 0
if ($kind -like 'nvidia*') {
  try {
    $smi = Get-Command 'nvidia-smi.exe' -ErrorAction SilentlyContinue
    if ($smi) {
      $line = @(& $smi.Source '--query-gpu=memory.total' '--format=csv,noheader,nounits')[0]
      if ($line) { $vramGb = [math]::Round([int]("$line".Trim()) / 1024) }
    }
  } catch { }
}
$ramGb = 0
try { $ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / $GB) } catch { }

if ($names.Count -gt 0) {
  foreach ($n in $names) { Say "  그래픽: $n" }
} else {
  Say '  그래픽: 찾지 못함'
}
if ($vramGb -gt 0) { Say "  그래픽 메모리: ${vramGb}GB" }
if ($ramGb -gt 0) { Say "  메모리(RAM): ${ramGb}GB" }

if ($kind -eq 'nvidia') {
  Say '  => NVIDIA 그래픽 카드입니다. AI 영상에 가장 잘 맞는 종류입니다.' Green
} elseif ($kind -eq 'nvidia_cu126') {
  Say '  => 오래된 NVIDIA 그래픽 카드입니다. 옛 카드용 묶음판을 받습니다. 영상 모델은 느리거나 메모리가 모자랄 수 있습니다.' Yellow
} elseif ($kind -eq 'amd') {
  Say '  => AMD 그래픽 카드입니다. AMD용 묶음판을 받습니다. (AMD 에서는 직접 돌려 보지 못했습니다.)' Yellow
} elseif ($kind -eq 'intel') {
  Say '  => Intel Arc 그래픽 카드입니다. Intel용 묶음판을 받습니다. (Intel 에서는 직접 돌려 보지 못했습니다.)' Yellow
} else {
  Say '  => AI 영상에 쓸 만한 그래픽 카드를 찾지 못했습니다. 그래픽 카드 없는 PC 에 맞춘 설정으로 깝니다.' Yellow
  Say '     (메모리를 아끼는 옵션으로 켜고, 빠른 영상 파일을 미리 합쳐 두고, 캐릭터 기준 그림은 작게 읽습니다.)' Yellow
  Say '     개발용 서버(4코어, 그래픽 카드 없음)에서 잰 시간: 1초 AI 영상(640x640) 약 4분 20초, 캐릭터 장면 그림 1장(3/4 크기 544x960) 약 4분 30초.' Yellow
  Say '     켜고 처음 한 작업은 모델 파일을 읽느라 몇 분 더 걸리고, PC 마다 다릅니다.' Yellow
  Say '     그림에 카메라 움직임을 입히는 영상, 목소리, 자막은 이 설치 없이 앱만으로도 빠르게 됩니다.' Yellow
  if (-not (Confirm-Step '깔까요?' $true)) {
    Say '설치를 그만둡니다.'
    exit 0
  }
}
if (($kind -like 'nvidia*') -and ($vramGb -gt 0) -and ($vramGb -lt 8)) {
  Say "  ! 그래픽 메모리가 ${vramGb}GB 입니다. 영상 모델은 8GB 이상을 권합니다 (ComfyUI 공식 안내). 더 작으면 느리거나 안 될 수 있습니다." Yellow
}
if (($ramGb -gt 0) -and ($ramGb -lt 16)) {
  Say "  ! 메모리(RAM)가 ${ramGb}GB 입니다. 16GB 이상을 권합니다." Yellow
}

# ---------- 2. 설치 위치 ----------
Say ''
Say '[2/4] 설치 위치' Cyan
if (-not $Dir) { $Dir = Get-DefaultDir }
$Dir = $Dir.TrimEnd('\')
if ($Dir -match '[^\x20-\x7E]') {
  Say "설치 폴더 경로에는 영어와 숫자만 써 주세요: $Dir" Red
  exit 1
}
$free = [int64]0
try { $free = Get-FreeBytes $Dir } catch { }
Say "  $Dir"
if ($free -gt 0) { Say "  남은 공간: $([math]::Round($free / $GB))GB" }
Say '  ComfyUI 약 5GB 와 모델(다음 단계에서 고릅니다. 모두 받으면 약 31GB)이 들어갑니다.'
if (($free -gt 0) -and ($free -lt (40 * $GB))) {
  Say '  ! 모두 받으려면 40GB 쯤 필요합니다. 공간이 모자라면 다음 단계에서 모델을 적게 고르세요.' Yellow
}
if (-not (Confirm-Step '여기에 설치할까요?' $true)) {
  Say '설치를 그만둡니다. 다른 곳에 깔려면 이렇게 실행하세요:  install.bat -Dir D:\MyFolder'
  exit 0
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

# ---------- 3. ComfyUI 받아 풀기 ----------
Say ''
Say '[3/4] ComfyUI 받아 풀기' Cyan
$root = Join-Path $Dir $Portable
$marker = Join-Path $root '.smoothie-unpacked'
$py = Join-Path $root 'python_embeded\python.exe'
if ((Test-Path $marker) -and (Test-Path $py)) {
  Say '  [OK] 이미 풀려 있습니다.'
} else {
  $pkg = $Packages[$kind]
  $archive = Join-Path $Dir $pkg
  $done = "$archive.ok"
  if (-not (Test-Path $done)) {
    Say "  받는 중: $pkg (1.5~2GB, github.com 의 ComfyUI 공식 배포판)"
    Get-File "$Release/$pkg" $archive
    Set-Content -Path $done -Value 'ok'
  }
  $sevenZip = Join-Path $Dir '7zr.exe'
  $unpacked = $false
  try {
    if (-not (Test-Path $sevenZip)) { Get-File $SevenZipUrl $sevenZip }
    Say '  압축을 푸는 중... (파일 6만 개, 몇 분 걸립니다)'
    & $sevenZip x $archive "-o$Dir" -y
    if ($LASTEXITCODE -eq 0) { $unpacked = $true }
  } catch {
    Say "  7-Zip 으로 풀지 못했습니다: $($_.Exception.Message)" Yellow
  }
  if (-not $unpacked) {
    Say '  윈도우에 들어 있는 tar 로 다시 풀어 봅니다...'
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    & $tar -xf $archive -C $Dir
    if ($LASTEXITCODE -ne 0) { throw '압축을 풀지 못했습니다.' }
  }
  if (-not (Test-Path $py)) { throw "압축은 풀렸는데 파이썬이 보이지 않습니다: $py" }
  Set-Content -Path $marker -Value 'ok'
  Remove-Item -Force $archive -ErrorAction SilentlyContinue
  Remove-Item -Force $done -ErrorAction SilentlyContinue
  Remove-Item -Force $sevenZip -ErrorAction SilentlyContinue
  Say '  [OK] ComfyUI 를 풀었습니다.'
}

# ---------- 4. 모델 받기와 마무리 (setup.py) ----------
Say ''
Say '[4/4] 모델 받기와 마무리' Cyan
$setup = Join-Path $PSScriptRoot 'setup.py'
$pyArgs = @('-s', $setup, '--dir', $Dir, '--app', $Repo, '--gpu', $kind)
if ($Models) { $pyArgs += @('--models', $Models) }
if ($Yes) { $pyArgs += '--yes' }
& $py @pyArgs
if ($LASTEXITCODE -ne 0) { exit 1 }
exit 0
