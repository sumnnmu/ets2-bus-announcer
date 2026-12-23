// 补丁脚本自测：幂等、可回滚、锚点不唯一时拒绝写入。
// 用一个精简的假 player 骨架，锚点文本必须与真实 westplay-lane-voice.js 一字不差。
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, mkdir, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { PATCH_FILES, TESTED_BAIBU_VERSIONS } from '../tools/patch-lib.mjs';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../tools/patch-baibu.mjs', import.meta.url));

// 锚点取自百步 2.1.8 的 createVoicePlayer（clear() 走 removeWaiting/cancelActive、pump() 用 expiresAt/activeItem）。
const FIXTURE = `const VOICE_VOLUMES = { high: 1 };

export function createVoicePlayer({ duck = () => {}, report = () => {} } = {}) {
  let pack = null, manifest = null, volume = VOICE_VOLUMES.high, queue = [], playing = false, restore = null, ducked = false;
  let generation = 0, cancelClip = null, activeItem = null;
  const STALE = { 0: 5000, 1: 8000 };
  const expiresAt = item => item.at + (STALE[item.priority] ?? 8000);
  function cancelActive() {
    generation++;
    activeItem?.discard?.();
    activeItem = null;
    cancelClip?.();
  }
  function removeWaiting(test) {
    queue = queue.filter(item => {
      if (!test(item)) return true;
      item.discard?.();
      return false;
    });
  }
  const player = {
    clear() {
      removeWaiting(() => true);
      cancelActive();
      if (restore) { clearTimeout(restore); restore = null; }
      if (ducked) { ducked = false; duck(false); }
    },
    pump() {
      if (playing) return;
      const now = performance.now();
      removeWaiting(item => now >= expiresAt(item) || item.valid && !item.valid());
      const item = queue.shift();
      if (!item) {
        if (ducked && !restore) restore = setTimeout(() => { restore = null; if (!playing && !queue.length) { ducked = false; duck(false); } }, 450);
        return;
      }
      if (restore) { clearTimeout(restore); restore = null; }
      if (!ducked) { ducked = true; duck(true); }
      playing = true;
      activeItem = item;
      const clips = item.refresh ? item.refresh() : item.clips;
      item.started?.(now);
      player.play(clips, generation, item).catch(error => {
        if (activeItem === item && (item.kind === 'lane' || item.kind === 'turn' || item.blocking)) item.discard?.(performance.now());
        report('[voice] ' + error.message);
      }).finally(() => {
        activeItem = null;
        playing = false;
        player.pump();
      });
    },
    async play() {},
  };
  return player;
}

const VOICE_TIMING = { far: 40, near: 14, now: 4, continueAfter: 90, defaultScale: 5 };
const spokenDistance = gps => gps >= 40 && gps < 20500 ? 'd' + Math.round(gps) : null;
const longDistance = gps => gps >= 20500 ? null : spokenDistance(gps);
const stepAction = step => step?.kind === 'arrive' ? 'arrive' : step?.maneuver?.turn ?? null;
const stepIdentity = step => step?.kind === 'arrive' ? 'arrive'
  : step?.maneuver ? \`\${step.maneuver.node}:\${stepAction(step)}\` : null;
function aheadDistance(item, scale) {
  if ('shown' in item) return Number.isFinite(item.shown) ? item.shown : null;
  const measured = item.scale ?? scale;
  return Number.isFinite(measured) && measured > 0.8 && measured < 40 ? item.metres * measured : null;
}

export function createVoiceGuide() {
  let stepKey = null, spoken = new Set(), latest = null;
  const say = () => true;
  return {
    steps(input, now, push) {
      const action = stepAction(input.step);
      if (!action || !(input.gps > 0)) return;
      const key = stepIdentity(input.step);
      const currentStep = () => latest.gps > 0 && stepIdentity(latest.step) === key;
      const metres = Number.isFinite(input.stepMetres) ? Math.max(0, input.stepMetres) : input.gps / (input.scale || VOICE_TIMING.defaultScale);
      const seconds = metres / Math.max(input.speed ?? 0, 4);
      if (key !== stepKey) {
        if (stepKey !== null && !input.brief && seconds > VOICE_TIMING.continueAfter) {
          const far = longDistance(input.gps);
          push('turn', [far ? \`go.\${far}\` : 'continue']);
        }
        stepKey = key;
      }
      const distance = spokenDistance(input.gps);
      const then = stepAction(input.then);
      if (action === 'arrive') {
        if (input.gps < 60) { spoken.add(\`\${key}:near\`); say('arrived', ['arrived']); return; }
        return;
      }
      return distance;
    },
    places(input, now, push) {
      latest = input;
      const speed = Math.max(input.speed ?? 0, 4);
      for (const place of input.places ?? []) {
        const seconds = place.metres / speed;
        const early = place.kind === 'toll' && input.tollLanes;
        const shown = aheadDistance(place, input.scale), distance = spokenDistance(shown);
        if (early && !distance && seconds >= 8 && shown >= 40) continue;
        const current = () => latest.places?.find(p => p.key === place.key);
        const clips = d => [...(d ? [\`ahead.\${d}\`] : []), \`place.\${place.kind}\`];
        push('place', clips(distance), {
          valid: () => latest.routeId === input.routeId && !!current(),
          refresh: () => clips(spokenDistance(aheadDistance(current(), latest.scale))),
        });
        return;
      }
      return null;
    },
  };
}
`;

const hash = (text) => createHash('sha256').update(text).digest('hex');

const dir = await mkdtemp(path.join(tmpdir(), 'ca-patch-'));
const target = path.join(dir, 'westplay-lane-voice.js');
const backup = `${target}.ca-orig`;

