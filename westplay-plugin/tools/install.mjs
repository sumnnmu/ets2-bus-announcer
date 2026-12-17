// @ts-check
/**
 * 一键安装 / 升级「客运报站」到 WestPlay：
 *   1. 自动定位 WestPlay 安装目录（--dir / 环境变量 / 注册表 / 常见路径）
 *   2. 把插件复制到 <WestPlay>/ui/plugins/coachannouncer（已在该位置则跳过复制）
 *   3. 幂等登记 plugins.json
 *   4. 检测到百步地图时自动打「语音协作」补丁（可回滚；--no-baibu 可跳过）
 *
 * 用法：
 *   node tools/install.mjs                  自动安装
 *   node tools/install.mjs --dir <WestPlay 安装目录>
 *   node tools/install.mjs --plugins <ui/plugins 目录>
 *   node tools/install.mjs --no-baibu       跳过百步补丁
 *   node tools/install.mjs --dry-run        只显示计划，不写任何文件
 */

import { readFile, writeFile, readdir, access, stat, cp, rm, mkdir } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';

const ID = 'coachannouncer';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(SCRIPT_DIR, '..');
const PATCH_SCRIPT = path.join(SCRIPT_DIR, 'patch-baibu.mjs');
const MARK = 'ca-voice-lock v4';
/** 仓库/压缩包里不属于运行时插件的内容，不复制到实机插件目录。 */
const EXCLUDE_TOP = new Set(['.legacy-0.2.0', 'test', 'types', 'package.json', 'jsconfig.json']);

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const noBaibu = argv.includes('--no-baibu');
const dirArg = argValue('--dir');
const pluginsArg = argValue('--plugins');

class InstallError extends Error {}

/** @param {string} flag */
function argValue(flag) {
  const at = argv.indexOf(flag);
  if (at < 0) return null;
  const value = argv[at + 1];
  if (!value || value.startsWith('--')) {
    console.error(`[错误] ${flag} 后面缺少路径参数。`);
    process.exit(1);
  }
  return path.resolve(value);
}

