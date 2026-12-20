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
 *   node tools/install.mjs                  自动安装（exe 双击时启动图形界面）
 *   node tools/install.mjs --gui            启动图形安装界面（需 Windows PowerShell）
 *   node tools/install.mjs --dir <WestPlay 安装目录>
 *   node tools/install.mjs --plugins <ui/plugins 目录>
 *   node tools/install.mjs --no-baibu       跳过百步补丁
 *   node tools/install.mjs --dry-run        只显示计划，不写任何文件
 */

import { readFile, writeFile, readdir, access, stat, cp, rm, mkdir, mkdtemp } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { runPatch, PATCH_MARKS } from './patch-lib.mjs';
import { buildUninstallScript } from './uninstall-script.mjs';

const ID = 'coachannouncer';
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

/** 图形安装器的 4 个步骤（与 gui-installer.ps1 的 Step1..4 对应）。 */
function makeGuiSteps() {
  return [
    { id: 'files', title: '复制插件文件', detail: '写入 ui\\plugins\\coachannouncer', status: 'pending' },
    { id: 'register', title: '登记到 WestPlay 插件列表', detail: '更新 ui\\plugins\\plugins.json', status: 'pending' },
    {
      id: 'baibu',
      title: '百步地图协作补丁',
      detail: '已安装百步地图时自动处理语音协作与真实公里数，未安装则跳过',
      status: 'pending',
    },
    { id: 'uninstall', title: '登记 Windows 卸载项', detail: '之后可在 设置 → 应用 → 安装的应用 卸载', status: 'pending' },
  ];
}

/**
 * 百步地图补丁状态：语音协作、真实公里数 HUD、液晶仪表行程与车道视图变道距离都要带标记才算就绪。
 * @param {string} pluginsRoot
 */
async function baibuPatchState(pluginsRoot) {
  const voiceFile = path.join(pluginsRoot, 'baibu', 'westplay-lane-voice.js');
  if (!(await exists(voiceFile))) return { installed: false, ready: false };
  let voiceMarked = false;
  let hudMarked = true;
  let clusterMarked = true;
  let lanesMarked = true;
  try {
    voiceMarked = (await readFile(voiceFile, 'utf8')).includes(PATCH_MARKS.voice);
  } catch {
    voiceMarked = false;
  }
  const hudFile = path.join(pluginsRoot, 'baibu', 'entry.js');
  if (await exists(hudFile)) {
    try {
      hudMarked = (await readFile(hudFile, 'utf8')).includes(PATCH_MARKS.hud);
    } catch {
      hudMarked = false;
    }
  }
  const clusterFile = path.join(pluginsRoot, 'baibu', 'baibu-cluster.js');
  if (await exists(clusterFile)) {
    try {
      clusterMarked = (await readFile(clusterFile, 'utf8')).includes(PATCH_MARKS.cluster);
    } catch {
      clusterMarked = false;
    }
  }
  const lanesFile = path.join(pluginsRoot, 'baibu', 'westplay-lanes-v3.js');
  if (await exists(lanesFile)) {
    try {
      lanesMarked = (await readFile(lanesFile, 'utf8')).includes(PATCH_MARKS.lanes);
    } catch {
      lanesMarked = false;
    }
  }
  return { installed: true, ready: voiceMarked && hudMarked && clusterMarked && lanesMarked };
}

/** 读取插件版本号：SEA 直接从内嵌资产读，不依赖临时解包。 */
async function readEmbeddedVersion() {
  if (IS_SEA && sea && typeof sea.getAsset === 'function') {
    try {
      const raw = sea.getAsset('plugin.json');
      if (raw) return String(JSON.parse(Buffer.from(raw).toString('utf8')).version ?? '');
    } catch {
      /* 退回下面从目录读 */
    }
  }
  try {
    const raw = await readFile(path.join(SRC_DIR, 'plugin.json'), 'utf8');
    return String(JSON.parse(raw).version ?? '');
  } catch {
    return '';
  }
}