try {
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.8' }), 'utf8');
  await writeFile(target, FIXTURE, 'utf8');

  const first = await run(process.execPath, [script, '--target', target]);
  assert.match(first.stdout, /将修改/, '第一次应报告将要修改');
  const patched = await readFile(target, 'utf8');
  assert.ok(patched.includes('ca-voice-lock v6'), '补丁标记应写入');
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
  assert.match(patched, /const far = longDistance\(metres\)/, '语音长路提示改用真实米数');
  assert.match(patched, /const distance = spokenDistance\(metres\)/, '语音转向提示改用真实米数');
  assert.match(patched, /if \(metres < 60\)/, '到达提示阈值改用真实米数');
  assert.match(patched, /spokenDistance\(place\.metres\)/, '语音地点播报改用真实米数');
  assert.match(patched, /place\.metres >= 40/, '收费站提前提示阈值改用真实米数');
  assert.match(first.stdout, /2\.1\.8/, '指纹里应带上百步版本');

  const voiceMod = await import(`${pathToFileURL(target).href}?t=${Date.now()}`);
  const voiceGuide = voiceMod.createVoiceGuide();
  assert.equal(
    voiceGuide.steps({ gps: 1900, realGps: 100, step: { kind: 'turn', maneuver: { node: 2, turn: 'right' } }, speed: 15, scale: 19 }, 0, () => {}),
    'd100',
    '语音转向提示应说真实 100 米，而不是游戏 1900 米',
  );
  let pushed = null;
  voiceGuide.places({ routeId: 'r1', speed: 15, scale: 19, places: [{ key: 's', kind: 'service', metres: 1200, fast: true }] }, 0, (kind, clips) => {
    pushed = { kind, clips };
  });
  assert.deepEqual(pushed, { kind: 'place', clips: ['ahead.d1200', 'place.service'] }, '语音地点播报应说真实 1200 米，不再乘 GPS 比例');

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
  const v2 = patched.split('ca-voice-lock v6').join('ca-voice-lock v2');
  await writeFile(target, v2, 'utf8');
  const upgrade = await run(process.execPath, [script, '--target', target]);
  assert.match(upgrade.stdout, /检测到旧补丁/, '认出旧版本');
  const upgraded = await readFile(target, 'utf8');
  assert.ok(upgraded.includes('ca-voice-lock v6'), '升级到 v3');
  assert.ok(!upgraded.includes('ca-voice-lock v2'), '旧标记不能残留');
  assert.match(upgraded, /setInterval\(shareVoice, CA_HEART_MS\)/, '升级后要有心跳');
  assert.equal((upgraded.match(/shareVoice\(\)/g) ?? []).length, 5, '不能重复插入补丁块');

  // v1 的老文件也能一路升到 v4
  await writeFile(target, patched.split('ca-voice-lock v6').join('ca-voice-lock v1'), 'utf8');
  const fromV1 = await run(process.execPath, [script, '--target', target]);
  assert.match(fromV1.stdout, /检测到旧补丁（ca-voice-lock v1）/);
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v6'), 'v1 也能升到 v4');

  // v3 → v4 升级：已装 v3 的机器重跑补丁要升级到单例心跳
  await writeFile(target, patched.split('ca-voice-lock v6').join('ca-voice-lock v3'), 'utf8');
  const fromV3 = await run(process.execPath, [script, '--target', target]);
  assert.match(fromV3.stdout, /检测到旧补丁（ca-voice-lock v3）/, '认出 v3 旧补丁');
  const v4 = await readFile(target, 'utf8');
  assert.ok(v4.includes('ca-voice-lock v6') && !v4.includes('ca-voice-lock v3'), 'v3 升到 v4，旧标记不残留');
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
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v6'), '重打后带新标记');
  assert.equal(hash(await readFile(backup, 'utf8')), hash(UPGRADED), '备份必须刷新为新版本原文');

  // --dry --restore 只报告，不改文件、不删指纹
  await run(process.execPath, [script, '--target', target, '--dry', '--restore']);
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v6'), 'dry restore 不能改动目标文件');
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
  assert.ok((await readFile(target, 'utf8')).includes('ca-voice-lock v6'), '拒绝还原时目标文件保持不动');

  // 百步版本变化（指纹记录 2.1.8 → 当前 2.1.9）：文件仍带旧标记也要先从备份还原再重打，
  // 并刷新指纹版本；新版本不在锚点快照列表里时提示"未经快照测试"。
  assert.ok(TESTED_BAIBU_VERSIONS.includes('2.1.8'), '锚点快照列表应包含测试样本对应的百步版本');
  // 上一步故意把备份换成了旧文件：先恢复成与当前指纹一致的官方原文（UPGRADED）。
  await writeFile(backup, UPGRADED, 'utf8');
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.9' }), 'utf8');
  const versionBump = await run(process.execPath, [script, '--target', target]);
  assert.match(versionBump.stdout, /检测到百步版本变化（指纹 2\.1\.8 → 当前 2\.1\.9）/, '版本变化应自动还原后重打');
  assert.match(versionBump.stdout, /未经锚点快照测试/, '未快照过的百步版本要给出提示');
  const bumped = await readFile(target, 'utf8');
  assert.equal((bumped.match(/shareVoice\(\)/g) ?? []).length, 5, '版本变化重打不能重复插入补丁块');
  assert.ok(bumped.includes('ca-voice-lock v6'), '版本变化重打后仍带当前标记');
  assert.equal(hash(await readFile(backup, 'utf8')), hash(UPGRADED), '版本变化重打后备份仍是官方原文');
  assert.equal(JSON.parse(await readFile(stamp, 'utf8')).baibuVersion, '2.1.9', '指纹应刷新为当前百步版本');
  const afterBump = await run(process.execPath, [script, '--target', target]);
  assert.match(afterBump.stdout, /已打过/, '版本一致后再次运行应跳过');
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.8' }), 'utf8');

  // 版本变化但备份丢了：拒绝重打（退出码 4），不覆盖目标文件
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.2.0' }), 'utf8');
  await rm(backup, { force: true });
  const beforeMissing = await readFile(target, 'utf8');
  let missingBackup = null;
  try {
    await run(process.execPath, [script, '--target', target]);
  } catch (error) {
    missingBackup = error;
  }
  assert.ok(missingBackup, '版本变化且没有备份时必须失败');
  assert.equal(missingBackup.code, 4, '退出码 4 表示无法安全还原');
  assert.equal(hash(await readFile(target, 'utf8')), hash(beforeMissing), '失败时不得改动目标文件');
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.8' }), 'utf8');

  console.log('patch.test.mjs 全部通过');
} finally {
  await rm(dir, { recursive: true, force: true });
}

