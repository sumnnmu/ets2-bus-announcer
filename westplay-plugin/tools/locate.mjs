// @ts-check
/**
 * 定位 WestPlay 安装目录（安装器、百步补丁、登记脚本共用）。
 *
 * 顺序：环境变量 WESTPLAY_DIR → 注册表 → 常见路径扫描。
 * 读不到就返回 null，绝不退回某台开发机的固定盘符路径。
 */

import { access, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';

/** @param {string} file */
export async function exists(file) {
  try {
    await access(file, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} dir */
export async function isDir(dir) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} dir */
export async function looksLikeWestPlay(dir) {
  if (!(await isDir(dir))) return false;
  if (!(await exists(path.join(dir, 'ui')))) return false;
  return (await exists(path.join(dir, 'westplay.exe'))) || (await exists(path.join(dir, 'westplay.dll')));
}

/**
 * 从注册表读安装目录（NSIS 安装器写在 HKCU\Software\WestPlay CN Vision\WestPlay 的默认值）。
 * 读不到或被拦截返回 null，不影响后面的常见路径扫描。
 */
export function registryDir() {
  if (process.platform !== 'win32') return null;
  try {
    const res = spawnSync('reg', ['query', 'HKCU\\Software\\WestPlay CN Vision\\WestPlay', '/ve'], {
      encoding: 'buffer',
      windowsHide: true,
    });
    if (res.error || res.status !== 0 || !res.stdout) return null;
    let text;
    try {
      text = new TextDecoder('gbk').decode(res.stdout);
    } catch {
      text = res.stdout.toString('utf8');
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/REG_SZ\s+(.+?)\s*$/);
      if (!m) continue;
      const value = m[1].replace(/^"|"$/g, '').trim();
      if (value) return value;
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

/** 常见安装位置候选（只列路径，不探测存在性）。 @returns {string[]} */
export function candidateDirs() {
  const dirs = [];
  const homedir = os.homedir();
  const localAppData = process.env.LOCALAPPDATA ?? '';
  /** @type {string[]} */
  const roots = [];
  for (let code = 67; code <= 90; code++) roots.push(`${String.fromCharCode(code)}:\\`);
  const relatives = [
    'WestPlay',
    'rj\\WestPlay',
    'Games\\WestPlay',
    'Program Files\\WestPlay',
    'Program Files (x86)\\WestPlay',
    'SteamLibrary\\steamapps\\common\\WestPlay',
    'Steam\\steamapps\\common\\WestPlay',
    'Program Files\\Steam\\steamapps\\common\\WestPlay',
  ];
  for (const root of roots) {
    for (const rel of relatives) dirs.push(path.join(root, rel));
  }
  dirs.push(path.join(localAppData, 'Programs', 'WestPlay'));
  dirs.push(path.join(localAppData, 'WestPlay'));
  dirs.push(path.join(homedir, 'WestPlay'));
  return dirs;
}

/**
 * 在环境变量 → 注册表 → 常见路径里找 WestPlay 安装目录。
 * @param {{env?: boolean}} [options] env=false 时跳过 WESTPLAY_DIR（调用方已自行处理）
 * @returns {Promise<{root: string, origin: string} | null>}
 */
export async function findInstalledWestPlay(options = {}) {
  if (options.env !== false) {
    const envDir = process.env.WESTPLAY_DIR;
    if (envDir) {
      const resolved = path.resolve(envDir);
      if (await looksLikeWestPlay(resolved)) return { root: resolved, origin: '环境变量 WESTPLAY_DIR' };
    }
  }
  const fromReg = registryDir();
  if (fromReg) {
    const resolved = path.resolve(fromReg);
    if (await looksLikeWestPlay(resolved)) return { root: resolved, origin: '注册表' };
  }
  for (const candidate of candidateDirs()) {
    if (await looksLikeWestPlay(candidate)) return { root: candidate, origin: '常见路径扫描' };
  }
  return null;
}
