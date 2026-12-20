// @ts-check
/**
 * 生成卸载脚本（写入 %LOCALAPPDATA%\CoachAnnouncer\Uninstall.ps1）。
 *
 * Windows「设置 → 应用 → 安装的应用」里的卸载项指向这份脚本；它与安装器逻辑保持一致：
 *   1. 还原百步地图语音协作补丁（带指纹校验，避免还原旧备份导致百步降级）
 *   2. 从 plugins.json 移除 coachannouncer 登记
 *   3. 删除插件目录并清理自己的卸载项与临时脚本目录
 *
 * 脚本用 UTF-8 BOM 写出，Windows PowerShell 5.1 才能正确解析中文提示。
 */

/**
 * @param {{ pluginDir: string, version: string, id?: string }} options
 */
export function buildUninstallScript({ pluginDir, version, id = 'coachannouncer' }) {
  /** @param {string} value */
  const quote = (value) => String(value).replace(/'/g, "''");
  return `\uFEFF# 「客运报站」卸载脚本 —— 由安装器生成，供 Windows「已安装的应用」调用。
$ErrorActionPreference = 'Stop'
$PluginDir = '${quote(pluginDir)}'
$PluginId = '${quote(id)}'
$Version = '${quote(version)}'
$PluginsRoot = Split-Path -Parent $PluginDir

function Write-Step([string]$Text) {
  Write-Host "[客运报站] $Text"
}

function Restore-BaibuPatch {
  $target = Join-Path $PluginsRoot 'baibu\\westplay-lane-voice.js'
  $backup = "$target.ca-orig"
  if (-not (Test-Path -LiteralPath $target) -or -not (Test-Path -LiteralPath $backup)) { return }
  $text = [System.IO.File]::ReadAllText($target)
  $marked = $false
  foreach ($mark in @('ca-voice-lock v5', 'ca-voice-lock v4', 'ca-voice-lock v3', 'ca-voice-lock v2', 'ca-voice-lock v1')) {
    if ($text.Contains($mark)) { $marked = $true; break }
  }
  if (-not $marked) { return }
  $baibuDir = Split-Path -Parent $target
  $installDir = Join-Path $baibuDir '.install'
  $stamp = if (Test-Path -LiteralPath $installDir) { Join-Path $installDir 'voice-bus-patch.json' } else { Join-Path $baibuDir 'voice-bus-patch.json' }
  if (Test-Path -LiteralPath $stamp) {
    try {
      $recorded = ([System.IO.File]::ReadAllText($stamp) | ConvertFrom-Json)
      if ($recorded.before) {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try {
          $hex = ([BitConverter]::ToString($sha.ComputeHash([System.IO.File]::ReadAllBytes($backup))) -replace '-', '').ToLowerInvariant()
        } finally {
          $sha.Dispose()
        }
        if ($hex -ne [string]$recorded.before) {
          Write-Step '百步地图备份指纹不一致，跳过还原（保留备份文件）'
          return
        }
      }
    } catch {
      Write-Step "读取补丁指纹失败，跳过还原：$($_.Exception.Message)"
      return
    }
  }
  Copy-Item -LiteralPath $backup -Destination $target -Force
  if (Test-Path -LiteralPath $stamp) { Remove-Item -LiteralPath $stamp -Force -ErrorAction SilentlyContinue }
  Write-Step '已还原百步地图语音协作补丁'
}

function Remove-PluginRegistration {
  $file = Join-Path $PluginsRoot 'plugins.json'
  if (-not (Test-Path -LiteralPath $file)) { return }
  try {
    $raw = [System.IO.File]::ReadAllText($file)
    $list = @($raw | ConvertFrom-Json)
    $next = @($list | Where-Object { $_ -is [string] -and $_ -ne $PluginId })
    $parts = @()
    foreach ($item in $next) {
      $escaped = ([string]$item).Replace('\\', '\\\\').Replace('"', '\\"')
      $parts += ('"' + $escaped + '"')
    }
    $json = '[' + ($parts -join ',') + ']'
    [System.IO.File]::WriteAllText($file, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    Write-Step '已从 plugins.json 移除登记'
  } catch {
    Write-Step "更新 plugins.json 失败：$($_.Exception.Message)"
  }
}

Write-Host ''
Write-Host "正在卸载「客运报站」v$Version ..."
Restore-BaibuPatch
Remove-PluginRegistration
Remove-Item -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CoachAnnouncer' -Recurse -Force -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $PluginDir) {
  try {
    Remove-Item -LiteralPath $PluginDir -Recurse -Force
    Write-Step '已删除插件目录'
  } catch {
    Write-Host "[警告] 无法删除插件目录（WestPlay 可能正在运行）：$($_.Exception.Message)"
    Write-Host '请彻底退出 WestPlay 后再重新卸载，或手动删除该目录。'
  }
}
Write-Host '卸载完成。如 WestPlay 仍在运行，请彻底退出（含托盘）后重新启动。'
$selfDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Start-Process -FilePath 'cmd.exe' -ArgumentList @('/d', '/s', '/c', ('ping -n 3 127.0.0.1 >nul & rmdir /s /q "' + $selfDir + '"')) -WindowStyle Hidden
Start-Sleep -Milliseconds 1500
`;
}