// ---- 真实公里数 HUD 补丁：百步 entry.js + baibu-cluster.js ----
// 锚点取自百步 2.1.8 的 WpLaneHud trip/转向选择器与 wpClusterFeed。
const HUD_FIXTURE = `export default async function activate(api) {
const wpPaused = state => (state.telemetry?.paused ?? false) && !state.menuGone || !state.gameShown;
const wpPluginBuild = true;
let wpRouteToll = null, wpRouteStops = null, wpLaneSource = null;
const wpVoice = { current: () => true, scale: 19 };
const wpVoiceSeen = { live: true };

function wpSameRoute(shown, route) { return !!shown && (shown.route === route || shown.id === route?.id); }
const wpH = (type, props, ...children) => ({ type, props, children });
function wpLaneMeasure(text) {
  const match = /^([\\d.,]+)\\s*(.*)$/.exec(text ?? '');
  if (!match) return [text ?? '', ''];
  return [match[1], { m: '米', km: '公里' }[match[2]] ?? match[2]];
}
const wpMeters = metres => metres < 100 ? String(Math.max(10, Math.round(metres / 10) * 10)) + ' 米'
  : metres < 1000 ? String(Math.round(metres / 50) * 50) + ' 米' : (metres / 1000).toFixed(1) + ' 公里';

function hudTrip(state, telemetry, clock, text) {
    const minutes = telemetry.navigationTime / 60;
    const total = Math.max(state.route?.distances?.[0] ?? 0, telemetry.navigationDistance);
    return [api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift) + minutes), clock),
      api.ui.format.formatTripTime(minutes, text).replace(/\\s+/g, ''), api.ui.format.formatTripDistance(telemetry.navigationDistance, text.decimal, state.mph),
      Math.round((1 - telemetry.navigationDistance / total) * 200) / 200];
}
function hudTurn(api) {
  const instruction = '直行';
  const lanes = null, guide = null, dashboard = false;
  const { step, distance } = api.navigation.useGuidance();
  const [value, unit] = wpLaneMeasure(distance);
  const junctionCard = dashboard ? null : wpH(WpJunctionCard, { step, distance, laneView: !!lanes, lanes: guide?.lanes ?? null });
    wpH('section', { className: 'wp-hud-turn', 'aria-label': step ? \`\${distance} \${instruction}\` : '车道级巡航' },
    value, unit);
  return { value, unit, junctionCard };
}
function WpJunctionCard(step) {
  const maneuver = step?.kind === 'turn' ? step.maneuver : null;
  // Metres to the junction, as the game counts them (the guidance's own \`distance\` is text), in 5 m steps.
  const metres = api.state.live(state => maneuver && state.route?.distances ? Math.round(Math.max(0, (state.telemetry?.navigationDistance ?? 0) - (state.route.distances[maneuver.node] ?? 0)) / 5) * 5 : null);
  return metres;
}
function wpTollNow(info) {
  if (!wpPluginBuild) return null;
  const toll = info?.toll;
  if (toll?.booths?.length) {
    const scale = wpVoice && !wpVoice.current() ? null : toll.scale ?? wpVoice?.scale;
    return { metres: Number.isFinite(scale) && scale > 0.8 && scale < 40 ? toll.along * scale : null, toll };
  }
  const early = wpRouteToll;
  if (!early || performance.now() - early.at > 1500 || early.metres / Math.max(early.speed, 4) > 90 || !wpVoice?.current()) return null;
  return { metres: early.scale ? early.metres * early.scale : null, toll: null };
}
function wpRouteStopsNow(hideToll) {
  const stops = wpRouteStops;
  if (!wpPluginBuild || !stops || performance.now() - stops.at > 2000) return [];
  const scale = stops.scale, out = [];
  if (stops.toll && !hideToll) out.push({ ...stops.toll, shown: scale ? stops.toll.metres * scale : null });
  if (stops.rest) out.push({ ...stops.rest, routeId:stops.routeId, shown: scale ? stops.rest.metres * scale : null });
  return out;
}
function WpLaneAdvice({ advice }) {
  const side = advice.side < 0 ? '左' : '右', lanes = advice.lanes > 1 ? ' ' + advice.lanes + ' 条' : '';
  if (advice.kind === 'keep') return { main: '前方靠' + side, sub: advice.distance != null && !advice.soon ? wpMeters(advice.distance) : \`走\${advice.outer ? '最' : ''}\${side}侧车道\` };
  if (advice.drop && !advice.against) {
    const [main, sub] = advice.eager ? ['向' + side + '并线', '车道即将结束']
      : [\`向\${side}并线\`, advice.distance != null && !advice.soon ? wpMeters(advice.distance) : advice.late ? '请尽快' : null];
    return { main, sub };
  }
  const [main, sub] = advice.against ? ['推荐车道在' + side + '侧', '请确认转向灯']
    : advice.eager ? ['向' + side + '变道' + lanes, '驶回推荐车道']
    : [\`前方向\${side}变道\${lanes}\`, advice.distance != null && !advice.soon ? wpMeters(advice.distance) : advice.late ? '请尽快' : null];
  return { main, sub };
}
function wpClusterFeed({ state, telemetry, next, road, fresh = false, change = null }) {
  const hasRoute = state.route !== null && (telemetry.navigationDistance ?? 0) > 0;
  let arriveAt = null;
  try { if (hasRoute && (telemetry.navigationTime ?? 0) > 0) arriveAt = api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift ?? 0) + telemetry.navigationTime / 60)); } catch {}
  const maneuver = next?.step?.kind === 'turn' ? next.step.maneuver : null;
  const arrive = next?.step?.kind === 'arrive';
  const plate = null;
  const feed = {
    v: 2,
    restStop: hasRoute && wpRouteStops?.rest && wpRouteStops.routeId===(state.route?.id??'route') && performance.now()-wpRouteStops.at<2000
      ? {kind:wpRouteStops.rest.kind,metres:wpRouteStops.scale > 0 ? Math.round(wpRouteStops.rest.metres*wpRouteStops.scale) : null} : null,
    route: hasRoute,
    turn: arrive ? 'arrive' : maneuver?.turn ?? null,
    distance: Math.round(next?.distance ?? 0),
    towards: plate && /^\\d+$/.test(plate) ? \`\${plate} 号公路\` : plate,
    change: change ? { side: change.side, lanes: change.lanes, distance: Math.round(change.distance ?? 0) } : null,
    advice: fresh && wpVoiceSeen.live ? { change: change ? { kind: change.kind, side: change.side, lanes: change.lanes, distance: change.distance ?? null,
      soon: !!change.soon, late: !!change.late, eager: !!change.eager, against: !!change.against } : null } : null,
    left: (telemetry.navigationDistance ?? 0) > 0 ? Math.round(telemetry.navigationDistance) : null,
    minutes: (telemetry.navigationTime ?? 0) > 0 ? Math.round(telemetry.navigationTime / 60) : null,
  };
  return { arrive: arriveAt, feed };
}
function WpTripAlert({ alert, text = { decimal: '.', arrival: '' } }) {
  const mph = false, fuel = alert.kind === 'fuel';
  const detail = fuel ? \`续航约 \${api.ui.format.formatTripDistance(alert.range * 1000, text.decimal, mph)}\`
    : '';
  return detail;
}
function voiceTickForTest(state, telemetry, route, nav, id, guide) {
    const next = id !== null ? api.navigation.guidanceOf(route.distances, route.maneuvers, state.routeNext, nav) : null;
    const sourceReady = !wpPluginBuild || !!wpLaneSource?.compatible;
    const scale = 19, paused = false, road = {}, settings = { brief: false }, routeKey = id;
    const items = guide.update({
      routeId: routeKey, step: next?.step ?? null, then: next?.then ?? null, gps: next?.distance ?? 0,
      speed: Math.abs(telemetry?.speed ?? 0), scale,
      brief: settings.brief, navKm: nav / 1000, ...road,
    }, 0);
    return { items, sourceReady };
}
return { hudTrip, hudTurn, realTrip: caRealTrip, feedTrip: wpClusterFeed, junctionMetres: WpJunctionCard, tollNow: wpTollNow,
  routeStopsNow: wpRouteStopsNow, advice: WpLaneAdvice, realKm: caHudRealKm, tripAlert: WpTripAlert, voiceTick: voiceTickForTest,
  setToll: value => { wpRouteToll = value; }, setStops: value => { wpRouteStops = value; } };
}
`;

