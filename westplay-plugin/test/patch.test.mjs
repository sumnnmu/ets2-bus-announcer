// 补丁脚本自测：幂等、可回滚、锚点不唯一时拒绝写入。
// 用一个精简的假 player 骨架，锚点文本必须与真实 westplay-lane-voice.js 一字不差。
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

// ---- 真实公里数 HUD 补丁：百步 entry.js + baibu-cluster.js ----
// 锚点取自百步 2.1.7 的 WpLaneHud trip/转向选择器与 wpClusterFeed。
const HUD_FIXTURE = `export default async function activate(api) {
const wpPaused = state => (state.telemetry?.paused ?? false) && !state.menuGone || !state.gameShown;

function wpSameRoute(shown, route) { return !!shown && (shown.route === route || shown.id === route?.id); }
const wpH = (type, props, ...children) => ({ type, props, children });
function WpJunctionCard() {}
function wpLaneMeasure(text) {
  const match = /^([\\d.,]+)\\s*(.*)$/.exec(text ?? '');
  if (!match) return [text ?? '', ''];
  return [match[1], { m: '米', km: '公里' }[match[2]] ?? match[2]];
}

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
function wpClusterFeed({ state, telemetry, next, road }) {
  const hasRoute = state.route !== null && (telemetry.navigationDistance ?? 0) > 0;
  let arriveAt = null;
  try { if (hasRoute && (telemetry.navigationTime ?? 0) > 0) arriveAt = api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift ?? 0) + telemetry.navigationTime / 60)); } catch {}
  const maneuver = next?.step?.kind === 'turn' ? next.step.maneuver : null;
  const arrive = next?.step?.kind === 'arrive';
  const plate = null;
  const feed = {
    route: hasRoute,
    distance: Math.round(road?.stepMetres ?? next?.distance ?? 0),
    towards: plate && /^\\d+$/.test(plate) ? \`\${plate} 号公路\` : plate,
    left: (telemetry.navigationDistance ?? 0) > 0 ? Math.round(telemetry.navigationDistance) : null,
    minutes: (telemetry.navigationTime ?? 0) > 0 ? Math.round(telemetry.navigationTime / 60) : null,
  };
  return { arrive: arriveAt, feed };
}
return { hudTrip, hudTurn, realTrip: caRealTrip, feedTrip: wpClusterFeed };
}
`;

