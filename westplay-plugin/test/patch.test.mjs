// 补丁脚本自测：幂等、可回滚、锚点不唯一时拒绝写入。
// 用一个精简的假 player 骨架，锚点文本必须与真实 westplay-lane-voice.js 一字不差。
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../tools/patch-baibu.mjs', import.meta.url));

// 锚点取自百步 2.1.7 的 createVoicePlayer（clear() 多行、pump() 用 catch + finally）。
const FIXTURE = `const VOICE_VOLUMES = { high: 1 };

export function createVoicePlayer({ duck = () => {}, report = () => {} } = {}) {
  let pack = null, manifest = null, volume = VOICE_VOLUMES.high, queue = [], playing = false, restore = null, ducked = false;
  const STALE = { 0: 5000, 1: 8000 };

  const player = {
    clear() {
      queue = [];
      generation++;
      cancelClip?.();
      if (restore) { clearTimeout(restore); restore = null; }
      if (ducked) { ducked = false; duck(false); }
    },
    pump() {
      if (playing) return;
      const now = performance.now();
      queue = queue.filter(item => now - item.at < (STALE[item.priority] ?? 8000));
      const item = queue.shift();
      if (!item) {
        if (ducked && !restore) restore = setTimeout(() => { restore = null; if (!playing && !queue.length) { ducked = false; duck(false); } }, 450);
        return;
      }
      if (restore) { clearTimeout(restore); restore = null; }
      if (!ducked) { ducked = true; duck(true); }
      playing = true;
      player.play(item.clips).catch(error => report('[voice] ' + error.message)).finally(() => { playing = false; player.pump(); });
    },
  };
  return player;
}
`;

const hash = (text) => createHash('sha256').update(text).digest('hex');

const dir = await mkdtemp(path.join(tmpdir(), 'ca-patch-'));
const target = path.join(dir, 'westplay-lane-voice.js');
const backup = `${target}.ca-orig`;