// 锚点取自百步 2.1.8 的 baibu-cluster.js 行程/转向显示。
const CLUSTER_FIXTURE = `const measure = metres => {
  if (!(metres > 0)) return ['', ''];
  if (metres >= 1000) return [(metres / 1000).toFixed(metres >= 10000 ? 0 : 1), '公里'];
  return [String(Math.max(10, Math.round(metres / 10) * 10)), '米'];
};
export function tripText(feed) {
  if (!feed?.route) return '';
  const parts = [];
  if (feed.arrive) parts.push(\`\${feed.arrive} 到达\`);
  const minutes = feed.minutes;
  if (minutes > 0) parts.push(minutes >= 60 ? \`\${Math.floor(minutes / 60)} 小时\${minutes % 60 ? \` \${minutes % 60} 分\` : ''}\` : \`\${minutes} 分钟\`);
  if (feed.left > 0) parts.push(measure(feed.left).join(' '));
  return parts.join('  ');
}
// Arrival in two lines: [the time it arrives, how long and how far].
export function tripParts(feed) {
  if (!feed?.route) return ['', ''];
  const minutes = feed.minutes, rest = [];
  if (minutes > 0) rest.push(minutes >= 60 ? \`\${Math.floor(minutes / 60)} 小时\${minutes % 60 ? \` \${minutes % 60} 分\` : ''}\` : \`\${minutes} 分钟\`);
  if (feed.left > 0) rest.push(measure(feed.left).join(' '));
  return [feed.arrive ? \`\${feed.arrive} 到达\` : '', rest.join(' · ')];
}
export function turnCard(guide, feed) {
      const [value, unit] = guide.turn === 'arrive' && guide.distance < 15 ? ['', ''] : measure(guide.distance);
  return value ? \`\${value} \${unit}\` : '即将';
}
export function adviceNowForTest(feed, info) {
    const route = true;
    const cabAdvice = feed?.advice ?? null;
    const adviceNow = !route && feed?.v === 3 ? null : cabAdvice ? cabAdvice.change : info?.change;
    return adviceNow;
}
export function junctionPlan(feed, guide, hasRoute = true) {
    const planOn = false, junctionKind = '3d', turnKind = guide?.turn, tick = 0;
    let junctionHeld = null;
    const metres = Math.round((guide?.distance ?? 0) / 5) * 5;
    let junctionWant = hasRoute && !planOn && junctionKind && feed?.junction?.node && metres > 0 && metres <= (junctionKind === '3d' ? 800 : 320)
      ? { kind: junctionKind, node: feed.junction.node, key: feed.junction.key + ':' + junctionKind, turn: turnKind, distance: metres } : null;
    if (junctionWant) junctionHeld = { want: junctionWant, until: 0 };
    else if (junctionHeld && !junctionHeld.until) junctionHeld = junctionHeld.want.distance < 60 ? { ...junctionHeld, until: tick + 3500 } : null;
    return junctionWant;
}
export function barsForTest(cluster, feed, mph, text) {
    const odo = {}, fuelValue = {};
    text(odo, Number.isFinite(cluster.odo) ? \`\${Math.round(mph ? cluster.odo / 1.609344 : cluster.odo).toLocaleString('zh-CN')} \${mph ? 'mi' : 'km'}\` : '');
    text(fuelValue, Number.isFinite(cluster.range) ? \`\${Math.round(mph ? cluster.range / 1.609344 : cluster.range)} \${mph ? 'mi' : 'km'}\` : '');
    return [odo.v, fuelValue.v];
}
`;