/** @param {string} file */
async function exists(file) {
  try {
    await access(file, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} dir */
async function isDir(dir) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} dir */
async function looksLikeWestPlay(dir) {
  if (!(await isDir(dir))) return false;
  if (!(await exists(path.join(dir, 'ui')))) return false;
  return (await exists(path.join(dir, 'westplay.exe'))) || (await exists(path.join(dir, 'westplay.dll')));
}

/**
 * 从注册表读安装目录（NSIS 安装器写在 HKCU\Software\WestPlay CN Vision\WestPlay 的默认值）。
 * 读不到或被拦截返回 null，不影响后面的常见路径扫描。
 */
function registryDir() {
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

/** 常见安装位置兜底扫描。 @returns {Promise<string[]>} */
async function scanCandidates() {
  const dirs = [];
  const homedir = os.homedir();
  const localAppData = process.env.LOCALAPPDATA ?? '';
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
 * 找到插件根目录（ui/plugins）。
 * @returns {Promise<{ root: string | null, pluginsRoot: string, origin: string }>}
 */
async function locate() {
  if (pluginsArg) {
    if (!(await isDir(pluginsArg))) {
      throw new InstallError(`--plugins 指定的目录不存在：${pluginsArg}`);
    }
    return { root: null, pluginsRoot: pluginsArg, origin: '参数 --plugins' };
  }
  if (dirArg) {
    if (!(await isDir(dirArg))) throw new InstallError(`--dir 指定的 WestPlay 目录不存在：${dirArg}`);
    if (!(await looksLikeWestPlay(dirArg)) && !(await exists(path.join(dirArg, 'ui', 'plugins')))) {
      throw new InstallError(`--dir 指定的目录不像 WestPlay 安装目录（缺 westplay.exe 或 ui\\ 目录）：${dirArg}`);
    }
    return { root: dirArg, pluginsRoot: path.join(dirArg, 'ui', 'plugins'), origin: '参数 --dir' };
  }
  const envDir = process.env.WESTPLAY_DIR;
  if (envDir) {
    const resolved = path.resolve(envDir);
    if (await looksLikeWestPlay(resolved)) {
      return { root: resolved, pluginsRoot: path.join(resolved, 'ui', 'plugins'), origin: '环境变量 WESTPLAY_DIR' };
    }
  }
  // 脚本已随插件复制到 ui/plugins/coachannouncer/tools：直接认自己所在位置。
  if (path.basename(SRC_DIR) === ID && (await exists(path.join(SRC_DIR, 'plugin.json')))) {
    const pluginsRoot = path.dirname(SRC_DIR);
    if (path.basename(pluginsRoot).toLowerCase() === 'plugins') {
      return { root: path.resolve(pluginsRoot, '..', '..'), pluginsRoot, origin: '插件当前位置' };
    }
  }
  const fromReg = registryDir();
  if (fromReg) {
    const resolved = path.resolve(fromReg);
    if (await looksLikeWestPlay(resolved)) {
      return { root: resolved, pluginsRoot: path.join(resolved, 'ui', 'plugins'), origin: '注册表' };
    }
  }
  for (const candidate of await scanCandidates()) {
    if (await looksLikeWestPlay(candidate)) {
      return { root: candidate, pluginsRoot: path.join(candidate, 'ui', 'plugins'), origin: '常见路径扫描' };
    }
  }
  throw new InstallError(
    '没有自动找到 WestPlay 安装目录。\n' +
      '  请先安装 WestPlay CN Vision（https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest），\n' +
      '  或用 --dir 指定已安装的 WestPlay 目录，例如：\n' +
      '    install.cmd --dir "D:\\rj\\WestPlay"',
  );
}

/** 复制运行时文件（排除仓库里的开发目录）；覆盖安装时先清掉旧目录，避免残留旧文件。 */
async function copyPlugin(targetDir) {
  await mkdir(path.dirname(targetDir), { recursive: true });
  await rm(targetDir, { recursive: true, force: true });
  await cp(SRC_DIR, targetDir, {
    recursive: true,
    filter: (source) => {
      const rel = path.relative(SRC_DIR, source);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      return !EXCLUDE_TOP.has(top);
    },
  });
}

/** 读取并校验 plugins.json，算出登记计划（不写文件）。 */
async function planRegistration(pluginsRoot) {
  const file = path.join(pluginsRoot, 'plugins.json');
  const backup = `${file}.bak-coach`;
  let list = [];
  let existed = false;
  if (await exists(file)) {
    existed = true;
    const raw = await readFile(file, 'utf8');
    let saved;
    try {
      saved = JSON.parse(raw);
    } catch {
      throw new InstallError(`${file} 不是合法 JSON，请先手工修好（安装未改动任何文件）。`);
    }
    if (!Array.isArray(saved)) {
      throw new InstallError(`${file} 不是字符串数组，请先手工修好（安装未改动任何文件）。`);
    }
    list = saved.filter((item) => typeof item === 'string');
  }
  const changed = !list.includes(ID);
  const next = changed ? [...list, ID] : list;
  return { file, backup, existed, list, next, changed };
}

async function applyRegistration(plan) {
  if (plan.existed && !(await exists(plan.backup))) {
    await writeFile(plan.backup, await readFile(plan.file, 'utf8'), 'utf8');
  }
  await writeFile(plan.file, `${JSON.stringify(plan.next)}\n`, 'utf8');
}

async function main() {
  console.log('============================================================');
  console.log('  客运报站一键安装' + (dryRun ? '（dry-run：只看计划，不写文件）' : ''));
  console.log('============================================================');
  console.log('');

  const pluginConfig = JSON.parse(await readFile(path.join(SRC_DIR, 'plugin.json'), 'utf8'));
  const located = await locate();
  const pluginsRoot = located.pluginsRoot;
  const targetDir = path.join(pluginsRoot, ID);
  console.log(`✓ 找到 WestPlay：${located.root ?? pluginsRoot}（来源：${located.origin}）`);

  // 先校验 plugins.json，避免复制完才发现配置坏了。
  const regPlan = await planRegistration(pluginsRoot);
  if (!(await isDir(pluginsRoot)) && !dryRun) await mkdir(pluginsRoot, { recursive: true });

  const sameDir = path.resolve(SRC_DIR).toLowerCase() === path.resolve(targetDir).toLowerCase();
  if (sameDir) {
    console.log(`✓ 插件已在目标位置，跳过复制：${targetDir}`);
  } else {
    const updating = await isDir(targetDir);
    if (!dryRun) await copyPlugin(targetDir);
    console.log(`✓ ${dryRun ? '将' : '已'}${updating ? '覆盖更新' : '复制'}插件 → ${targetDir}`);
  }

  const checkDir = sameDir || dryRun ? SRC_DIR : targetDir;
  let stations = 0;
  try {
    stations = (await readdir(path.join(checkDir, 'audio', 'stations'))).filter((f) => f.endsWith('.ogg')).length;
  } catch {
    /* 不影响安装 */
  }
  console.log(`  版本 ${pluginConfig.version} · 站名音频 ${stations} 条`);

  if (regPlan.changed && !dryRun) await applyRegistration(regPlan);
  if (regPlan.changed) {
    console.log(`✓ ${dryRun ? '将登记' : '已登记'}：${JSON.stringify(regPlan.list)} → ${JSON.stringify(regPlan.next)}`);
  } else {
    console.log(`✓ plugins.json 已包含 ${ID}：${JSON.stringify(regPlan.list)}`);
  }

  const baibuFile = path.join(pluginsRoot, 'baibu', 'westplay-lane-voice.js');
  if (noBaibu) {
    console.log('· 已用 --no-baibu 跳过百步语音协作补丁');
  } else if (!(await exists(baibuFile))) {
    console.log('· 未检测到百步地图，跳过语音协作补丁（报站可独立使用）');
  } else if (dryRun) {
    const text = await readFile(baibuFile, 'utf8');
    console.log(`· 检测到百步地图：${text.includes(MARK) ? '补丁已打过，将跳过' : '将自动打语音协作补丁'}`);
  } else {
    console.log('');
    console.log('--- 百步地图：语音协作补丁 ---');
    const res = spawnSync(process.execPath, [PATCH_SCRIPT, '--target', baibuFile], {
      stdio: 'inherit',
      windowsHide: true,
    });
    if (res.status === 0) {
      console.log('✓ 百步语音协作补丁已就绪');
    } else {
      console.warn('! 百步补丁未应用（可能百步版本更新/锚点变化）。安装已完成，报站照常可用；');
      console.warn('  之后可重跑 patch-baibu.cmd，或忽略。');
    }
  }

  console.log('');
  if (dryRun) {
    console.log('dry-run 结束，没有写入任何文件。');
  } else {
    console.log('安装完成。请彻底退出 westplay.exe（包括托盘）后重新启动。');
  }
}

main().catch((error) => {
  if (error instanceof InstallError) {
    console.error(`[错误] ${error.message}`);
    process.exit(2);
  }
  console.error(error);
  process.exit(1);
});
