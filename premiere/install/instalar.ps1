# Instala o painel do Typos no Premiere deste usuario do Windows. Nao precisa de administrador.
# O pacote e assinado aqui mesmo, com um certificado criado na hora: o Premiere recusa painel sem assinatura.
param([switch]$Desinstalar)
$ErrorActionPreference = 'Stop'
$id = 'com.shinkirog.typos.premiere'
$here = Split-Path $PSScriptRoot
$source = Join-Path $here 'Typos'
$target = Join-Path $env:APPDATA "Adobe\CEP\extensions\$id"

if (Get-Process -Name 'Adobe Premiere*' -ErrorAction SilentlyContinue) {
  Write-Host 'Feche o Premiere e rode de novo.' -ForegroundColor Yellow
  exit 1
}

if ($Desinstalar) {
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
  Write-Host 'O painel saiu do Premiere.' -ForegroundColor Green
  Write-Host "Seus estilos e ajustes continuam em $(Join-Path $env:APPDATA 'Typos-Premiere')."
  exit 0
}

if (-not (Test-Path -LiteralPath (Join-Path $source 'CSXS/manifest.xml'))) {
  Write-Host 'Extraia o zip inteiro numa pasta antes de instalar.' -ForegroundColor Yellow
  exit 1
}

$work = Join-Path ([IO.Path]::GetTempPath()) ("typos-premiere-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  Get-ChildItem -LiteralPath $here -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
  $ready = Join-Path $work 'pronto'

  # 1) assinar
  $signed = $false
  try {
    $tool = Join-Path $here 'ferramentas/ZXPSignCmd.exe'
    $cert = Join-Path $work 'typos.p12'
    $zxp = Join-Path $work 'typos.zxp'
    $pass = [Guid]::NewGuid().ToString('N')
    # as mensagens da ferramenta saem no erro padrao, que no Windows PowerShell viraria excecao
    $ErrorActionPreference = 'Continue'
    $log = & $tool -selfSignedCert BR SP Typos Typos $pass $cert -validityDays 7300 2>&1
    $log = @($log) + (& $tool -sign $source $zxp $cert $pass 2>&1)
    $ErrorActionPreference = 'Stop'
    if (Test-Path -LiteralPath $zxp) {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory($zxp, $ready)
      $signed = Test-Path -LiteralPath (Join-Path $ready 'META-INF/signatures.xml')
    }
    if (-not $signed) { Write-Host ($log | Out-String) }
  } catch {
    Write-Host $_
  } finally {
    $ErrorActionPreference = 'Stop'
  }
  if (-not $signed) {
    if (Test-Path -LiteralPath $ready) { Remove-Item -LiteralPath $ready -Recurse -Force }
    Copy-Item -LiteralPath $source -Destination $ready -Recurse
  }

  # 2) trocar a versao instalada so depois que a nova esta pronta
  New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
  Copy-Item -LiteralPath $ready -Destination $target -Recurse

  # 3) deixar o Premiere abrir paineis que nao vieram da loja da Adobe
  foreach ($v in 11..15) {
    $key = "HKCU:\Software\Adobe\CSXS.$v"
    if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
    New-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -PropertyType String -Force | Out-Null
  }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
Write-Host 'Pronto! Abra o Premiere e va em Janela > Extensoes > Typos.' -ForegroundColor Green
if (-not $signed) {
  Write-Host 'Aviso: nao deu pra assinar o painel. Se ele nao aparecer ou abrir em branco, mande esta tela pro Claude.' -ForegroundColor Yellow
}