const LANES_FIXTURE = `const tellsChange = plan => !!plan && (!!plan.wrong || !!plan.change && !(plan.change.distance > plan.change.notice));
const outermost = (guide, side) => { const on = guide?.lanes?.map((l, i) => l.on ? i : -1).filter(i => i >= 0) ?? []; return on.length === 1 && on[0] === (side < 0 ? 0 : guide.lanes.length - 1); };
export function adviceFrom(plan, guide, signal = 0, scale = null) {
  if (plan?.change && tellsChange({ change: plan.change })) {
    const { side, lanes, distance, late, eager } = plan.change;
    return { kind: 'change', side, lanes, distance: scale ? Math.round(distance * scale) : null, soon: distance <= 25, late, eager: !!eager,
      against: signal !== 0 && signal !== side, drop: !!plan.change.drop, slip: !!plan.change.slip, end: plan.change.drop ? plan.change.end ?? null : null };
  }
  if (plan?.wrong) return { kind: 'off' };
  if (plan?.keep && !(plan.keep.distance > plan.keep.notice)) return { kind: 'keep', side: plan.keep.side, lanes: 1,
    distance: scale ? Math.round(plan.keep.distance * scale) : null, soon: plan.keep.distance <= 25, outer: outermost(guide, plan.keep.side) };
  if (guide?.shift === 0 && !plan?.closed) return { kind: 'stay' };
  return null;
}
`;

