// @ts-check
/**
 * 生成卸载脚本（写入 %LOCALAPPDATA%\CoachAnnouncer\Uninstall.ps1）。
 *
 * Windows「设置 → 应用 → 安装的应用」里的卸载项指向这份脚本；它与安装器逻辑保持一致：
 *   1. 还原百步地图全部补丁（语音协作 + 真实公里数 HUD / 液晶仪表 / 车道视图，逐文件校验指纹，
 *      避免还原旧备份导致百步降级）
 *   2. 从 plugins.json 移除 coachannouncer 登记
 *   3. 删除插件目录并清理自己的卸载项与临时脚本目录
 *
 * 被还原的文件清单、补丁标记与指纹文件名来自 patch-lib.mjs 的 PATCH_FILES（单一来源），
 * 百步以后再加被补丁的文件，只要更新 PATCH_FILES 就会自动进入卸载还原。
 *
 * 脚本用 UTF-8 BOM 写出，Windows PowerShell 5.1 才能正确解析中文提示。
 */

import { PATCH_FILES } from './patch-lib.mjs';

/**
 * @param {{ pluginDir: string, version: string, id?: string }} options
 */
export function buildUninstallScript({ pluginDir, version, id = 'coachannouncer' }) {
  /** @param {string} value */
  const quote = (value) => String(value).replace(/'/g, "''");
  const table = PATCH_FILES.map((spec) => {
    const marks = [spec.mark, ...spec.oldMarks].map((mark) => `'${quote(mark)}'`).join(', ');
    return `    @{ File = '${quote(spec.file)}'; Marks = @(${marks}); Stamp = '${quote(spec.stampName)}' }`;
  }).join(',\n');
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
  $baibuDir = Join-Path $PluginsRoot 'baibu'
  if (-not (Test-Path -LiteralPath $baibuDir)) { return }
  $installDir = Join-Path $baibuDir '.install'
  # 与 tools/patch-lib.mjs 的 PATCH_FILES 一一对应：被补丁改过的每个文件各自的标记与指纹文件。
  $patched = @(
${table}
  )
  foreach ($item in $patched) {
    $target = Join-Path $baibuDir $item.File
    $backup = "$($target).ca-orig"
    if (-not (Test-Path -LiteralPath $target)) { continue }
    $text = [System.IO.File]::ReadAllText($target)
    $marked = $false
    foreach ($mark in $item.Marks) {
      if ($text.Contains($mark)) { $marked = $true; break }
    }
    if (-not $marked) { continue }
    if (-not (Test-Path -LiteralPath $backup)) {
      Write-Step "缺少备份，跳过还原：$($item.File)"
      continue
    }
    $stamp = if (Test-Path -LiteralPath $installDir) { Join-Path $installDir $item.Stamp } else { Join-Path $baibuDir $item.Stamp }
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
            Write-Step "备份指纹不一致，跳过还原（保留备份文件）：$($item.File)"
            continue
          }
        }
      } catch {
        Write-Step "读取补丁指纹失败，跳过还原：$($item.File)（$($_.Exception.Message)）"
        continue
      }
    }
    Copy-Item -LiteralPath $backup -Destination $target -Force
    if (Test-Path -LiteralPath $stamp) { Remove-Item -LiteralPath $stamp -Force -ErrorAction SilentlyContinue }
    Write-Step "已还原百步地图补丁：$($item.File)"
  }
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
