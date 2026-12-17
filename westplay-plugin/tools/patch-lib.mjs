// @ts-check
/**
 * 百步地图「语音协作」补丁（协议 v1）。
 *
 * 为什么需要它：报站与导航打架的根因是两边都不知道对方在说话。宿主 api.audio.duck
 * 压不到百步自建的 WebAudio 图，所以只能握手。百步的 createVoicePlayer 里本来就有
 * `player.busy = playing || queue.length`——这是"张嘴/闭嘴"的事实，只是模块私有。
 * 本脚本把那个事实写到 localStorage，并加一段"报站说话时礼貌推后 600 ms（累计 ≤2 s）"，
 * 让两边真正互斥。
 *
 * 三条约束：
 *   - 幂等：文件里已有标记就跳过，重复运行不会叠加。
 *   - 可回滚：首次改动前留 .ca-orig，`--restore` 原样还原。
 *   - 不猜：所有替换点必须**唯一命中**，否则中止（说明百步改了这几行，需要人工看）。
 *
 * 用法：
 *   node patch-baibu.mjs --dry          只看会不会命中，不写文件
 *   node patch-baibu.mjs                打补丁
 *   node patch-baibu.mjs --restore      还原
 *   node patch-baibu.mjs --target <file> 指定文件（测试用）
 *
 * 标记：ca-voice-lock v4（v1–v3 旧补丁会被识别并从 .ca-orig 还原后升级）。
 */