/** 探测 WestPlay 与百步状态（不抛错，供图形界面展示）。 */
async function probeGuiEnvironment() {
  try {
    const located = await locate();
    const pluginsRoot = located.pluginsRoot;
    const baibu = await baibuPatchState(pluginsRoot);
    return {
      westplay: { ok: true, path: located.root ?? pluginsRoot, pluginsRoot, origin: located.origin },
      baibu: { installed: baibu.installed, patched: baibu.ready },
    };
  } catch {
    return {
      westplay: { ok: false, path: '', pluginsRoot: '', origin: '' },
      baibu: { installed: false, patched: false },
    };
  }
}

/** @param {string} imageName */
function isProcessRunning(imageName) {
  if (process.platform !== 'win32') return false;
  const res = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${imageName}`, '/NH'], {
    encoding: 'buffer',
    windowsHide: true,
  });
  if (res.error || !res.stdout) return false;
  let text;
  try {
    text = new TextDecoder('gbk').decode(res.stdout);
  } catch {
    text = res.stdout.toString('utf8');
  }
  return text.toLowerCase().includes(imageName.toLowerCase());
}

/**
 * 图形安装器入口：本地 HTTP 服务 + PowerShell/WPF 界面（tools/gui-installer.ps1）。
 * 返回退出码；界面脚本不存在时返回 null，让调用方退回控制台流程。
 */
async function runGuiInstaller() {
  let psScriptPath = '';
  let psTempDir = null;
  let extracted = null;
  /** @type {any} */
  const gui = {
    version: await readEmbeddedVersion(),
    busy: false,
    phase: 'ready',
    westplay: { ok: false, path: '', pluginsRoot: '', origin: '' },
    baibu: { installed: false, patched: false },
    ets2: { running: false },
    dirError: null,
    steps: makeGuiSteps(),
    result: null,
    rev: 0,
  };

  // 找出界面脚本：源码运行直接读 tools/gui-installer.ps1；SEA 从内嵌资产写出单个文件。
  if (IS_SEA) {
    if (!sea || typeof sea.getAsset !== 'function') return null;
    let raw;
    try {
      raw = sea.getAsset('tools/gui-installer.ps1');
    } catch {
      raw = null;
    }
    if (!raw) return null;
    psTempDir = await mkdtemp(path.join(os.tmpdir(), 'coachannouncer-ui-'));
    psScriptPath = path.join(psTempDir, 'gui-installer.ps1');
    await writeFile(psScriptPath, Buffer.from(raw));
  } else {
    psScriptPath = path.join(SCRIPT_DIR, 'gui-installer.ps1');
    if (!(await exists(psScriptPath))) return null;
  }

  const push = () => {
    gui.rev += 1;
  };
  const snapshot = () => ({
    rev: gui.rev,
    version: gui.version,
    busy: gui.busy,
    phase: gui.phase,
    westplay: gui.westplay,
    baibu: gui.baibu,
    ets2: gui.ets2,
    dirError: gui.dirError,
    steps: gui.steps,
    result: gui.result,
  });

  async function refreshEnvironment() {
    const probed = await probeGuiEnvironment();
    gui.westplay = probed.westplay;
    gui.baibu = probed.baibu;
    gui.ets2 = { running: isProcessRunning('eurotrucks2.exe') };
  }

  function startInstall() {
    if (gui.busy) return;
    gui.busy = true;
    gui.phase = 'installing';
    gui.dirError = null;
    gui.result = null;
    gui.steps = makeGuiSteps();
    push();

    void (async () => {
      let current = -1;
      /** @param {number} index @param {Record<string, unknown>} patch */
      const mark = (index, patch) => {
        current = index;
        Object.assign(gui.steps[index], patch);
        push();
      };
      try {
        mark(0, { status: 'running', detail: '正在读取安装包文件…' });
        if (IS_SEA && !extracted) {
          extracted = await extractSeaAssets();
          SRC_DIR = extracted;
        }
        const pluginConfig = JSON.parse(await readFile(path.join(SRC_DIR, 'plugin.json'), 'utf8'));
        if (typeof pluginConfig.version === 'string' && pluginConfig.version) gui.version = pluginConfig.version;
        const located = await locate();
        const pluginsRoot = located.pluginsRoot;
        const targetDir = path.join(pluginsRoot, ID);
        // 先校验 plugins.json，避免复制完才发现配置坏了。
        const regPlan = await planRegistration(pluginsRoot);
        if (!(await isDir(pluginsRoot))) await mkdir(pluginsRoot, { recursive: true });

        mark(0, { status: 'running', detail: `写入 ${targetDir}` });
        const sameDir = path.resolve(SRC_DIR).toLowerCase() === path.resolve(targetDir).toLowerCase();
        if (sameDir) {
          mark(0, { status: 'ok', detail: `插件已在目标位置，跳过复制：${targetDir}` });
        } else {
          const updating = await isDir(targetDir);
          await copyPlugin(targetDir);
          mark(0, { status: 'ok', detail: `${updating ? '已覆盖更新' : '已复制'} → ${targetDir}` });
        }

        mark(1, { status: 'running', detail: '更新 ui\\plugins\\plugins.json' });
        if (regPlan.changed) await applyRegistration(regPlan);
        if (regPlan.changed) {
          mark(1, { status: 'ok', detail: `plugins.json 已登记：${JSON.stringify(regPlan.next)}` });
        } else {
          mark(1, { status: 'ok', detail: 'plugins.json 已包含 coachannouncer，无需修改' });
        }

        const baibuFile = path.join(pluginsRoot, 'baibu', 'westplay-lane-voice.js');
        if (!(await exists(baibuFile))) {
          mark(2, { status: 'skip', detail: '未检测到百步地图，跳过补丁（报站可独立使用）' });
        } else {
          const baibu = await baibuPatchState(pluginsRoot);
          if (baibu.ready) {
            mark(2, { status: 'ok', detail: '协作补丁已就绪（语音 + 真实公里数，无需重复处理）' });
          } else {
            mark(2, { status: 'running', detail: '正在给百步地图打协作补丁（语音 + 真实公里数）…' });
            const savedLog = console.log;
            console.log = () => {};
            let code = 1;
            try {
              code = await runPatch(['--target', baibuFile], {
                baseDir: SCRIPT_DIR,
                restoreHint: IS_SEA ? 'CoachAnnouncer-Setup.exe patch --restore' : 'node patch-baibu.mjs --restore',
              });
            } finally {
              console.log = savedLog;
            }
            if (code === 0) {
              mark(2, { status: 'ok', detail: '协作补丁已就绪（语音 + 真实公里数），原文件已备份，可随时还原' });
            } else {
              mark(2, { status: 'warn', detail: '百步版本可能已更新，补丁未应用；报站照常可用，可稍后重跑补丁' });
            }
          }
        }

        mark(3, { status: 'running', detail: '写入卸载脚本并登记…' });
        try {
          const uninstallInfo = await installUninstallEntry(pluginConfig, targetDir);
          if (uninstallInfo.skipped) {
            mark(3, { status: 'skip', detail: '非 Windows 系统，跳过卸载登记' });
          } else if (uninstallInfo.registryOk) {
            mark(3, { status: 'ok', detail: '已登记，可在 设置 → 应用 → 安装的应用 卸载' });
          } else {
            mark(3, { status: 'warn', detail: `卸载项写入失败；插件已可用，卸载脚本：${uninstallInfo.scriptPath}` });
          }
        } catch (error) {
          mark(3, {
            status: 'warn',
            detail: `生成卸载项失败（不影响插件使用）：${error instanceof Error ? error.message : String(error)}`,
          });
        }

        await refreshEnvironment();
        gui.phase = 'done';
        gui.result = { ok: true, message: '' };
        gui.busy = false;
        push();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (current >= 0) Object.assign(gui.steps[current], { status: 'error', detail: message });
        gui.phase = 'error';
        gui.result = { ok: false, message };
        gui.busy = false;
        push();
      }
    })();
  }

  let closing = false;
  const token = randomBytes(16).toString('hex');

  /** @param {http.ServerResponse} res @param {number} status @param {unknown} data */
  const sendJson = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  const handle = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.searchParams.get('t') !== token) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1 << 20) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }
    const bodyText = Buffer.concat(chunks).toString('utf8');

    if (req.method === 'GET' && url.pathname === '/state') {
      sendJson(res, 200, snapshot());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/install') {
      if (gui.busy) {
        sendJson(res, 200, snapshot());
        return;
      }
      startInstall();
      sendJson(res, 200, snapshot());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/set-dir') {
      let picked = '';
      try {
        picked = String(JSON.parse(bodyText || '{}').path ?? '').trim();
      } catch {
        picked = '';
      }
      if (!picked) {
        gui.dirError = '没有选择有效的文件夹。';
        push();
        sendJson(res, 200, snapshot());
        return;
      }
      const resolved = path.resolve(picked);
      if (!(await isDir(resolved)) || !(await looksLikeWestPlay(resolved))) {
        gui.dirError = '所选文件夹不是有效的 WestPlay 目录（需要包含 westplay.exe 和 ui 文件夹）。';
        push();
        sendJson(res, 200, snapshot());
        return;
      }
      dirArg = resolved;
      pluginsArg = null;
      gui.dirError = null;
      await refreshEnvironment();
      push();
      sendJson(res, 200, snapshot());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/close') {
      if (gui.busy) {
        sendJson(res, 200, { ok: false });
        return;
      }
      closing = true;
      sendJson(res, 200, { ok: true });
      try {
        server.close();
      } catch {
        /* 已关闭 */
      }
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      try {
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      } catch {
        /* 连接已断开 */
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  await refreshEnvironment();

  const psArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    psScriptPath,
    '-Port',
    String(port),
    '-Token',
    token,
    '-ParentPid',
    String(process.pid),
    '-ExePath',
    process.execPath,
  ];
  const child = spawn('powershell.exe', psArgs, {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderrText = '';
  child.stderr?.on('data', (chunk) => {
    if (stderrText.length < 4000) stderrText += String(chunk);
  });

  const exitCode = await new Promise((resolve) => {
    let settled = false;
    const finish = (/** @type {number} */ code) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    child.once('error', () => finish(1));
    child.once('exit', (code) => finish(code ?? 0));
  });

  try {
    server.close();
  } catch {
    /* 已关闭 */
  }
  for (const dir of [psTempDir, extracted]) {
    if (!dir) continue;
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响退出 */
    }
  }
  if (exitCode !== 0) {
    if (stderrText.trim()) console.error(stderrText.trim());
    console.error(`图形安装界面未能正常结束（退出码 ${exitCode}${closing ? '，关闭阶段' : ''}）。`);
    return 1;
  }
  return 0;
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

  // 双击 exe（无参数）或显式 --gui：启动图形安装界面；带命令行参数时仍走控制台流程（CI 冒烟等）。
  const wantsGui = argv.length === 0 || (argv.length === 1 && (argv[0] === '--gui' || argv[0] === '--gui-detached'));
  if (wantsGui && process.platform === 'win32' && (IS_SEA || argv[0] === '--gui' || argv[0] === '--gui-detached')) {
    // SEA exe 是控制台子系统程序，直接运行会带出一个控制台/终端窗口。
    // 先以无窗口方式重新拉起自己（--gui-detached）后立即退出，外层控制台随之关闭，
    // 桌面上只留下图形安装界面；带参数的 CLI 调用不受影响。
    if (IS_SEA && argv[0] !== '--gui-detached') {
      const relaunched = await new Promise((resolve) => {
        let settled = false;
        const child = spawn(process.execPath, ['--gui-detached'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('spawn', () => {
          if (settled) return;
          settled = true;
          child.unref();
          resolve(true);
        });
        child.once('error', () => {
          if (settled) return;
          settled = true;
          resolve(false);
        });
      });
      if (relaunched) return 0;
    }
    const guiCode = await runGuiInstaller();
    if (guiCode !== null) return guiCode;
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
      console.log('· 已用 --no-baibu 跳过百步地图协作补丁');
    } else if (!(await exists(baibuFile))) {
      console.log('· 未检测到百步地图，跳过协作补丁（报站可独立使用）');
    } else if (dryRun) {
      const baibu = await baibuPatchState(pluginsRoot);
      console.log(`· 检测到百步地图：${baibu.ready ? '补丁已打过，将跳过' : '将自动打协作补丁（语音 + 真实公里数）'}`);
    } else {
      console.log('');
      console.log('--- 百步地图：协作补丁 ---');
      const code = await runPatch(['--target', baibuFile], {
        baseDir: SCRIPT_DIR,
        restoreHint: IS_SEA ? 'CoachAnnouncer-Setup.exe patch --restore' : 'node patch-baibu.mjs --restore',
      });
      if (code === 0) {
        console.log('✓ 百步协作补丁已就绪（语音 + 真实公里数）');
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
