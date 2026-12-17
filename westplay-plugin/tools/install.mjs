// @ts-check
/**
 * 一键安装 / 升级「客运报站」到 WestPlay：
 *   1. 自动定位 WestPlay 安装目录（--dir / 环境变量 / 注册表 / 常见路径）
 *   2. 把插件复制到 <WestPlay>/ui/plugins/coachannouncer（已在该位置则跳过复制）
 *   3. 幂等登记 plugins.json
 *   4. 检测到百步地图时自动打「语音协作」补丁（可回滚；--no-baibu 可跳过）
 *   5. 写入卸载脚本并登记到 Windows「已安装的应用」，支持从系统设置直接卸载
 *
 * 用法：
 *   node tools/install.mjs                  自动安装
 *   node tools/install.mjs --dir <WestPlay 安装目录>
 *   node tools/install.mjs --plugins <ui/plugins 目录>
 *   node tools/install.mjs --no-baibu       跳过百步补丁
 *   node tools/install.mjs --dry-run        只显示计划，不写任何文件
 */

import { readFile, writeFile, readdir, access, stat, cp, rm, mkdir, mkdtemp } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { runPatch } from './patch-lib.mjs';
import { buildUninstallScript } from './uninstall-script.mjs';

const ID = 'coachannouncer';
const MARK = 'ca-voice-lock v4';
/** 仓库/压缩包里不属于运行时插件的内容，不复制到实机插件目录。 */
const EXCLUDE_TOP = new Set([
  '.legacy-0.2.0',
  'test',
  'types',
  'package.json',
  'package-lock.json',
  'jsconfig.json',
  'node_modules',
  'build',
]);

/** @type {any} */
let sea = null;
let IS_SEA = false;
let SCRIPT_DIR = '';
let SRC_DIR = '';
/** @type {string[]} */
let argv = [];
let dryRun = false;
let noBaibu = false;
/** @type {string | null} */
let dirArg = null;
/** @type {string | null} */
let pluginsArg = null;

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

/** 打包 exe（Node SEA）内嵌的插件运行时文件 → 临时目录，供现有复制流程使用。 */
async function extractSeaAssets() {
  if (!sea || typeof sea.getAssetKeys !== 'function' || typeof sea.getAsset !== 'function') {
    throw new InstallError('打包 exe 缺少内嵌插件文件（SEA assets）');
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'coachannouncer-'));
  for (const key of sea.getAssetKeys()) {
    const rel = String(key).replace(/\\/g, '/');
    // 只接受插件内相对路径，防异常 key 穿越目录
    if (!rel || rel.startsWith('/') || path.isAbsolute(rel) || rel.split('/').includes('..')) continue;
    const target = path.join(dir, ...rel.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(sea.getAsset(key)));
  }
  return dir;
}

/** 递归统计目录字节数，换算成 KB（至少 1）。 @param {string} dir */
async function directorySizeKb(dir) {
  let total = 0;
  /** @param {string} current */
  const walk = async (current) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        try {
          total += (await stat(full)).size;
        } catch {
          /* 单个文件读不到不影响估算 */
        }
      }
    }
  };
  await walk(dir);
  return Math.max(1, Math.ceil(total / 1024));
}

/**
 * 写一个 HKCU 注册表值（reg.exe 携带 Unicode 参数，中文显示名不会乱码）。
 * @param {string} key
 * @param {string} name
 * @param {string} type
 * @param {string} value
 */
function regSetValue(key, name, type, value) {
  const res = spawnSync(
    'reg',
    ['add', key, '/v', name, '/t', type, '/d', String(value), '/f'],
    { encoding: 'buffer', windowsHide: true },
  );
  return !res.error && res.status === 0;
}

/**
 * 写入卸载脚本并登记 Windows「已安装的应用」卸载项。
 * @param {{ version?: unknown }} pluginConfig
 * @param {string} targetDir
 */
async function installUninstallEntry(pluginConfig, targetDir) {
  if (process.platform !== 'win32') {
    return { skipped: true, scriptPath: '', registryOk: false };
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const scriptDir = path.join(localAppData, 'CoachAnnouncer');
  const scriptPath = path.join(scriptDir, 'Uninstall.ps1');
  const version = typeof pluginConfig.version === 'string' ? pluginConfig.version : '';
  await mkdir(scriptDir, { recursive: true });
  await writeFile(scriptPath, buildUninstallScript({ pluginDir: targetDir, version }), 'utf8');

  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CoachAnnouncer';
  const now = new Date();
  const installDate = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const sizeKb = await directorySizeKb(targetDir);
  const uninstallString = `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`;
  /** @type {Array<[string, string, string]>} */
  const values = [
    ['DisplayName', 'REG_SZ', '客运报站'],
    ['Publisher', 'REG_SZ', 'sumnnmu'],
    ['DisplayVersion', 'REG_SZ', version],
    ['InstallLocation', 'REG_SZ', targetDir],
    ['UninstallString', 'REG_SZ', uninstallString],
    ['URLInfoAbout', 'REG_SZ', 'https://github.com/sumnnmu/ets2-bus-announcer'],
    ['InstallDate', 'REG_SZ', installDate],
    ['EstimatedSize', 'REG_DWORD', String(sizeKb)],
    ['NoModify', 'REG_DWORD', '1'],
    ['NoRepair', 'REG_DWORD', '1'],
  ];
  let registryOk = true;
  for (const [name, type, value] of values) {
    if (!regSetValue(key, name, type, value)) {
      registryOk = false;
      break;
    }
  }
  return { skipped: false, scriptPath, registryOk };
}

/** 双击 exe 时暂停一下，避免控制台窗口闪退看不到结果。 @param {string} text */
function waitEnter(text) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(text, () => {
      rl.close();
      resolve();
    });
  });
}