import { readFile, writeFile, copyFile, mkdir, access, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_TARGET = 'D:/rj/WestPlay/ui/plugins/baibu/westplay-lane-voice.js';
const MARK = 'ca-voice-lock v4';
/** 旧版标记：检测到就用 .ca-orig 还原后重打，避免重复插入。 */
const OLD_MARKS = ['ca-voice-lock v1', 'ca-voice-lock v2', 'ca-voice-lock v3'];
const VOICE_FILE = 'westplay-lane-voice.js';

/** @param {string} text */
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** 找出所有命中的下标，用来确保替换点唯一。 */
function hits(source, needle) {
  const out = [];
  let at = source.indexOf(needle);
  while (at !== -1) {
    out.push(at);
    at = source.indexOf(needle, at + 1);
  }
  return out;
}

/**
 * 补丁块：插在 createVoicePlayer 的变量声明之后。
 * 不改任何既有逻辑，只新增 shareVoice / coachLeft 两个函数和三个常量。
 */
const BLOCK = `  /* ${MARK} — 与「客运报站」(coachannouncer) 握手，只写状态，不改播放逻辑。 */
  const CA_BUSY_KEY = 'wp-voice-busy', CA_UNTIL_KEY = 'wp-coach-until', CA_PROTO = 1;
  const CA_DEFER_STEP = 600, CA_DEFER_MAX = 2000, CA_HEART_MS = 1000;
  let caDeferTimer = null, caDeferred = 0;
  // 告诉别的插件"我现在真的在说话"。
  // busy = 在播 或 队列里有待播（连续两句之间队列通常非空，所以不会闪一下 false 让别人插进来）。
  // playing 单独给：它才是"真的在出声"——报站等它说完要暂停自己，被我们推迟的提示不算。
  const shareVoice = () => {
    try {
      localStorage.setItem(CA_BUSY_KEY, JSON.stringify({ v: CA_PROTO, at: Date.now(), playing, queued: queue.length, busy: playing || queue.length > 0 }));
    } catch {}
  };
  // 报站正在说话还剩多少毫秒（协议版本不符或没写就按 0 处理）。
  const coachLeft = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(CA_UNTIL_KEY) ?? 'null');
      if (!saved || saved.v !== CA_PROTO) return 0;
      const until = Number(saved.until) || 0;
      return until > Date.now() ? until - Date.now() : 0;
    } catch { return 0; }
  };
  // 心跳：只在状态变化时写，两句之间信号会在 1.5 s 后过期，对面就"退回预测"（实机 19:36 日志）。
  // 每秒续一次，让对面随时看得到当前状态。
  // 全页面只保留一个心跳定时器：播放器若被重建，旧实例的定时器先清掉，避免累积。
  const CA_HEART_KEY = '__coachannouncer_voice_heart__';
  if (globalThis[CA_HEART_KEY]) clearInterval(globalThis[CA_HEART_KEY]);
  globalThis[CA_HEART_KEY] = setInterval(shareVoice, CA_HEART_MS);
  /* ${MARK} end */
`;

/**
 * @typedef {{name: string, find: string, replace: string}} Patch
 * @type {Patch[]}
 */
// 锚点按百步 2.1.7 的 createVoicePlayer 重写后的源码校过（原 2.1.6 的 clear() 单行、pump() 无 catch）。
// v4：心跳定时器全页面单例（globalThis 槽位），播放器重建不累积。
const PATCHES = [
  {
    name: '插入协作块',
    find: `  let pack = null, manifest = null, volume = VOICE_VOLUMES.high, queue = [], playing = false, restore = null, ducked = false;\n`,
    replace: `  let pack = null, manifest = null, volume = VOICE_VOLUMES.high, queue = [], playing = false, restore = null, ducked = false;\n${BLOCK}`,
  },
  {
    name: 'clear() 落一次空闲',
    find:
      `    clear() {\n` +
      `      queue = [];\n` +
      `      generation++;\n` +
      `      cancelClip?.();\n` +
      `      if (restore) { clearTimeout(restore); restore = null; }\n` +
      `      if (ducked) { ducked = false; duck(false); }\n` +
      `    },\n`,
    replace:
      `    clear() {\n` +
      `      queue = [];\n` +
      `      generation++;\n` +
      `      cancelClip?.();\n` +
      `      if (restore) { clearTimeout(restore); restore = null; }\n` +
      `      if (ducked) { ducked = false; duck(false); }\n` +
      `      caDeferred = 0;\n` +
      `      shareVoice();\n` +
      `    },\n`,
  },
  {
    name: 'pump() 礼貌推后',
    find: `      queue = queue.filter(item => now - item.at < (STALE[item.priority] ?? 8000));\n      const item = queue.shift();\n`,
    replace:
      `      queue = queue.filter(item => now - item.at < (STALE[item.priority] ?? 8000));\n` +
      `      // 报站正在说话：除了转向/导航指令（priority 0/1），推后 600 ms 再说，累计最多 2 s。\n` +
      `      // 转向指令永不推后——导航不能迟到，宁可报站被盖住。\n` +
      `      if (queue.length && (queue[0].priority ?? 0) >= 2 && caDeferred < CA_DEFER_MAX) {\n` +
      `        if (coachLeft() > 0) {\n` +
      `          caDeferred += CA_DEFER_STEP;\n` +
      `          shareVoice();\n` +
      `          if (!caDeferTimer) caDeferTimer = setTimeout(() => { caDeferTimer = null; player.pump(); }, CA_DEFER_STEP);\n` +
      `          return;\n` +
      `        }\n` +
      `      }\n` +
      `      caDeferred = 0;\n` +
      `      const item = queue.shift();\n`,
  },
  {
    name: 'pump() 队列空时落空闲',
    find: `      if (!item) {\n        if (ducked && !restore) restore = setTimeout(`,
    replace: `      if (!item) {\n        caDeferred = 0;\n        shareVoice();\n        if (ducked && !restore) restore = setTimeout(`,
  },
  {
    name: 'pump() 起播/收口各落一次',
    find: `      playing = true;\n      player.play(item.clips).catch(error => report('[voice] ' + error.message)).finally(() => { playing = false; player.pump(); });\n`,
    replace:
      `      playing = true;\n` +
      `      shareVoice();\n` +
      `      player.play(item.clips).catch(error => report('[voice] ' + error.message)).finally(() => { playing = false; shareVoice(); player.pump(); });\n`,
  },
];

/** @param {string} file */
async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** 百步插件目录里的 plugin.json 版本，用来做升级指纹。 */
async function readBaibuVersion(dir) {
  try {
    const saved = JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8'));
    return typeof saved?.version === 'string' ? saved.version : null;
  } catch {
    return null;
  }
}

/**
 * 运行补丁逻辑（安装器 exe 与 patch-baibu.mjs 共用）。
 * 不调用 process.exit：返回退出码（0 成功 / 2 目标或备份缺失 / 3 锚点不唯一 / 4 指纹不一致）。
 * @param {string[]} argv
 * @param {{baseDir?: string, restoreHint?: string}} [options]
 */
export async function runPatch(argv = process.argv.slice(2), options = {}) {
  const baseDir = options.baseDir ?? process.cwd();
  const restoreHint = options.restoreHint ?? 'node patch-baibu.mjs --restore';
  const dry = argv.includes('--dry');
  const restore = argv.includes('--restore');
  const targetArg = argv.indexOf('--target');
  /** 插件被复制到 <WestPlay>/ui/plugins/coachannouncer 后，百步就是同级目录。 */
  const siblingTarget = path.resolve(baseDir, '../../baibu', 'westplay-lane-voice.js');
  const fallback = (await exists(siblingTarget)) ? siblingTarget : DEFAULT_TARGET;
  const target = targetArg >= 0 ? path.resolve(argv[targetArg + 1]) : fallback;
  const dir = path.dirname(target);
  const backup = `${target}.ca-orig`;
  const stamp = path.join((await exists(path.join(dir, '.install'))) ? path.join(dir, '.install') : dir, 'voice-bus-patch.json');

  if (!(await exists(target))) {
    console.error(`找不到目标文件：${target}`);
    if (targetArg < 0) {
      console.error('如果这台机器没有安装百步地图，就不需要打这个补丁；报站插件可以独立运行。');
      console.error('百步装在别处时用 --target 指定 westplay-lane-voice.js 的完整路径。');
    }
    return 2;
  }

  const version = await readBaibuVersion(dir);

  if (restore) {
    if (!(await exists(backup))) {
      console.error(`没有备份可还原：${backup}`);
      return 2;
    }
    const current = await readFile(target, 'utf8');
    const marked = current.includes(MARK) || OLD_MARKS.some((mark) => current.includes(mark));
    if (!marked) {
      console.log(
        `${dry ? '[dry] ' : ''}目标文件没有补丁标记（可能百步升级已覆盖补丁），无需还原：${target}`,
      );
      return 0;
    }
    // 备份必须与上次打补丁记录的"原文"一致；不一致说明它是百步升级前遗留的旧备份，
    // 还原会把新版本百步换成旧版本文件——拒绝还原，避免静默降级。
    let recorded = null;
    try {
      if (await exists(stamp)) recorded = JSON.parse(await readFile(stamp, 'utf8'));
    } catch {
      recorded = null;
    }
    if (recorded && typeof recorded.before === 'string') {
      const backupText = await readFile(backup, 'utf8');
      if (sha256(backupText) !== recorded.before) {
        console.error('备份与补丁指纹不一致（备份可能来自旧版本百步），拒绝还原以免降级。');
        console.error(`  备份：${backup}`);
        console.error(`  指纹：${stamp}`);
        console.error('处置：用百步安装器重装该插件，或对当前原文重新打补丁。');
        return 4;
      }
    }
    if (dry) {
      console.log(`[dry] 将从备份还原：${target} ← ${backup}`);
      return 0;
    }
    await copyFile(backup, target);
    try {
      await unlink(stamp);
    } catch {
      /* 指纹文件本来就不存在 */
    }
    console.log(`已还原：${target}`);
    console.log(`来源：${backup}`);
    return 0;
  }

  const onDisk = await readFile(target, 'utf8');
  const eol = onDisk.includes('\r\n') ? '\r\n' : '\n';
  /** 让 needle 的换行与文件一致。 @param {string} text */
  const fit = (text) => (eol === '\n' ? text : text.split('\n').join(eol));

  if (onDisk.includes(MARK)) {
    console.log(`已打过（${MARK}），跳过。目标：${target}`);
    console.log(`百步版本：${version ?? '未知'}`);
    return 0;
  }

  // 旧版补丁：锚点仍在，直接打会重复插入一段。用 .ca-orig 还原到官方原文后重打。
  let original = onDisk;
  const oldMark = OLD_MARKS.find((mark) => onDisk.includes(mark));
  if (oldMark) {
    if (!(await exists(backup))) {
      console.error(`检测到旧补丁（${oldMark}），但没有备份可以还原：${backup}`);
      console.error('请用百步安装器重装该插件，或手工删除文件里的旧补丁段。');
      return 4;
    }
    original = await readFile(backup, 'utf8');
    console.log(`检测到旧补丁（${oldMark}），先从备份还原再打新版`);
  }

  let patched = original;
  const report = [];
  for (const patch of PATCHES) {
    const found = hits(patched, fit(patch.find));
    if (found.length !== 1) {
      console.error(`替换点「${patch.name}」命中 ${found.length} 处（要求恰好 1 处）。`);
      console.error('百步可能已经改过这几行，补丁没有写入任何内容。请人工核对：');
      console.error(patch.find);
      return 3;
    }
    patched = patched.replace(fit(patch.find), fit(patch.replace));
    report.push(`  ✓ ${patch.name}`);
  }

  console.log(`${dry ? '[dry] 将修改' : '将修改'}：${target}`);
  console.log(`百步版本：${version ?? '未知'}`);
  console.log(report.join('\n'));
  console.log(`  SHA-256 ${sha256(original).slice(0, 16)} → ${sha256(patched).slice(0, 16)}`);

  if (dry) {
    console.log('\n[dry] 未写入任何文件。');
    return 0;
  }

  if (oldMark) {
    // 旧补丁文件：original 刚从备份还原，备份本身就是这次要保留的原文。
    console.log(`备份已存在，保留：${backup}`);
  } else {
    // 无补丁原文（首次打，或百步升级后打新版）：备份必须与当前原文同步，
    // 否则百步升级后 --restore 会把旧版本文件写回去。
    const previous = (await exists(backup)) ? await readFile(backup, 'utf8') : null;
    if (previous === null) {
      await copyFile(target, backup);
      console.log(`原始文件已备份：${backup}`);
    } else if (previous !== original) {
      await copyFile(target, backup);
      console.log(`备份已更新为当前原文：${backup}`);
    } else {
      console.log(`备份已存在且与原文一致，保留：${backup}`);
    }
  }

  await writeFile(target, patched, 'utf8');
  await mkdir(path.dirname(stamp), { recursive: true });
  await writeFile(
    stamp,
    `${JSON.stringify(
      {
        protocol: 1,
        mark: MARK,
        baibuVersion: version,
        file: path.basename(target),
        before: sha256(original),
        after: sha256(patched),
        at: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(`指纹已记录：${stamp}`);
  console.log('\n完成。彻底退出 westplay.exe 再重新打开，补丁才会生效。');
  console.log(`回滚：${restoreHint}`);
  return 0;
}