const hudDir = await mkdtemp(path.join(tmpdir(), 'ca-hud-'));
try {
  const hudTarget = path.join(hudDir, 'entry.js');
  const clusterTarget = path.join(hudDir, 'baibu-cluster.js');
  const lanesTarget = path.join(hudDir, 'westplay-lane-planner.js');
  await writeFile(path.join(hudDir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.8' }), 'utf8');
  await writeFile(hudTarget, HUD_FIXTURE, 'utf8');
  await writeFile(clusterTarget, CLUSTER_FIXTURE, 'utf8');
  await writeFile(lanesTarget, LANES_FIXTURE, 'utf8');

  const first = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(first.stdout, /将修改/, '第一次应报告将要修改');
  const patched = await readFile(hudTarget, 'utf8');
  assert.ok(patched.includes('ca-real-dist v6'), 'HUD 补丁标记应写入');
  assert.match(patched, /const caTrip = caRealTrip\(state, telemetry\)/, 'trip 选择器应改用真实距离');
  assert.match(patched, /formatTripDistance\(caTrip\.metres/, '距离格式化应接收真实米数');
  assert.match(patched, /realLeft: caFeedTrip/, '仪表数据应附带真实剩余距离');
  assert.match(patched, /realMinutes: caFeedTrip/, '仪表数据应附带真实剩余时间');
  assert.match(patched, /realDistance: caTurn/, '仪表数据应附带真实转向距离');
  assert.match(patched, /const caGuideDistance = api\.state\.live/, 'HUD 转向距离应改用真实米数');
  assert.match(patched, /function caHudRealAdvice\(metres\)/, '应有变道距离换算函数');
  assert.match(patched, /shown: stops\.toll\.metres \}/, '服务区/收费站卡片距离应直接用真实米数');
  assert.match(patched, /metres: toll\.along, toll/, '收费站提示应直接用车道视图真实米数');
  assert.match(patched, /caHudRealAdvice\(advice\.distance\)/, 'HUD 变道提示距离应换算为真实米数');
  assert.match(patched, /Math\.round\(caHudRealAdvice\(change\.distance\)\)/, '仪表变道提示距离应换算为真实米数');
  assert.match(patched, /caHudAlongNode\(state, telemetry, maneuver\.node\)/, '路口放大图应按真实米数触发');
  assert.match(patched, /caHudRealKm\(alert\.range\)/, 'HUD 油量续航应换算为真实公里');
  assert.match(patched, /realScale: caHudRealScale\(\) \|\| null/, '仪表数据应附带当前真实比例');
  assert.match(patched, /realGps: caRealGps/, '语音指南应收到真实转向距离');
  assert.match(patched, /navKm: caRouteKm/, '语音剩余公里应改用真实公里');
  await access(`${hudTarget}.ca-orig`);
  await access(path.join(hudDir, 'hud-real-patch.json'));
  const patchedCluster = await readFile(clusterTarget, 'utf8');
  assert.ok(patchedCluster.includes('ca-real-dist-cluster v5'), '液晶仪表补丁标记应写入');
  assert.match(patchedCluster, /const caTurnMetres = Number\(feed\?\.realDistance\)/, '仪表转向卡片应优先用真实距离');
  assert.match(patchedCluster, /function caRealAdvice\(advice, feed\)/, '仪表应有变道距离真实换算');
  assert.match(patchedCluster, /caRealAdvice\(info\?\.change, feed\)/, '仪表车道视图兜底变道距离应换算');
  assert.match(patchedCluster, /const caJunctionMetres = Number\(feed\?\.realDistance\)/, '仪表路口放大图应按真实米数触发');
  assert.match(patchedCluster, /function caRealOdo\(odo, feed\)/, '仪表应有里程表真实换算');
  assert.match(patchedCluster, /function caRealRange\(km, feed\)/, '仪表应有续航真实换算');
  assert.match(patchedCluster, /caRealOdo\(cluster\.odo, feed\)/, '仪表里程表显示应换算为真实公里');
  assert.match(patchedCluster, /caRealRange\(cluster\.range, feed\)/, '仪表续航显示应换算为真实公里');
  await access(`${clusterTarget}.ca-orig`);
  await access(path.join(hudDir, 'cluster-real-patch.json'));
  const patchedLanes = await readFile(lanesTarget, 'utf8');
  assert.ok(patchedLanes.includes('ca-real-dist-lanes v2'), '车道视图补丁标记应写入');
  assert.match(patchedLanes, /realDistance: Math\.round\(distance\)/, '车道视图变道提示应附带真实米数');
  await access(`${lanesTarget}.ca-orig`);
  await access(path.join(hudDir, 'lanes-real-patch.json'));

  const second = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(second.stdout, /已打过/, '第二次应跳过');
  assert.equal(hash(await readFile(hudTarget, 'utf8')), hash(patched), '重复运行不能改动 entry.js');
  assert.equal(hash(await readFile(clusterTarget, 'utf8')), hash(patchedCluster), '重复运行不能改动 baibu-cluster.js');
  assert.equal(hash(await readFile(lanesTarget, 'utf8')), hash(patchedLanes), '重复运行不能改动 westplay-lane-planner.js');

  // 行为校验：沿 2 km 折线前进 200 m，剩余真实距离 1800 m；游戏 38 km / 30 分钟按比例缩到约 1.42 分钟。
  const mod = await import(`${pathToFileURL(hudTarget).href}?t=${Date.now()}`);
  const state = { route: { id: 'r1', distances: [38000, 0], nodes: [{ position: [0, 0] }, { position: [0, 2000] }] }, clockShift: 0 };
  const telemetry = { navigationDistance: 38000, navigationTime: 1800, x: 0, z: 200 };
  const makeApi = (current) => {
    const liveState = { route: state.route, telemetry };
    return {
      map: { current: () => current },
      state: { live: Object.assign((select) => select(liveState), { getState: () => liveState }) },
      navigation: {
        useGuidance: () => ({ step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: '38 公里' }),
        guidanceOf: (distances, maneuvers, routeNext, nav) => ({ step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, then: null, distance: nav }),
      },
      ui: {
        format: {
          formatGameTime: (t) => `T${t}`,
          cabClock: () => 100,
          formatTripTime: (m) => `${Math.round(m)} 分钟`,
          formatTripDistance: (m) => `${Math.round(m)} km`,
        },
      },
    };
  };
  const shown = { route: state.route, active: [[[0, 0], [0, 2000]]] };
  const appA = await mod.default(makeApi({ routeShown: shown, data: { scale: 19 } }));
  const tripA = appA.hudTrip(state, telemetry, {}, { decimal: '.', arrival: '到达' });
  assert.equal(tripA[1], '1分钟', '剩余时间按真实/游戏距离比例换算');
  assert.equal(tripA[2], '1800 km', 'HUD 距离应显示真实剩余米数');
  assert.equal(tripA[0], 'T101', '到达时间也按真实时间计算');
  assert.ok(Math.abs(appA.realTrip(state, telemetry).metres - 1800) < 1, '折线定位应得到 1800 m');
  const turnA = appA.hudTurn(makeApi({ routeShown: shown, data: { scale: 19 } }));
  assert.deepEqual([turnA.value, turnA.unit], ['1.8', '公里'], 'HUD 转向距离应从游戏 38 公里换算为真实 1.8 公里');
  const feedA = appA.feedTrip({
    state,
    telemetry,
    next: { step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: 38000 },
    road: { stepMetres: 38000 },
  });
  assert.equal(feedA.feed.left, 38000, '原有 left 字段保持游戏米数（车道视图 gpsScale 还要用）');
  assert.equal(feedA.feed.realLeft, 1800, '仪表数据附带真实剩余米数');
  assert.equal(feedA.feed.realMinutes, 1, '仪表数据附带真实剩余分钟');
  assert.equal(feedA.feed.realArrive, 'T101', '仪表到站时间按真实分钟计算');
  assert.equal(feedA.feed.distance, 38000, '原有 distance 字段保持游戏米数（语音预测还用）');
  assert.equal(feedA.feed.realDistance, 1800, '仪表数据附带真实转向距离');

  // 服务区/收费站卡片、收费站提示、变道提示与路口放大图都按真实米数显示与触发。
  const change = { kind: 'change', side: 1, lanes: 1, distance: 1900, soon: false, late: false, eager: false, against: false };
  const feedB = appA.feedTrip({
    state,
    telemetry,
    next: { step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: 38000 },
    road: { stepMetres: 38000 },
    fresh: true,
    change,
  });
  assert.equal(feedB.feed.change.distance, 1900, '原 change.distance 保持游戏口径（报站让路预测还要用）');
  assert.equal(feedB.feed.advice.change.distance, 100, '仪表变道提示距离应从游戏 1900 换算成真实 100 米');
  appA.setStops({
    at: performance.now(),
    routeId: 'r1',
    scale: 19,
    toll: { key: 't1', kind: 'toll', metres: 500, sign: null },
    rest: { key: 's1', kind: 'service', metres: 1200, amenities: ['parking', 'fuel'] },
  });
  const stops = appA.routeStopsNow(false);
  assert.equal(stops[0].shown, 500, '收费站卡片应直接显示真实 500 米');
  assert.equal(stops[1].shown, 1200, '服务区卡片应直接显示真实 1200 米');
  const restFeed = appA.feedTrip({
    state,
    telemetry,
    next: { step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: 38000 },
    road: { stepMetres: 38000 },
  });
  assert.equal(restFeed.feed.restStop.metres, 1200, '仪表服务区卡片应收到真实米数');
  assert.equal(appA.tollNow({ toll: { along: 250, scale: 19, booths: [{ kind: 'e' }] } }).metres, 250, '收费站卡片按车道视图真实米数显示');
  appA.setToll({ key: 't1', metres: 300, scale: 19, speed: 10, at: performance.now() });
  assert.equal(appA.tollNow({}).metres, 300, '收费站提前提示按真实米数显示');
  assert.equal(appA.advice({ advice: { side: 1, lanes: 1, distance: 1900, soon: false } }).sub, '100 米', 'HUD 变道提示应显示真实 100 米（缺真实字段时按比例换算）');
  assert.equal(
    appA.advice({ advice: { side: 1, lanes: 1, distance: 1900, realDistance: 100, soon: false } }).sub,
    '100 米',
    'HUD 变道提示应优先用车道视图给出的真实 100 米',
  );
  assert.equal(
    appA.advice({ advice: { kind: 'keep', side: 1, outer: false, distance: 1900, soon: false } }).sub,
    '100 米',
    'HUD 靠边提示应显示真实 100 米',
  );
  assert.equal(
    appA.advice({ advice: { kind: 'change', side: 1, lanes: 1, drop: true, distance: 1900, soon: false } }).sub,
    '100 米',
    'HUD 并线提示应显示真实 100 米',
  );
  const feedC = appA.feedTrip({
    state,
    telemetry,
    next: { step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: 38000 },
    road: { stepMetres: 38000 },
    fresh: true,
    change: { ...change, realDistance: 100 },
  });
  assert.equal(feedC.feed.advice.change.distance, 100, '仪表变道提示应优先用真实 100 米');
  assert.equal(feedC.feed.change.distance, 1900, '原 change.distance 仍保持游戏口径');
  assert.equal(appA.junctionMetres({ kind: 'turn', maneuver: { node: 1, turn: 'right' } }), 1800, '路口放大图触发距离应按真实米数计算');
  assert.equal(feedA.feed.realScale, 19, '仪表数据附带当前真实比例');
  assert.ok(Math.abs(appA.realKm(3800) - 180) < 0.01, 'HUD 油量续航按剩余路程比例换算为真实公里');
  assert.equal(appA.tripAlert({ alert: { kind: 'fuel', range: 3800 } }), '续航约 180000 km', 'HUD 油量告警显示真实续航');
  let voiceInput = null;
  const fakeGuide = { update(input) { voiceInput = input; return []; } };
  appA.voiceTick(state, telemetry, { ...state.route, maneuvers: [] }, 38000, 'r1', fakeGuide);
  assert.equal(voiceInput.gps, 38000, '语音仍保留游戏 GPS 米数给到达/回退逻辑');
  assert.equal(Math.round(voiceInput.realGps), 1800, '语音指南收到真实 1800 米');
  assert.ok(Math.abs(voiceInput.navKm - 1.8) < 0.01, '语音剩余全程公里改用真实 1.8 公里');

  // 拿不到 routeShown 时按地图 scale 回退：38000 / 19 = 2000 m。
  const appB = await mod.default(makeApi({ routeShown: null, data: { scale: 19 } }));
  const realB = appB.realTrip(state, telemetry);
  assert.ok(Math.abs(realB.metres - 2000) < 0.01, '无折线时按 map scale 回退');
  assert.ok(Math.abs(realB.minutes - (30 * 2000) / 38000) < 0.01, '时间同比例换算');
  const turnB = appB.hudTurn(makeApi({ routeShown: null, data: { scale: 19 } }));
  assert.deepEqual([turnB.value, turnB.unit], ['2.0', '公里'], '无折线时转向距离按剩余路程比例回退');

  // 液晶仪表页：有真实字段时优先显示真实距离/时间/到达时间/转向距离；没有时退回旧字段。
  const clusterMod = await import(`${pathToFileURL(clusterTarget).href}?t=${Date.now()}`);
  const realFeed = { route: true, arrive: '05:31', minutes: 578, left: 706851, realLeft: 37202, realMinutes: 30, realArrive: '20:23' };
  assert.deepEqual(clusterMod.tripParts(realFeed), ['20:23 到达', '30 分钟 · 37 公里'], '仪表两行显示应用真实字段');
  assert.match(clusterMod.tripText(realFeed), /20:23 到达 {2}30 分钟 {2}37 公里/, '仪表单行文本应用真实字段');
  assert.deepEqual(
    clusterMod.tripParts({ route: true, arrive: '05:31', minutes: 578, left: 706851 }),
    ['05:31 到达', '9 小时 38 分 · 707 公里'],
    '没有真实字段时保持原有游戏数据',
  );
  assert.equal(clusterMod.turnCard({ turn: 'straight', distance: 15819 }, { realDistance: 1041 }), '1.0 公里', '仪表转向卡片应显示真实米数');
  assert.equal(clusterMod.turnCard({ turn: 'straight', distance: 15819 }, {}), '16 公里', '没有真实转向距离时退回游戏数据');
  assert.equal(clusterMod.turnCard({ turn: 'arrive', distance: 12 }, { realDistance: 12 }), '即将', '到目的地附近保持「即将」');
  assert.equal(clusterMod.turnCard({ turn: 'arrive', distance: 12 }, { realDistance: 80 }), '80 米', '到目的地「即将」阈值按真实米数');
  assert.equal(
    clusterMod.adviceNowForTest({ left: 38000, realLeft: 2000 }, { change: { kind: 'change', side: 1, lanes: 1, distance: 1900 } }).distance,
    100,
    '仪表车道视图兜底的变道提示距离按真实米数换算',
  );
  assert.equal(
    clusterMod.adviceNowForTest({ left: 38000, realLeft: 2000, advice: { change: { kind: 'change', distance: 120 } } }, {}).distance,
    120,
    '仪表已收到的真实变道提示不再二次换算',
  );
  assert.equal(
    clusterMod.junctionPlan({ realDistance: 500, junction: { node: [1, 2], key: 'k' } }, { turn: 'exit-right', distance: 9500 }).distance,
    500,
    '仪表路口放大图按真实米数 500 触发（游戏 9500 米不再阻挡）',
  );
  assert.equal(
    clusterMod.adviceNowForTest({}, { change: { kind: 'change', side: 1, lanes: 1, distance: 1900, realDistance: 100 } }).distance,
    100,
    '仪表变道提示优先用车道视图真实米数，不按比例估算',
  );
  const textFn = (node, value) => { node.v = value; };
  assert.deepEqual(
    clusterMod.barsForTest({ odo: 38000, range: 1900 }, { left: 38000, realLeft: 2000, realScale: 19 }, false, textFn),
    ['2,000 km', '100 km'],
    '仪表里程表与续航按真实公里显示',
  );
  const bars2 = clusterMod.barsForTest({ odo: 38060, range: 1900 }, { left: 38000, realLeft: 2000, realScale: 3 }, false, textFn);
  assert.equal(bars2[0], '2,020 km', '里程表按行驶增量与当地比例累计真实公里');
  assert.equal(bars2[1], '100 km', '续航优先按剩余路程游戏/真实比例换算');
  const lanesMod = await import(`${pathToFileURL(lanesTarget).href}?t=${Date.now()}`);
  const advice = lanesMod.adviceFrom({ change: { side: 1, lanes: 1, distance: 100 } }, {}, 0, 19);
  assert.equal(advice.distance, 1900, '车道视图保留原游戏口径 distance');
  assert.equal(advice.realDistance, 100, '车道视图附带真实几何米数 realDistance');
  const keepAdvice = lanesMod.adviceFrom({ keep: { side: 1, distance: 100, notice: 200 } }, {}, 0, 19);
  assert.equal(keepAdvice.distance, 1900, '靠边提示保留原游戏口径 distance');
  assert.equal(keepAdvice.realDistance, 100, '靠边提示附带真实几何米数 realDistance');

  await run(process.execPath, [script, '--target', hudTarget, '--restore']);
  assert.equal(hash(await readFile(hudTarget, 'utf8')), hash(HUD_FIXTURE), '还原到原始字节');
  assert.equal(hash(await readFile(clusterTarget, 'utf8')), hash(CLUSTER_FIXTURE), '液晶仪表还原到原始字节');
  assert.equal(hash(await readFile(lanesTarget, 'utf8')), hash(LANES_FIXTURE), '车道视图还原到原始字节');

  // 旧版 v4/v3 标记：从 .ca-orig 还原后自动升级到 v5/v4。
  await writeFile(hudTarget, patched.split('ca-real-dist v6').join('ca-real-dist v5'), 'utf8');
  await writeFile(clusterTarget, patchedCluster.split('ca-real-dist-cluster v5').join('ca-real-dist-cluster v4'), 'utf8');
  const upgraded = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(upgraded.stdout, /检测到旧补丁（ca-real-dist v5）/, '认出旧版 HUD 补丁');
  assert.match(upgraded.stdout, /检测到旧补丁（ca-real-dist-cluster v4）/, '认出旧版液晶仪表补丁');
  const v4 = await readFile(hudTarget, 'utf8');
  assert.ok(v4.includes('ca-real-dist v6') && !v4.includes('ca-real-dist v5'), '旧 HUD 标记不能残留');
  assert.equal((v4.match(/ca-real-dist v6 end/g) ?? []).length, 1, '升级不能重复插入计算块');
  const clusterV3 = await readFile(clusterTarget, 'utf8');
  assert.ok(clusterV3.includes('ca-real-dist-cluster v5') && !clusterV3.includes('ca-real-dist-cluster v4'), '旧仪表标记不能残留');
  assert.equal((clusterV3.match(/ca-real-dist-cluster v5 end/g) ?? []).length, 1, '升级不能重复插入公式块');

  await run(process.execPath, [script, '--target', hudTarget, '--restore']);

  // 锚点不唯一 → 拒绝写入，文件保持原样。
  await writeFile(hudTarget, `${HUD_FIXTURE}\n${HUD_FIXTURE}`, 'utf8');
  let failed = null;
  try {
    await run(process.execPath, [script, '--target', hudTarget]);
  } catch (error) {
    failed = error;
  }
  assert.ok(failed && failed.code === 3, 'HUD 锚点重名时必须以退出码 3 失败');
  assert.equal(hash(await readFile(hudTarget, 'utf8')), hash(`${HUD_FIXTURE}\n${HUD_FIXTURE}`), '失败时不得写入');

  console.log('patch.test.mjs HUD 部分全部通过');
} finally {
  await rm(hudDir, { recursive: true, force: true });
}

// ---- 补丁清单（卸载脚本等外部调用方共用）----
{
  assert.deepEqual(
    PATCH_FILES.map((spec) => spec.file),
    ['westplay-lane-voice.js', 'entry.js', 'baibu-cluster.js', 'westplay-lane-planner.js'],
    'PATCH_FILES 必须覆盖四个被补丁改过的百步文件',
  );
  const byId = Object.fromEntries(PATCH_FILES.map((spec) => [spec.id, spec]));
  assert.ok(byId.voice.mark === 'ca-voice-lock v6' && byId.voice.stampName === 'voice-bus-patch.json' && byId.voice.oldMarks.includes('ca-voice-lock v5'));
  assert.ok(byId.hud.mark === 'ca-real-dist v6' && byId.hud.oldMarks.includes('ca-real-dist v5') && byId.hud.stampName === 'hud-real-patch.json');
  assert.ok(byId.cluster.mark === 'ca-real-dist-cluster v5' && byId.cluster.oldMarks.includes('ca-real-dist-cluster v4'));
  assert.ok(byId.lanes.mark === 'ca-real-dist-lanes v2' && byId.lanes.oldMarks.includes('ca-real-dist-lanes v1') && byId.lanes.stampName === 'lanes-real-patch.json');
}

// ---- 多文件一起打补丁：后一个文件写指纹失败时，已写的文件与指纹要回滚 ----
const rollDir = await mkdtemp(path.join(tmpdir(), 'ca-rollback-'));
try {
  const rollVoice = path.join(rollDir, 'westplay-lane-voice.js');
  const rollHud = path.join(rollDir, 'entry.js');
  const stampDir = path.join(rollDir, '.install');
  await mkdir(stampDir, { recursive: true });
  await writeFile(path.join(rollDir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.8' }), 'utf8');
  await writeFile(rollVoice, FIXTURE, 'utf8');
  await writeFile(rollHud, HUD_FIXTURE, 'utf8');
  // 把 HUD 的指纹文件名占成一个目录：写临时文件成功，但 rename 覆盖目录必失败（两个平台一致）。
  await mkdir(path.join(stampDir, 'hud-real-patch.json'));

  let rollFailed = null;
  try {
    await run(process.execPath, [script, '--target', rollVoice]);
  } catch (error) {
    rollFailed = error;
  }
  assert.ok(rollFailed && rollFailed.code === 1, '写指纹失败必须以退出码 1 结束');
  assert.match(String(rollFailed.stderr ?? ''), /已回滚/, '失败信息应说明已回滚');
  assert.equal(hash(await readFile(rollVoice, 'utf8')), hash(FIXTURE), '语音文件必须回滚到原文');
  assert.equal(hash(await readFile(rollHud, 'utf8')), hash(HUD_FIXTURE), 'HUD 文件必须保持原文');
  const leftovers = [...(await readdir(rollDir)), ...(await readdir(stampDir))].filter((name) => name.includes('.ca-tmp'));
  assert.deepEqual(leftovers, [], '失败后不得留下临时文件');
  let voiceStampExists = true;
  try {
    await access(path.join(stampDir, 'voice-bus-patch.json'));
  } catch {
    voiceStampExists = false;
  }
  assert.equal(voiceStampExists, false, '回滚后不得残留语音指纹');
} finally {
  await rm(rollDir, { recursive: true, force: true });
}