try {
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.7' }), 'utf8');
  await writeFile(target, FIXTURE, 'utf8');

  const first = await run(process.execPath, [script, '--target', target]);
  assert.match(first.stdout, /将修改/, '第一次应报告将要修改');
  const patched = await readFile(target, 'utf8');
  assert.ok(patched.includes('ca-voice-lock v4'), '补丁标记应写入');
  assert.match(patched, /playing, queued: queue\.length/, 'v3 要单独写 playing：区分"真的在出声"和"队列里有被推迟的"');
  assert.match(patched, /setInterval\(shareVoice, CA_HEART_MS\)/, '要有心跳：只在状态变化时写，1.5 s 后信号就过期了');
  assert.match(patched, /globalThis\[CA_HEART_KEY\]/, '心跳必须是全局单例：播放器重建时清掉旧定时器，不能累积');
  assert.equal(
    (patched.match(/shareVoice\(\)/g) ?? []).length,
    5,
    '五处落状态：clear / 推后 / 队列空 / 起播 / 收口',
  );
  assert.match(patched, /caDeferred < CA_DEFER_MAX/, '推后逻辑应写入');
  assert.match(patched, /priority \?\? 0\) >= 2/, '只对 priority ≥ 2 的提示推后');
  assert.match(first.stdout, /2\.1\.7/, '指纹里应带上百步版本');

  await access(backup);
  assert.equal(hash(await readFile(backup, 'utf8')), hash(FIXTURE), '备份必须是原始字节');

  const second = await run(process.execPath, [script, '--target', target]);
  assert.match(second.stdout, /已打过/, '第二次应跳过');
  assert.equal(hash(await readFile(target, 'utf8')), hash(patched), '重复运行不能改动文件');

  const dry = await run(process.execPath, [script, '--target', target, '--dry']);
  assert.match(dry.stdout, /已打过/, '已打过时 dry 也跳过');

  await run(process.execPath, [script, '--target', target, '--restore']);
  assert.equal(hash(await readFile(target, 'utf8')), hash(FIXTURE), '还原到原始字节');

  // 锚点不唯一 → 拒绝写入，文件保持原样
  await writeFile(target, `${FIXTURE}\n${FIXTURE}`, 'utf8');
  let failed = null;
  try {
    await run(process.execPath, [script, '--target', target]);
  } catch (error) {
    failed = error;
  }
  assert.ok(failed, '锚点重名时必须失败');
  assert.equal(failed.code, 3, '退出码 3 表示锚点不唯一');
  assert.equal(hash(await readFile(target, 'utf8')), hash(`${FIXTURE}\n${FIXTURE}`), '失败时不得写入');

  // v2 → v3 升级：旧补丁还在文件里时，不能直接再插一段，要先从备份还原
  const v2 = patched.split('ca-voice-lock v4').join('ca-voice-lock v2');
  await writeFile(target, v2, 'utf8');
  const upgrade = await run(process.execPath, [script, '--target', target]);
  assert.match(upgrade.stdout, /检测到旧补丁/, '认出旧版本');
  const upgraded = await readFile(target, 'utf8');
  assert.ok(upgraded.includes('ca-voice-lock v4'), '升级到 v3');
  assert.ok(!upgraded.includes('ca-voice-lock v2'), '旧标记不能残留');
  assert.match(upgraded, /setInterval\(shareVoice, CA_HEART_MS\)/, '升级后要有心跳');
  assert.equal((upgraded.match(/shareVoice\(\)/g) ?? []).length, 5, '不能重复插入补丁块');

  // v1 的老文件也能一路升到 v4
  await writeFile(target, patched.split('ca-voice-lock v4').join('ca-voice-lock v1'), 'utf8');
  const fromV1 = await run(process.execPath, [script, '--target', target]);
  assert.match(fromV1.stdout, /检测到旧补丁（ca-voice-lock v1）/);
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v4'), 'v1 也能升到 v4');

  // v3 → v4 升级：已装 v3 的机器重跑补丁要升级到单例心跳
  await writeFile(target, patched.split('ca-voice-lock v4').join('ca-voice-lock v3'), 'utf8');
  const fromV3 = await run(process.execPath, [script, '--target', target]);
  assert.match(fromV3.stdout, /检测到旧补丁（ca-voice-lock v3）/, '认出 v3 旧补丁');
  const v4 = await readFile(target, 'utf8');
  assert.ok(v4.includes('ca-voice-lock v4') && !v4.includes('ca-voice-lock v3'), 'v3 升到 v4，旧标记不残留');
  assert.equal((v4.match(/shareVoice\(\)/g) ?? []).length, 5, 'v3 升级不能重复插入补丁块');

  // 百步升级覆盖补丁后重打：备份必须更新为新版本原文，否则 --restore 会还原成旧版本文件
  const stamp = path.join(dir, 'voice-bus-patch.json');
  const UPGRADED = FIXTURE.replace('const VOICE_VOLUMES', '// baibu 2.1.8\nconst VOICE_VOLUMES');
  await writeFile(target, UPGRADED, 'utf8');
  // 升级后文件已经没有补丁标记：--restore 不该拿旧备份覆盖它
  const restoreUnpatched = await run(process.execPath, [script, '--target', target, '--restore']);
  assert.match(restoreUnpatched.stdout, /没有补丁标记/, '未打补丁的目标不还原');
  assert.equal(hash(await readFile(target, 'utf8')), hash(UPGRADED), '未打补丁的新版本文件不能被旧备份覆盖');

  const repatch = await run(process.execPath, [script, '--target', target]);
  assert.match(repatch.stdout, /将修改/, '升级后应能重新打补丁');
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v4'), '重打后带新标记');
  assert.equal(hash(await readFile(backup, 'utf8')), hash(UPGRADED), '备份必须刷新为新版本原文');

  // --dry --restore 只报告，不改文件、不删指纹
  await run(process.execPath, [script, '--target', target, '--dry', '--restore']);
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v4'), 'dry restore 不能改动目标文件');
  await access(stamp);

  // 正常还原：回到升级后的原文，并清掉过期的补丁指纹
  await run(process.execPath, [script, '--target', target, '--restore']);
  assert.equal(hash(await readFile(target, 'utf8')), hash(UPGRADED), '还原到升级后的原文');
  let stampGone = false;
  try {
    await access(stamp);
  } catch {
    stampGone = true;
  }
  assert.ok(stampGone, '还原后应删除补丁指纹');

  // 指纹不一致（备份是升级前遗留的旧文件）→ 拒绝还原，避免把百步降级
  await run(process.execPath, [script, '--target', target]);
  await writeFile(backup, FIXTURE, 'utf8');
  let refused = null;
  try {
    await run(process.execPath, [script, '--target', target, '--restore']);
  } catch (error) {
    refused = error;
  }
  assert.ok(refused, '备份与指纹不一致时必须拒绝还原');
  assert.equal(refused.code, 4, '退出码 4 表示指纹不一致');
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v4'), '拒绝还原时目标文件保持不动');

  console.log('patch.test.mjs 全部通过');
} finally {
  await rm(dir, { recursive: true, force: true });
}