async function main() {
  try {
    sea = await import('node:sea');
    IS_SEA = typeof sea.isSea === 'function' && sea.isSea() === true;
  } catch {
    sea = null;
    IS_SEA = false;
  }
  // Node 直接跑脚本：[node, script, ...args]；SEA exe：[exe, exe, ...args]（argv[1] 仍是 exe 自身）。
  // 两者用户参数都从下标 2 开始。
  argv = process.argv.slice(2);
  SCRIPT_DIR = IS_SEA
    ? path.dirname(process.execPath)
    : process.argv[1]
      ? path.dirname(path.resolve(process.argv[1]))
      : process.cwd();
  SRC_DIR = path.resolve(SCRIPT_DIR, '..');

  dryRun = argv.includes('--dry-run');
  noBaibu = argv.includes('--no-baibu');
  dirArg = argValue('--dir');
  pluginsArg = argValue('--plugins');

  // 同一个 exe 兼作补丁入口：CoachAnnouncer-Setup.exe patch [--dry|--restore|--target ...]
  if (argv[0] === 'patch') {
    const patchArgs = argv.slice(1);
    if (IS_SEA && !patchArgs.includes('--target')) {
      try {
        const located = await locate();
        patchArgs.push('--target', path.join(located.pluginsRoot, 'baibu', 'westplay-lane-voice.js'));
      } catch {
        /* 定位不到就交给 runPatch 报错并提示 */
      }
    }
    const code = await runPatch(patchArgs, {
      baseDir: SCRIPT_DIR,
      restoreHint: IS_SEA ? 'CoachAnnouncer-Setup.exe patch --restore' : 'node patch-baibu.mjs --restore',
    });
    if (IS_SEA && process.stdout.isTTY && argv.length === 1) await waitEnter('按回车键退出...');
    return code;
  }

  let tempSrc = null;
  try {
    if (IS_SEA) {
      tempSrc = await extractSeaAssets();
      SRC_DIR = tempSrc;
    }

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
      const code = await runPatch(['--target', baibuFile], {
        baseDir: SCRIPT_DIR,
        restoreHint: IS_SEA ? 'CoachAnnouncer-Setup.exe patch --restore' : 'node patch-baibu.mjs --restore',
      });
      if (code === 0) {
        console.log('✓ 百步语音协作补丁已就绪');
      } else {
        console.warn('! 百步补丁未应用（可能百步版本更新/锚点变化）。安装已完成，报站照常可用；');
        console.warn(
          `  之后可重跑 ${IS_SEA ? 'CoachAnnouncer-Setup.exe patch' : 'patch-baibu.cmd'}，或忽略。`,
        );
      }
    }

    if (dryRun) {
      console.log('· 将写入卸载脚本并登记到 Windows「已安装的应用」（卸载时自动还原百步并删除插件）');
    } else {
      try {
        const uninstallInfo = await installUninstallEntry(pluginConfig, targetDir);
        if (uninstallInfo.skipped) {
          console.log('· 非 Windows 系统，跳过「已安装的应用」卸载登记');
        } else if (uninstallInfo.registryOk) {
          console.log('✓ 已登记到 Windows「已安装的应用」，可从 设置 → 应用 → 安装的应用 卸载');
        } else {
          console.warn('! 写入 Windows「已安装的应用」卸载项失败；插件已安装可用，卸载脚本位于：');
          console.warn(`  ${uninstallInfo.scriptPath}`);
        }
      } catch (error) {
        console.warn(`! 生成卸载项失败（不影响插件使用）：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    console.log('');
    if (dryRun) {
      console.log('dry-run 结束，没有写入任何文件。');
    } else {
      console.log('安装完成。请彻底退出 westplay.exe（包括托盘）后重新启动。');
    }
    if (IS_SEA && process.stdout.isTTY && argv.length === 0) await waitEnter('按回车键退出...');
    return 0;
  } finally {
    if (tempSrc) {
      try {
        await rm(tempSrc, { recursive: true, force: true });
      } catch {
        /* 临时目录清理失败不影响安装结果 */
      }
    }
  }
}

main().then(
  (code) => {
    if (code) process.exit(code);
  },
  (error) => {
    if (error instanceof InstallError) {
      console.error(`[错误] ${error.message}`);
      process.exit(2);
    }
    console.error(error);
    process.exit(1);
  },
);