// 锚点取自百步 2.1.7 的 baibu-cluster.js 行程/转向显示。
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
`;

const hudDir = await mkdtemp(path.join(tmpdir(), 'ca-hud-'));
try {
  const hudTarget = path.join(hudDir, 'entry.js');
  const clusterTarget = path.join(hudDir, 'baibu-cluster.js');
  await writeFile(path.join(hudDir, 'plugin.json'), JSON.stringify({ id: 'baibu', version: '2.1.7' }), 'utf8');
  await writeFile(hudTarget, HUD_FIXTURE, 'utf8');
  await writeFile(clusterTarget, CLUSTER_FIXTURE, 'utf8');

  const first = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(first.stdout, /将修改/, '第一次应报告将要修改');
  const patched = await readFile(hudTarget, 'utf8');
  assert.ok(patched.includes('ca-real-dist v3'), 'HUD 补丁标记应写入');
  assert.match(patched, /const caTrip = caRealTrip\(state, telemetry\)/, 'trip 选择器应改用真实距离');
  assert.match(patched, /formatTripDistance\(caTrip\.metres/, '距离格式化应接收真实米数');
  assert.match(patched, /realLeft: caFeedTrip/, '仪表数据应附带真实剩余距离');
  assert.match(patched, /realMinutes: caFeedTrip/, '仪表数据应附带真实剩余时间');
  assert.match(patched, /realDistance: caTurn/, '仪表数据应附带真实转向距离');
  assert.match(patched, /const caGuideDistance = api\.state\.live/, 'HUD 转向距离应改用真实米数');
  await access(`${hudTarget}.ca-orig`);
  await access(path.join(hudDir, 'hud-real-patch.json'));
  const patchedCluster = await readFile(clusterTarget, 'utf8');
  assert.ok(patchedCluster.includes('ca-real-dist-cluster v2'), '液晶仪表补丁标记应写入');
  assert.match(patchedCluster, /const caTurnMetres = Number\(feed\?\.realDistance\)/, '仪表转向卡片应优先用真实距离');
  await access(`${clusterTarget}.ca-orig`);
  await access(path.join(hudDir, 'cluster-real-patch.json'));

  const second = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(second.stdout, /已打过/, '第二次应跳过');
  assert.equal(hash(await readFile(hudTarget, 'utf8')), hash(patched), '重复运行不能改动 entry.js');
  assert.equal(hash(await readFile(clusterTarget, 'utf8')), hash(patchedCluster), '重复运行不能改动 baibu-cluster.js');

  // 行为校验：沿 2 km 折线前进 200 m，剩余真实距离 1800 m；游戏 38 km / 30 分钟按比例缩到约 1.42 分钟。
  const mod = await import(`${pathToFileURL(hudTarget).href}?t=${Date.now()}`);
  const state = { route: { id: 'r1', distances: [38000, 0], nodes: [{ position: [0, 0] }, { position: [0, 2000] }] }, clockShift: 0 };
  const telemetry = { navigationDistance: 38000, navigationTime: 1800, x: 0, z: 200 };
  const makeApi = (current) => ({
    map: { current: () => current },
    state: { live: (select) => select({ route: state.route, telemetry }) },
    navigation: { useGuidance: () => ({ step: { kind: 'turn', maneuver: { node: 1, turn: 'right' } }, distance: '38 公里' }) },
    ui: {
      format: {
        formatGameTime: (t) => `T${t}`,
        cabClock: () => 100,
        formatTripTime: (m) => `${Math.round(m)} 分钟`,
        formatTripDistance: (m) => `${Math.round(m)} km`,
      },
    },
  });
  const shown = { route: state.route, spans: [[[0, 0], [0, 2000]]] };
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

  await run(process.execPath, [script, '--target', hudTarget, '--restore']);
  assert.equal(hash(await readFile(hudTarget, 'utf8')), hash(HUD_FIXTURE), '还原到原始字节');
  assert.equal(hash(await readFile(clusterTarget, 'utf8')), hash(CLUSTER_FIXTURE), '液晶仪表还原到原始字节');

  // 旧版 v2/v1 标记：从 .ca-orig 还原后自动升级到 v3；液晶仪表 v1 升到 v2。
  await writeFile(hudTarget, patched.split('ca-real-dist v3').join('ca-real-dist v2'), 'utf8');
  await writeFile(clusterTarget, patchedCluster.split('ca-real-dist-cluster v2').join('ca-real-dist-cluster v1'), 'utf8');
  const upgraded = await run(process.execPath, [script, '--target', hudTarget]);
  assert.match(upgraded.stdout, /检测到旧补丁（ca-real-dist v2）/, '认出旧版 HUD 补丁');
  assert.match(upgraded.stdout, /检测到旧补丁（ca-real-dist-cluster v1）/, '认出旧版液晶仪表补丁');
  const v3 = await readFile(hudTarget, 'utf8');
  assert.ok(v3.includes('ca-real-dist v3') && !v3.includes('ca-real-dist v2'), '旧 HUD 标记不能残留');
  assert.equal((v3.match(/ca-real-dist v3 end/g) ?? []).length, 1, '升级不能重复插入计算块');
  const clusterV2 = await readFile(clusterTarget, 'utf8');
  assert.ok(clusterV2.includes('ca-real-dist-cluster v2') && !clusterV2.includes('ca-real-dist-cluster v1'), '旧仪表标记不能残留');
  assert.equal((clusterV2.match(/ca-real-dist-cluster v2 end/g) ?? []).length, 1, '升级不能重复插入公式块');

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
