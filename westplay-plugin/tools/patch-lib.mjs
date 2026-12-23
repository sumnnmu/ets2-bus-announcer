// @ts-check
/**
 * 百步地图协作补丁：
 *   1. 语音协作（westplay-lane-voice.js）：把「百步正在说话」写到 localStorage，
 *      并加一段"报站说话时礼貌推后 600 ms（累计 ≤2 s）"，让两边真正互斥。
 *   2. 真实公里数（entry.js / baibu-cluster.js）：导航 HUD 与液晶仪表的剩余距离 / 剩余时间 / 转向距离
 *      不再用游戏放大的模拟公里，而是按宿主地图 routeShown 折线换算成真实米数（与「客运报站」同口径）。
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
 *   node patch-baibu.mjs --target <file> 指定文件（测试用；同目录下的协作目标会一起处理）
 *
 * 标记：语音 ca-voice-lock v6、HUD ca-real-dist v6（旧 v5/v4/v3/v2/v1 会先从 .ca-orig 还原后升级）、
 *       百步液晶仪表 ca-real-dist-cluster v5（旧 v4/v3/v2/v1 同样还原后升级）、
 *       车道视图 ca-real-dist-lanes v2（变道提示附带真实米数，锚点在 westplay-lane-planner.js）。
 */

import { readFile, writeFile, copyFile, mkdir, unlink, rename } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { exists, findInstalledWestPlay } from './locate.mjs';

const MARK = 'ca-voice-lock v6';
/** 旧版标记：检测到就用 .ca-orig 还原后重打，避免重复插入。 */
const OLD_MARKS = ['ca-voice-lock v5', 'ca-voice-lock v4', 'ca-voice-lock v3', 'ca-voice-lock v2', 'ca-voice-lock v1'];
const VOICE_FILE = 'westplay-lane-voice.js';
const HUD_FILE = 'entry.js';
const HUD_MARK = 'ca-real-dist v6';
/** 旧版 HUD 标记：检测到就用 .ca-orig 还原后重打（v4 没改语音距离与油量续航）。 */
const OLD_HUD_MARKS = ['ca-real-dist v5', 'ca-real-dist v4', 'ca-real-dist v3', 'ca-real-dist v2', 'ca-real-dist v1'];
const CLUSTER_FILE = 'baibu-cluster.js';
const CLUSTER_MARK = 'ca-real-dist-cluster v5';
/** 旧版液晶仪表标记：v3 没改里程表与燃油续航。 */
const OLD_CLUSTER_MARKS = ['ca-real-dist-cluster v4', 'ca-real-dist-cluster v3', 'ca-real-dist-cluster v2', 'ca-real-dist-cluster v1'];
const LANES_FILE = 'westplay-lane-planner.js';
const LANES_MARK = 'ca-real-dist-lanes v2';

/** 安装器/界面用来判断百步补丁是否已完整打上（语音 + 真实公里数 HUD + 液晶仪表 + 车道视图变道距离）。 */
export const PATCH_MARKS = Object.freeze({ voice: MARK, hud: HUD_MARK, cluster: CLUSTER_MARK, lanes: LANES_MARK });

/**
 * 锚点快照针对过的百步版本：test/patch.test.mjs 里的源码片段样本按这些版本保存，
 * 百步升级后先在测试里补一份新版本样本，锚点失效时测试能先发现。
 * 补丁遇到不在列表里的版本仍会尝试，只在输出里提示"未经快照测试"。
 */
export const TESTED_BAIBU_VERSIONS = Object.freeze(['2.1.8']);

/** @param {string | null} version */
function versionNote(version) {
  if (!version || TESTED_BAIBU_VERSIONS.includes(version)) return '';
  return `（未经锚点快照测试；已测版本：${TESTED_BAIBU_VERSIONS.join('、')}）`;
}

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
// 锚点按百步 2.1.8 的 createVoicePlayer（clear() 改走 removeWaiting/cancelActive、pump() 用 expiresAt/activeItem）校过。
// v6：语音协作与真实公里数补丁适配 2.1.8 重写后的播放器与语音指南。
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
      `      removeWaiting(() => true);\n` +
      `      cancelActive();\n` +
      `      if (restore) { clearTimeout(restore); restore = null; }\n` +
      `      if (ducked) { ducked = false; duck(false); }\n` +
      `    },\n`,
    replace:
      `    clear() {\n` +
      `      removeWaiting(() => true);\n` +
      `      cancelActive();\n` +
      `      if (restore) { clearTimeout(restore); restore = null; }\n` +
      `      if (ducked) { ducked = false; duck(false); }\n` +
      `      caDeferred = 0;\n` +
      `      shareVoice();\n` +
      `    },\n`,
  },
  {
    name: 'pump() 礼貌推后',
    find: `      removeWaiting(item => now >= expiresAt(item) || item.valid && !item.valid());\n      const item = queue.shift();\n`,
    replace:
      `      removeWaiting(item => now >= expiresAt(item) || item.valid && !item.valid());\n` +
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
    name: 'pump() 起播落一次',
    find: `      playing = true;\n      activeItem = item;\n`,
    replace: `      playing = true;\n      shareVoice();\n      activeItem = item;\n`,
  },
  {
    name: 'pump() 收口落一次',
    find:
      `      }).finally(() => {\n` +
      `        activeItem = null;\n` +
      `        playing = false;\n` +
      `        player.pump();\n` +
      `      });\n`,
    replace:
      `      }).finally(() => {\n` +
      `        activeItem = null;\n` +
      `        playing = false;\n` +
      `        shareVoice();\n` +
      `        player.pump();\n` +
      `      });\n`,
  },
  {
    name: '语音转向提示改用真实米数',
    find:
      `      const key = stepIdentity(input.step);\n` +
      `      const currentStep = () => latest.gps > 0 && stepIdentity(latest.step) === key;\n` +
      `      const metres = Number.isFinite(input.stepMetres) ? Math.max(0, input.stepMetres) : input.gps / (input.scale || VOICE_TIMING.defaultScale);\n`,
    replace:
      `      const key = stepIdentity(input.step);\n` +
      `      const currentStep = () => latest.gps > 0 && stepIdentity(latest.step) === key;\n` +
      `      /* ca-real-dist-voice v1 — 提示语里的距离用真实几何米数（realGps / stepMetres），不再用游戏放大的 GPS 米数。 */\n` +
      `      const caRealMetres = Number.isFinite(input.realGps) ? Math.max(0, input.realGps) : (Number.isFinite(input.stepMetres) ? Math.max(0, input.stepMetres) : null);\n` +
      `      const metres = caRealMetres !== null ? caRealMetres : input.gps / (input.scale || VOICE_TIMING.defaultScale);\n`,
  },
  {
    name: '语音长路提示改用真实米数',
    find: `          const far = longDistance(input.gps);\n`,
    replace: `          const far = longDistance(metres);\n`,
  },
  {
    name: '语音转向距离改用真实米数',
    find: `      const distance = spokenDistance(input.gps);\n`,
    replace: `      const distance = spokenDistance(metres);\n`,
  },
  {
    name: '语音到达提示阈值改用真实米数',
    find: `        if (input.gps < 60) { spoken.add(\`\${key}:near\`); say('arrived', ['arrived']); return; }\n`,
    replace: `        if (metres < 60) { spoken.add(\`\${key}:near\`); say('arrived', ['arrived']); return; }\n`,
  },
  {
    name: '语音沿途地点距离改用真实米数',
    find: `        const shown = aheadDistance(place, input.scale), distance = spokenDistance(shown);\n`,
    replace: `        const shown = place.metres, distance = spokenDistance(place.metres);\n`,
  },
  {
    name: '语音地点播报距离改用真实米数',
    find: `          refresh: () => clips(spokenDistance(aheadDistance(current(), latest.scale))),\n`,
    replace: `          refresh: () => clips(spokenDistance(current()?.metres ?? null)),\n`,
  },
  {
    name: '语音收费站提前提示阈值改用真实米数',
    find: `        if (early && !distance && seconds >= 8 && shown >= 40) continue;\n`,
    replace: `        if (early && !distance && seconds >= 8 && place.metres >= 40) continue;\n`,
  },
];

/**
 * HUD 真实距离补丁块：插在 activate(api) 顶部。只新增函数与缓存，不改百步其他逻辑。
 * 计算方式与客运报站 realdistance.js 一致：优先沿地图 routeShown 折线定位车辆求剩余真实米数，
 * 拿不到折线时退回行驶实测比例 → 地图 data.scale → 默认 19；时间按真实/游戏距离比例换算。
 */
const HUD_BLOCK = `  /* ${HUD_MARK} — 百步 HUD 的剩余距离/时间/转向/服务区/收费站/变道提示改用真实公里数（与「客运报站」同口径）。 */
  const CA_HUD_CELL = 120, CA_HUD_MOVE = 40, CA_HUD_DEFAULT_SCALE = 19;
  let caHudFor = null, caHudTrack = null, caHudScale = 0, caHudScaleFrom = null, caHudScaleRoute = '';
  function caHudBuild(spans) {
    const points = [], along = [];
    for (const span of spans ?? []) {
      for (const p of span ?? []) {
        if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
        const last = points.length ? points[points.length - 1] : null;
        const step = last ? Math.hypot(p[0] - last[0], p[1] - last[1]) : 0;
        if (last && step < 0.05) continue;
        along.push(last ? along[along.length - 1] + step : 0);
        points.push([p[0], p[1]]);
      }
    }
    const grid = new Map();
    const add = (key, i) => { const list = grid.get(key); if (list) list.push(i); else grid.set(key, [i]); };
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CA_HUD_CELL / 2)) || 1;
      let lastKey = '';
      for (let s = 0; s <= steps; s++) {
        const key = Math.floor((a[0] + (b[0] - a[0]) * s / steps) / CA_HUD_CELL) + '_' + Math.floor((a[1] + (b[1] - a[1]) * s / steps) / CA_HUD_CELL);
        if (key === lastKey) continue;
        lastKey = key;
        add(key, i);
      }
    }
    return { points, along, grid, length: along.length ? along[along.length - 1] : 0 };
  }
  function caHudLocate(track, x, z) {
    let best = null;
    const cx = Math.floor(x / CA_HUD_CELL), cz = Math.floor(z / CA_HUD_CELL);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const list = track.grid.get((cx + a) + '_' + (cz + b));
      if (!list) continue;
      for (const i of list) {
        const p0 = track.points[i - 1], p1 = track.points[i];
        const len = track.along[i] - track.along[i - 1];
        if (!(len > 0)) continue;
        const ux = (p1[0] - p0[0]) / len, uz = (p1[1] - p0[1]) / len;
        const t = Math.max(0, Math.min(len, (x - p0[0]) * ux + (z - p0[1]) * uz));
        const d = Math.hypot(x - (p0[0] + ux * t), z - (p0[1] + uz * t));
        if (d <= 60 && (!best || d < best.d)) best = { d, at: track.along[i - 1] + t };
      }
    }
    return best ? best.at : null;
  }
  function caRealTrip(state, telemetry) {
    const game = Math.max(0, Number(telemetry.navigationDistance) || 0);
    const gameMinutes = Math.max(0, Number(telemetry.navigationTime) || 0) / 60;
    const route = state.route;
    const routeKey = route ? String(route.id ?? 'route') : '';
    if (routeKey !== caHudScaleRoute) { caHudScaleRoute = routeKey; caHudScaleFrom = null; }
    const nav0 = Number(telemetry.navigationDistance);
    const tx1 = Number(telemetry.x), tz1 = Number(telemetry.z);
    if (route && nav0 > 0 && telemetry.paused !== true && Number.isFinite(tx1) && Number.isFinite(tz1)) {
      if (!caHudScaleFrom) caHudScaleFrom = { x: tx1, z: tz1, nav: nav0 };
      else {
        const moved = Math.hypot(tx1 - caHudScaleFrom.x, tz1 - caHudScaleFrom.z);
        if (moved >= CA_HUD_MOVE) {
          const ratio = (caHudScaleFrom.nav - nav0) / moved;
          if (ratio > 0.8 && ratio < 40) caHudScale = caHudScale ? caHudScale * 0.7 + ratio * 0.3 : ratio;
          caHudScaleFrom = { x: tx1, z: tz1, nav: nav0 };
        }
      }
    } else if (!(nav0 > 0)) caHudScaleFrom = null;
    const shown = api.map.current()?.routeShown;
    const caShownSpans = shown?.active ?? shown?.spans;
    if (route && shown && Array.isArray(caShownSpans) && caShownSpans.length && wpSameRoute(shown, route)) {
      if (caHudFor !== shown) {
        caHudFor = shown;
        caHudTrack = caHudBuild(caShownSpans);
      }
      const tx = telemetry.x, tz = telemetry.z;
      if (caHudTrack && caHudTrack.length > 0 && Number.isFinite(tx) && Number.isFinite(tz)) {
        const at = caHudLocate(caHudTrack, tx, tz);
        if (at !== null) {
          const left = Math.max(0, caHudTrack.length - at);
          if (left <= game * 1.05) {
            return { metres: left, minutes: gameMinutes * Math.min(1, left / Math.max(1, game)) };
          }
        }
      }
    }
    // 拿不到路线折线：退回行驶实测比例 → 地图 scale → 默认 19（与报站插件一致）。
    let scale = 0;
    if (caHudScale > 1.5 && caHudScale < 40) scale = caHudScale;
    else {
      const mapScale = Number(api.map.current()?.data?.scale);
      if (Number.isFinite(mapScale) && mapScale > 1.5) scale = mapScale;
      else if (api.map) scale = CA_HUD_DEFAULT_SCALE;
    }
    if (!(scale > 0)) return { metres: game, minutes: gameMinutes };
    const metres = game / scale;
    return { metres, minutes: gameMinutes * Math.min(1, metres / Math.max(1, game)) };
  }
  // 到下一个转向节点（route.nodes[node]）的真实米数：沿路线折线量，拿不到折线时按剩余路程的比例换算。
  function caHudAlongNode(state, telemetry, node) {
    const route = state?.route;
    const nav = Number(telemetry?.navigationDistance);
    const distances = Array.isArray(route?.distances) ? route.distances : null;
    if (!route || node == null || !distances || !(nav > 0)) return null;
    const game = Math.max(0, nav - (Number(distances[node]) || 0));
    const shown = api.map.current()?.routeShown;
    const caShownSpans = shown?.active ?? shown?.spans;
    const pos = route.nodes?.[node]?.position;
    if (shown && Array.isArray(caShownSpans) && caShownSpans.length && wpSameRoute(shown, route) && Array.isArray(pos)) {
      if (caHudFor !== shown) { caHudFor = shown; caHudTrack = caHudBuild(caShownSpans); }
      const tx = Number(telemetry.x), tz = Number(telemetry.z);
      const nx = Number(pos[0]), nz = Number(pos.length >= 3 ? pos[2] : pos[1]);
      if (caHudTrack && caHudTrack.length > 0 && Number.isFinite(tx) && Number.isFinite(tz) && Number.isFinite(nx) && Number.isFinite(nz)) {
        const at = caHudLocate(caHudTrack, tx, tz);
        const end = at === null ? null : caHudLocate(caHudTrack, nx, nz);
        if (at !== null && end !== null && end >= at) {
          const metres = end - at;
          if (metres <= game * 1.05 || game < 15) return { game, metres };
        }
      }
    }
    const trip = caRealTrip(state, telemetry);
    const ratio = trip && trip.metres > 0 && nav > 0 ? trip.metres / nav : (api.map ? 1 / CA_HUD_DEFAULT_SCALE : 1);
    return { game, metres: game * ratio };
  }
  function caHudText(metres) {
    if (!(metres > 0)) return '0 米';
    if (metres >= 1000) return (metres / 1000).toFixed(metres >= 10000 ? 0 : 1) + ' 公里';
    return String(Math.max(10, Math.round(metres / 10) * 10)) + ' 米';
  }
  // 当前比例：行驶实测 → 地图 scale → 默认 19；宿主没有地图时返回 0（不做换算）。
  function caHudRealScale() {
    if (caHudScale > 1.5 && caHudScale < 40) return caHudScale;
    const mapScale = Number(api.map.current()?.data?.scale);
    if (Number.isFinite(mapScale) && mapScale > 1.5) return mapScale;
    return api.map ? CA_HUD_DEFAULT_SCALE : 0;
  }
  // 车道视图按 GPS 比例写进「变道提示」的米数，显示前除回真实米数。
  function caHudRealAdvice(metres) {
    const scale = caHudRealScale();
    return scale > 0 && metres > 0 ? metres / scale : metres;
  }
  // 游戏公里的燃料续航换成真实公里：有路线时按剩余路程的游戏/真实比例，没有时按当前比例。
  function caHudRealKm(gameKm) {
    try {
      const st = api.state.live.getState();
      const tel = st?.telemetry;
      const nav = Number(tel?.navigationDistance);
      if (tel && nav > 0) {
        const trip = caRealTrip(st, tel);
        if (trip && trip.metres > 0) return gameKm * trip.metres / nav;
      }
    } catch {}
    const scale = caHudRealScale();
    return scale > 0 ? gameKm / scale : gameKm;
  }
  /* ${HUD_MARK} end */
`;

/** @type {Patch[]} */
const HUD_PATCHES = [
  {
    name: '插入真实距离计算块',
    find: `const wpPaused = state => (state.telemetry?.paused ?? false) && !state.menuGone || !state.gameShown;\n`,
    replace: `const wpPaused = state => (state.telemetry?.paused ?? false) && !state.menuGone || !state.gameShown;\n${HUD_BLOCK}`,
  },
  {
    name: 'HUD 剩余距离/时间改用真实公里数',
    find:
      `    const minutes = telemetry.navigationTime / 60;\n` +
      `    const total = Math.max(state.route?.distances?.[0] ?? 0, telemetry.navigationDistance);\n` +
      `    return [api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift) + minutes), clock),\n` +
      `      api.ui.format.formatTripTime(minutes, text).replace(/\\s+/g, ''), api.ui.format.formatTripDistance(telemetry.navigationDistance, text.decimal, state.mph),\n`,
    replace:
      `    const caTrip = caRealTrip(state, telemetry);\n` +
      `    const minutes = caTrip.minutes;\n` +
      `    const total = Math.max(state.route?.distances?.[0] ?? 0, telemetry.navigationDistance);\n` +
      `    return [api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift) + minutes), clock),\n` +
      `      api.ui.format.formatTripTime(minutes, text).replace(/\\s+/g, ''), api.ui.format.formatTripDistance(caTrip.metres, text.decimal, state.mph),\n`,
  },
  {
    name: '仪表到站时间改用真实分钟',
    find:
      `  let arriveAt = null;\n` +
      `  try { if (hasRoute && (telemetry.navigationTime ?? 0) > 0) arriveAt = api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift ?? 0) + telemetry.navigationTime / 60)); } catch {}\n`,
    replace:
      `  let arriveAt = null;\n` +
      `  let caFeedTrip = null;\n` +
      `  try { if (hasRoute) caFeedTrip = caRealTrip(state, telemetry); } catch {}\n` +
      `  try { if (hasRoute && (telemetry.navigationTime ?? 0) > 0) arriveAt = api.ui.format.formatGameTime(Math.round(api.ui.format.cabClock(telemetry, state.clockShift ?? 0) + (caFeedTrip ? caFeedTrip.minutes : telemetry.navigationTime / 60))); } catch {}\n`,
  },
  {
    name: '仪表数据附带真实剩余距离/时间',
    find:
      `    left: (telemetry.navigationDistance ?? 0) > 0 ? Math.round(telemetry.navigationDistance) : null,\n` +
      `    minutes: (telemetry.navigationTime ?? 0) > 0 ? Math.round(telemetry.navigationTime / 60) : null,\n`,
    replace:
      `    left: (telemetry.navigationDistance ?? 0) > 0 ? Math.round(telemetry.navigationDistance) : null,\n` +
      `    minutes: (telemetry.navigationTime ?? 0) > 0 ? Math.round(telemetry.navigationTime / 60) : null,\n` +
      `    realLeft: caFeedTrip && caFeedTrip.metres > 0 ? Math.round(caFeedTrip.metres) : null,\n` +
      `    realMinutes: caFeedTrip && caFeedTrip.minutes > 0 ? Math.round(caFeedTrip.minutes) : null,\n` +
      `    realArrive: caFeedTrip && caFeedTrip.minutes > 0 ? arriveAt : null,\n` +
      `    realScale: caHudRealScale() || null,\n`,
  },
  {
    name: 'HUD 转向距离改用真实米数',
    find: `  const { step, distance } = api.navigation.useGuidance();\n`,
    replace:
      `  const { step, distance } = api.navigation.useGuidance();\n` +
      `  const caGuideDistance = api.state.live(state => {\n` +
      `    try {\n` +
      `      const telemetry = state.telemetry;\n` +
      `      const node = step?.kind === 'turn' ? step.maneuver?.node : null;\n` +
      `      if (!telemetry || node == null || !(telemetry.navigationDistance > 0)) return null;\n` +
      `      const hit = caHudAlongNode(state, telemetry, node);\n` +
      `      return hit && hit.game >= 15 ? caHudText(hit.metres) : null;\n` +
      `    } catch { return null; }\n` +
      `  }) ?? distance;\n`,
  },
  {
    name: 'HUD 转向距离文本改用真实值',
    find: `  const [value, unit] = wpLaneMeasure(distance);\n`,
    replace: `  const [value, unit] = wpLaneMeasure(caGuideDistance);\n`,
  },
  {
    name: '路口放大图距离文本改用真实值',
    find: `  const junctionCard = dashboard ? null : wpH(WpJunctionCard, { step, distance, laneView: !!lanes, lanes: guide?.lanes ?? null });\n`,
    replace: `  const junctionCard = dashboard ? null : wpH(WpJunctionCard, { step, distance: caGuideDistance, laneView: !!lanes, lanes: guide?.lanes ?? null });\n`,
  },
  {
    name: 'HUD 无障碍标签改用真实转向距离',
    find: "    wpH('section', { className: 'wp-hud-turn', 'aria-label': step ? `${distance} ${instruction}` : '车道级巡航' },\n",
    replace: "    wpH('section', { className: 'wp-hud-turn', 'aria-label': step ? `${caGuideDistance} ${instruction}` : '车道级巡航' },\n",
  },
  {
    name: '仪表数据计算真实转向距离',
    find:
      `  const maneuver = next?.step?.kind === 'turn' ? next.step.maneuver : null;\n` +
      `  const arrive = next?.step?.kind === 'arrive';\n`,
    replace:
      `  const maneuver = next?.step?.kind === 'turn' ? next.step.maneuver : null;\n` +
      `  const arrive = next?.step?.kind === 'arrive';\n` +
      `  let caTurn = null;\n` +
      `  try {\n` +
      `    const hit = hasRoute && maneuver && maneuver.node != null ? caHudAlongNode(state, telemetry, maneuver.node) : null;\n` +
      `    if (hit && hit.game >= 15) caTurn = hit.metres;\n` +
      `  } catch {}\n`,
  },
  {
    name: '仪表数据附带真实转向距离',
    find:
      `    distance: Math.round(next?.distance ?? 0),\n` +
      `    towards: plate && /^\\d+$/.test(plate) ? \`\${plate} 号公路\` : plate,\n`,
    replace:
      `    distance: Math.round(next?.distance ?? 0),\n` +
      `    realDistance: caTurn,\n` +
      `    towards: plate && /^\\d+$/.test(plate) ? \`\${plate} 号公路\` : plate,\n`,
  },
  {
    name: '仪表服务区卡片距离改用真实米数',
    find: `      ? {kind:wpRouteStops.rest.kind,metres:wpRouteStops.scale > 0 ? Math.round(wpRouteStops.rest.metres*wpRouteStops.scale) : null} : null,\n`,
    replace: `      ? {kind:wpRouteStops.rest.kind,metres:Math.round(wpRouteStops.rest.metres)} : null,\n`,
  },
  {
    name: '仪表变道提示距离改用真实米数',
    find:
      `    advice: fresh && wpVoiceSeen.live ? { change: change ? { kind: change.kind, side: change.side, lanes: change.lanes, distance: change.distance ?? null,\n`,
    replace:
      `    advice: fresh && wpVoiceSeen.live ? { change: change ? { kind: change.kind, side: change.side, lanes: change.lanes, distance: change.realDistance ?? (change.distance == null ? null : Math.round(caHudRealAdvice(change.distance))),\n`,
  },
  {
    name: '收费站提示改用真实米数',
    find:
      `  if (toll?.booths?.length) {\n` +
      `    const scale = wpVoice && !wpVoice.current() ? null : toll.scale ?? wpVoice?.scale;\n` +
      `    return { metres: Number.isFinite(scale) && scale > 0.8 && scale < 40 ? toll.along * scale : null, toll };\n` +
      `  }\n` +
      `  const early = wpRouteToll;\n` +
      `  if (!early || performance.now() - early.at > 1500 || early.metres / Math.max(early.speed, 4) > 90 || !wpVoice?.current()) return null;\n` +
      `  return { metres: early.scale ? early.metres * early.scale : null, toll: null };\n`,
    replace:
      `  if (toll?.booths?.length) {\n` +
      `    return { metres: toll.along, toll };\n` +
      `  }\n` +
      `  const early = wpRouteToll;\n` +
      `  if (!early || performance.now() - early.at > 1500 || early.metres / Math.max(early.speed, 4) > 90 || !wpVoice?.current()) return null;\n` +
      `  return { metres: early.metres, toll: null };\n`,
  },
  {
    name: '服务区/收费站卡片改用真实米数',
    find:
      `  const scale = stops.scale, out = [];\n` +
      `  if (stops.toll && !hideToll) out.push({ ...stops.toll, shown: scale ? stops.toll.metres * scale : null });\n` +
      `  if (stops.rest) out.push({ ...stops.rest, routeId:stops.routeId, shown: scale ? stops.rest.metres * scale : null });\n`,
    replace:
      `  const out = [];\n` +
      `  if (stops.toll && !hideToll) out.push({ ...stops.toll, shown: stops.toll.metres });\n` +
      `  if (stops.rest) out.push({ ...stops.rest, routeId:stops.routeId, shown: stops.rest.metres });\n`,
  },
  {
    name: '变道提示距离改用真实米数',
    find:
      `    : [\`前方向\${side}变道\${lanes}\`, advice.distance != null && !advice.soon ? wpMeters(advice.distance) : advice.late ? '请尽快' : null];\n`,
    replace:
      `    : [\`前方向\${side}变道\${lanes}\`, advice.distance != null && !advice.soon ? wpMeters(advice.realDistance ?? caHudRealAdvice(advice.distance)) : advice.late ? '请尽快' : null];\n`,
  },
  {
    name: '靠边提示距离改用真实米数',
    find: `advice.distance != null && !advice.soon ? wpMeters(advice.distance) : \`走\${advice.outer ? '最' : ''}\${side}侧车道\``,
    replace: `advice.distance != null && !advice.soon ? wpMeters(advice.realDistance ?? caHudRealAdvice(advice.distance)) : \`走\${advice.outer ? '最' : ''}\${side}侧车道\``,
  },
  {
    name: '并线提示距离改用真实米数',
    find: `      : [\`向\${side}并线\`, advice.distance != null && !advice.soon ? wpMeters(advice.distance) : advice.late ? '请尽快' : null];\n`,
    replace: `      : [\`向\${side}并线\`, advice.distance != null && !advice.soon ? wpMeters(advice.realDistance ?? caHudRealAdvice(advice.distance)) : advice.late ? '请尽快' : null];\n`,
  },
  {
    name: '路口放大图按真实米数触发',
    find: `  const metres = api.state.live(state => maneuver && state.route?.distances ? Math.round(Math.max(0, (state.telemetry?.navigationDistance ?? 0) - (state.route.distances[maneuver.node] ?? 0)) / 5) * 5 : null);\n`,
    replace:
      `  const metres = api.state.live(state => {\n` +
      `    const telemetry = state.telemetry;\n` +
      `    if (!maneuver || !state.route || !telemetry || !(telemetry.navigationDistance > 0)) return null;\n` +
      `    try {\n` +
      `      const hit = caHudAlongNode(state, telemetry, maneuver.node);\n` +
      `      if (hit) return Math.round(hit.metres / 5) * 5;\n` +
      `    } catch {}\n` +
      `    const dist = state.route.distances;\n` +
      `    if (!Array.isArray(dist)) return null;\n` +
      `    const game = Math.max(0, (telemetry.navigationDistance ?? 0) - (dist[maneuver.node] ?? 0));\n` +
      `    const scale = caHudRealScale();\n` +
      `    return scale > 0 ? Math.round(game / scale / 5) * 5 : game;\n` +
      `  });\n`,
  },
  {
    name: 'HUD 油量续航改用真实公里',
    find:
      `  const detail = fuel ? \`续航约 \${api.ui.format.formatTripDistance(alert.range * 1000, text.decimal, mph)}\`\n`,
    replace:
      `  const detail = fuel ? \`续航约 \${api.ui.format.formatTripDistance(caHudRealKm(alert.range) * 1000, text.decimal, mph)}\`\n`,
  },
  {
    name: '语音指南计算真实转向距离与剩余公里',
    find:
      `    const next = id !== null ? api.navigation.guidanceOf(route.distances, route.maneuvers, state.routeNext, nav) : null;\n` +
      `    const sourceReady = !wpPluginBuild || !!wpLaneSource?.compatible;\n`,
    replace:
      `    const next = id !== null ? api.navigation.guidanceOf(route.distances, route.maneuvers, state.routeNext, nav) : null;\n` +
      `    let caRealGps = null, caRouteKm = nav / 1000;\n` +
      `    try {\n` +
      `      if (id !== null && telemetry && (telemetry.navigationDistance ?? 0) > 0) {\n` +
      `        const st = next?.step;\n` +
      `        if (st?.kind === 'turn' && st.maneuver?.node != null) {\n` +
      `          const hit = caHudAlongNode(state, telemetry, st.maneuver.node);\n` +
      `          if (hit) caRealGps = hit.metres;\n` +
      `        } else if (st?.kind === 'arrive') {\n` +
      `          const trip = caRealTrip(state, telemetry);\n` +
      `          if (trip && trip.metres > 0) caRealGps = trip.metres;\n` +
      `        }\n` +
      `        const tripAll = caRealTrip(state, telemetry);\n` +
      `        if (tripAll && tripAll.metres > 0) caRouteKm = tripAll.metres / 1000;\n` +
      `      }\n` +
      `    } catch {}\n` +
      `    const sourceReady = !wpPluginBuild || !!wpLaneSource?.compatible;\n`,
  },
  {
    name: '语音指南传入真实转向距离',
    find:
      `      routeId: routeKey, step: next?.step ?? null, then: next?.then ?? null, gps: next?.distance ?? 0,\n` +
      `      speed: Math.abs(telemetry?.speed ?? 0), scale,\n`,
    replace:
      `      routeId: routeKey, step: next?.step ?? null, then: next?.then ?? null, gps: next?.distance ?? 0, realGps: caRealGps,\n` +
      `      speed: Math.abs(telemetry?.speed ?? 0), scale,\n`,
  },
  {
    name: '语音剩余公里改用真实距离',
    find: `      brief: settings.brief, navKm: nav / 1000, ...road,\n`,
    replace: `      brief: settings.brief, navKm: caRouteKm, ...road,\n`,
  },
];

/** 液晶仪表页（baibu-cluster.js）行程显示：有真实字段就优先用，旧字段继续留给车道视图用。 */
const CLUSTER_BLOCK = `/* ${CLUSTER_MARK} — 百步液晶仪表的行程/变道显示优先用真实公里数（entry.js 写入的同口径字段）。 */
function caRealFeed(feed) {
  if (!feed || !(Number(feed.realLeft) > 0)) return feed;
  return { ...feed, left: feed.realLeft, minutes: Number(feed.realMinutes) > 0 ? feed.realMinutes : feed.minutes, arrive: feed.realArrive ?? feed.arrive };
}
function caRealAdvice(advice, feed) {
  if (!advice || !(Number(advice.distance) > 0)) return advice;
  if (Number(advice.realDistance) > 0) return { ...advice, distance: advice.realDistance };
  const game = Number(feed?.left), real = Number(feed?.realLeft);
  const ratio = game > 0 && real > 0 ? game / real : 19;
  return { ...advice, distance: advice.distance / ratio };
}
function caRealScale(feed) {
  const s = Number(feed?.realScale);
  if (s > 1.5 && s < 40) return s;
  const game = Number(feed?.left), real = Number(feed?.realLeft);
  const route = game > 0 && real > 0 ? game / real : 0;
  if (route > 1.5 && route < 40) return route;
  return 19;
}
function caRealRange(km, feed) {
  const v = Number(km);
  if (!Number.isFinite(v)) return null;
  const game = Number(feed?.left), real = Number(feed?.realLeft);
  const route = game > 0 && real > 0 ? game / real : 0;
  const scale = route > 1.5 && route < 40 ? route : caRealScale(feed);
  return v / scale;
}
let caOdoGame = null, caOdoReal = null;
function caRealOdo(odo, feed) {
  const game = Number(odo);
  if (!Number.isFinite(game)) return null;
  const scale = caRealScale(feed);
  if (caOdoGame === null || caOdoReal === null || game < caOdoGame - 0.001 || game - caOdoGame > 2000) {
    caOdoGame = game;
    caOdoReal = game / scale;
    return caOdoReal;
  }
  if (game > caOdoGame) {
    caOdoReal += (game - caOdoGame) / scale;
    caOdoGame = game;
  }
  return caOdoReal;
}
/* ${CLUSTER_MARK} end */
`;

/** @type {Patch[]} */
const CLUSTER_PATCHES = [
  {
    name: '插入真实行程归一化',
    find: `export function tripText(feed) {\n  if (!feed?.route) return '';\n  const parts = [];\n`,
    replace: `${CLUSTER_BLOCK}export function tripText(feed) {\n  if (!feed?.route) return '';\n  feed = caRealFeed(feed);\n  const parts = [];\n`,
  },
  {
    name: '行程两行显示改用真实公里数',
    find: `export function tripParts(feed) {\n  if (!feed?.route) return ['', ''];\n  const minutes = feed.minutes, rest = [];\n`,
    replace: `export function tripParts(feed) {\n  if (!feed?.route) return ['', ''];\n  feed = caRealFeed(feed);\n  const minutes = feed.minutes, rest = [];\n`,
  },
  {
    name: '转向卡片距离改用真实米数',
    find: `      const [value, unit] = guide.turn === 'arrive' && guide.distance < 15 ? ['', ''] : measure(guide.distance);\n`,
    replace:
      `      const caTurnMetres = Number(feed?.realDistance) > 0 ? feed.realDistance : guide.distance;\n` +
      `      const [value, unit] = guide.turn === 'arrive' && caTurnMetres < 15 ? ['', ''] : measure(caTurnMetres);\n`,
  },
  {
    name: '变道提示兜底改用真实米数',
    find: `    const adviceNow = !route && feed?.v === 3 ? null : cabAdvice ? cabAdvice.change : info?.change;\n`,
    replace: `    const adviceNow = !route && feed?.v === 3 ? null : cabAdvice ? cabAdvice.change : caRealAdvice(info?.change, feed);\n`,
  },
  {
    name: '路口放大图按真实米数触发',
    find: `    const metres = Math.round((guide?.distance ?? 0) / 5) * 5;\n`,
    replace:
      `    const caJunctionMetres = Number(feed?.realDistance) > 0 ? feed.realDistance : guide?.distance ?? 0;\n` +
      `    const metres = Math.round(caJunctionMetres / 5) * 5;\n`,
  },
  {
    name: '仪表里程表改用真实公里',
    find: `    text(odo, Number.isFinite(cluster.odo) ? \`\${Math.round(mph ? cluster.odo / 1.609344 : cluster.odo).toLocaleString('zh-CN')} \${mph ? 'mi' : 'km'}\` : '');\n`,
    replace:
      `    const caOdo = caRealOdo(cluster.odo, feed);\n` +
      `    text(odo, caOdo !== null ? \`\${Math.round(mph ? caOdo / 1.609344 : caOdo).toLocaleString('zh-CN')} \${mph ? 'mi' : 'km'}\` : '');\n`,
  },
  {
    name: '仪表续航改用真实公里',
    find: `    text(fuelValue, Number.isFinite(cluster.range) ? \`\${Math.round(mph ? cluster.range / 1.609344 : cluster.range)} \${mph ? 'mi' : 'km'}\` : '');\n`,
    replace:
      `    const caRange = caRealRange(cluster.range, feed);\n` +
      `    text(fuelValue, caRange !== null ? \`\${Math.round(mph ? caRange / 1.609344 : caRange)} \${mph ? 'mi' : 'km'}\` : '');\n`,
  },
];

/**
 * 车道视图（westplay-lane-planner.js）：变道提示原先把几何米数按 GPS 比例放大成游戏米数；
 * 保留 distance 原字段（报站让路预测与兼容用），额外带上真实几何米数 realDistance 供显示。
 * @type {Patch[]}
 */
const LANES_PATCHES = [
  {
    name: '变道提示附带真实米数',
    find:
      `    return { kind: 'change', side, lanes, distance: scale ? Math.round(distance * scale) : null, soon: distance <= 25, late, eager: !!eager,\n` +
      `      against: signal !== 0 && signal !== side, drop: !!plan.change.drop, slip: !!plan.change.slip, end: plan.change.drop ? plan.change.end ?? null : null };\n`,
    replace:
      `    /* ${LANES_MARK} — 变道提示附带真实几何米数（显示用；distance 原字段保留）。 */\n` +
      `    return { kind: 'change', side, lanes, distance: scale ? Math.round(distance * scale) : null, realDistance: Math.round(distance), soon: distance <= 25, late, eager: !!eager,\n` +
      `      against: signal !== 0 && signal !== side, drop: !!plan.change.drop, slip: !!plan.change.slip, end: plan.change.drop ? plan.change.end ?? null : null };\n`,
  },
  {
    name: '靠边提示附带真实米数',
    find:
      `  if (plan?.keep && !(plan.keep.distance > plan.keep.notice)) return { kind: 'keep', side: plan.keep.side, lanes: 1,\n` +
      `    distance: scale ? Math.round(plan.keep.distance * scale) : null, soon: plan.keep.distance <= 25, outer: outermost(guide, plan.keep.side) };\n`,
    replace:
      `  if (plan?.keep && !(plan.keep.distance > plan.keep.notice)) return { kind: 'keep', side: plan.keep.side, lanes: 1,\n` +
      `    distance: scale ? Math.round(plan.keep.distance * scale) : null, realDistance: Math.round(plan.keep.distance), soon: plan.keep.distance <= 25, outer: outermost(guide, plan.keep.side) };\n`,
  },
];

/**
 * 每个目标文件一份补丁规格（语音协作 + 真实公里数 HUD + 液晶仪表 + 车道视图变道距离）。
 * stampName 是各自的指纹文件；备份统一用 <file>.ca-orig。
 */
const SPECS = [
  {
    id: 'voice',
    file: VOICE_FILE,
    mark: MARK,
    oldMarks: OLD_MARKS,
    stampName: 'voice-bus-patch.json',
    patches: PATCHES,
  },
  {
    id: 'hud',
    file: HUD_FILE,
    mark: HUD_MARK,
    oldMarks: OLD_HUD_MARKS,
    stampName: 'hud-real-patch.json',
    patches: HUD_PATCHES,
  },
  {
    id: 'cluster',
    file: CLUSTER_FILE,
    mark: CLUSTER_MARK,
    oldMarks: OLD_CLUSTER_MARKS,
    stampName: 'cluster-real-patch.json',
    patches: CLUSTER_PATCHES,
  },
  {
    id: 'lanes',
    file: LANES_FILE,
    mark: LANES_MARK,
    oldMarks: ['ca-real-dist-lanes v1'],
    stampName: 'lanes-real-patch.json',
    patches: LANES_PATCHES,
  },
];

/**
 * 每个被补丁改到的百步文件（语音 / HUD / 液晶仪表 / 车道视图）。
 * 卸载脚本等外部调用方只认这份清单，不再各自手抄文件名、标记与指纹文件名。
 */
export const PATCH_FILES = Object.freeze(
  SPECS.map((spec) =>
    Object.freeze({
      id: spec.id,
      file: spec.file,
      mark: spec.mark,
      oldMarks: Object.freeze([...spec.oldMarks]),
      stampName: spec.stampName,
    }),
  ),
);

/** 同目录临时文件 → rename 覆盖：写一半失败也不会把目标文件截断。 */
/** @param {string} file @param {string} data */
async function writeAtomic(file, data) {
  const tmp = `${file}.ca-tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, data, 'utf8');
    await rename(tmp, file);
  } catch (error) {
    try {
      await unlink(tmp);
    } catch {
      /* 临时文件没写出来 */
    }
    throw error;
  }
}

/** @param {string} from @param {string} to */
async function copyAtomic(from, to) {
  const tmp = `${to}.ca-tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await copyFile(from, tmp);
    await rename(tmp, to);
  } catch (error) {
    try {
      await unlink(tmp);
    } catch {
      /* 临时文件没写出来 */
    }
    throw error;
  }
}

/**
 * 不带 --target 时找百步插件目录：显式 WESTPLAY_DIR → 与插件同级的 baibu → 注册表 / 常见路径。
 * 找不到返回 null（不退回任何写死的开发机路径）。
 * @param {string} baseDir
 */
async function locateBaibuDir(baseDir) {
  const envDir = process.env.WESTPLAY_DIR;
  if (envDir) {
    const candidate = path.join(path.resolve(envDir), 'ui', 'plugins', 'baibu');
    if (await exists(path.join(candidate, VOICE_FILE))) return candidate;
  }
  /** 插件被复制到 <WestPlay>/ui/plugins/coachannouncer 后，百步就是同级目录。 */
  const siblingDir = path.resolve(baseDir, '../../baibu');
  if (await exists(path.join(siblingDir, VOICE_FILE))) return siblingDir;
  const installed = await findInstalledWestPlay({ env: false });
  if (installed) {
    const candidate = path.join(installed.root, 'ui', 'plugins', 'baibu');
    if (await exists(path.join(candidate, VOICE_FILE))) return candidate;
  }
  return null;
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

/** @param {string} stampDir @param {string} name */
function stampPathIn(stampDir, name) {
  return path.join(stampDir, name);
}

/**
 * 计算一个文件的补丁计划（不写文件）。
 * @param {Patch[]} patches
 * @param {string} original
 * @param {string} eol
 * @returns {{ok: boolean, patched?: string, report?: string[], fail?: {name: string, count: number, find: string}}}
 */
function planReplacements(patches, original, eol) {
  /** @param {string} text */
  const fit = (text) => (eol === '\n' ? text : text.split('\n').join(eol));
  let patched = original;
  const report = [];
  for (const patch of patches) {
    const found = hits(patched, fit(patch.find));
    if (found.length !== 1) {
      return { ok: false, fail: { name: patch.name, count: found.length, find: patch.find } };
    }
    patched = patched.replace(fit(patch.find), fit(patch.replace));
    report.push(`  ✓ ${patch.name}`);
  }
  return { ok: true, patched, report };
}

/**
 * 运行补丁逻辑（安装器 exe 与 patch-baibu.mjs 共用）。
 * 同一目录下存在 westplay-lane-voice.js / entry.js 时会同时处理对应补丁。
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
  /** @type {string} */
  let dir;
  if (targetArg >= 0) {
    dir = path.dirname(path.resolve(argv[targetArg + 1]));
  } else {
    const located = await locateBaibuDir(baseDir);
    if (!located) {
      console.error(`找不到百步地图插件目录（<WestPlay>\\ui\\plugins\\baibu\\${VOICE_FILE}）。`);
      console.error('如果这台机器没有安装百步地图，就不需要打这个补丁；报站插件可以独立运行。');
      console.error('百步装在别处时用 --target 指定 ' + VOICE_FILE + ' 的完整路径，或用环境变量 WESTPLAY_DIR 指定 WestPlay 目录。');
      return 2;
    }
    dir = located;
  }
  const version = await readBaibuVersion(dir);
  const stampDir = (await exists(path.join(dir, '.install'))) ? path.join(dir, '.install') : dir;

  /**
   * @typedef {{
   *   spec: (typeof SPECS)[number],
   *   file: string,
   *   backup: string,
   *   stamp: string,
   * }} Entry
   */
  /** @type {Entry[]} */
  const entries = [];
  for (const spec of SPECS) {
    const file = path.join(dir, spec.file);
    if (await exists(file)) {
      entries.push({ spec, file, backup: `${file}.ca-orig`, stamp: stampPathIn(stampDir, spec.stampName) });
    }
  }
  if (entries.length === 0) {
    console.error(`找不到目标文件：${path.join(dir, VOICE_FILE)}`);
    if (targetArg < 0) {
      console.error('百步插件目录里没有可打补丁的文件；如果目标在别处，用 --target 指定。');
    }
    return 2;
  }

  if (restore) {
    let anyMarked = false;
    for (const entry of entries) {
      const marks = [entry.spec.mark, ...entry.spec.oldMarks];
      const current = await readFile(entry.file, 'utf8');
      const marked = marks.some((mark) => current.includes(mark));
      if (!marked) continue;
      anyMarked = true;
      if (!(await exists(entry.backup))) {
        console.error(`没有备份可还原：${entry.backup}`);
        return 2;
      }
      // 备份必须与上次打补丁记录的"原文"一致；不一致说明它是百步升级前遗留的旧备份，
      // 还原会把新版本百步换成旧版本文件——拒绝还原，避免静默降级。
      let recorded = null;
      try {
        if (await exists(entry.stamp)) recorded = JSON.parse(await readFile(entry.stamp, 'utf8'));
      } catch {
        recorded = null;
      }
      if (recorded && typeof recorded.before === 'string') {
        const backupText = await readFile(entry.backup, 'utf8');
        if (sha256(backupText) !== recorded.before) {
          console.error('备份与补丁指纹不一致（备份可能来自旧版本百步），拒绝还原以免降级。');
          console.error(`  备份：${entry.backup}`);
          console.error(`  指纹：${entry.stamp}`);
          console.error('处置：用百步安装器重装该插件，或对当前原文重新打补丁。');
          return 4;
        }
      }
      if (dry) {
        console.log(`[dry] 将从备份还原：${entry.file} ← ${entry.backup}`);
        continue;
      }
      await copyAtomic(entry.backup, entry.file);
      try {
        await unlink(entry.stamp);
      } catch {
        /* 指纹文件本来就不存在 */
      }
      console.log(`已还原：${entry.file}`);
      console.log(`来源：${entry.backup}`);
    }
    if (!anyMarked) {
      console.log(
        `${dry ? '[dry] ' : ''}目标文件没有补丁标记（可能百步升级已覆盖补丁），无需还原：${entries[0].file}`,
      );
      return 0;
    }
    return 0;
  }

  /** @type {Array<{entry: Entry, original: string, patched: string, report: string[], oldMark: string | undefined}>} */
  const plans = [];
  /** @type {Entry[]} */
  const skipped = [];
  for (const entry of entries) {
    const onDisk = await readFile(entry.file, 'utf8');
    const currentMarked = onDisk.includes(entry.spec.mark);
    // 指纹记录了上次打补丁时的百步版本：版本变了说明补丁可能打在旧版文件上，
    // 与旧标记升级同一路径——先从 .ca-orig 还原官方原文再重打（备份必须与指纹一致）。
    let recorded = null;
    if (currentMarked) {
      try {
        if (await exists(entry.stamp)) recorded = JSON.parse(await readFile(entry.stamp, 'utf8'));
      } catch {
        recorded = null;
      }
    }
    const stampedVersion = recorded && typeof recorded.baibuVersion === 'string' ? recorded.baibuVersion : '';
    const versionChanged = currentMarked && !!stampedVersion && !!version && stampedVersion !== version;
    if (currentMarked && !versionChanged) {
      skipped.push(entry);
      continue;
    }
    // 旧版补丁（或百步版本变化后仍带旧标记）：锚点仍在，直接打会重复插入一段。用 .ca-orig 还原到官方原文后重打。
    let original = onDisk;
    const oldMark = versionChanged ? entry.spec.mark : entry.spec.oldMarks.find((mark) => onDisk.includes(mark));
    if (versionChanged) {
      if (!(await exists(entry.backup))) {
        console.error(`检测到百步版本变化（指纹 ${stampedVersion} → 当前 ${version}），但没有备份可以还原：${entry.backup}`);
        console.error('请用百步安装器重装该插件，或手工删除文件里的旧补丁段。');
        return 4;
      }
      const backupText = await readFile(entry.backup, 'utf8');
      if (typeof recorded.before === 'string' && sha256(backupText) !== recorded.before) {
        console.error('备份与补丁指纹不一致（备份可能来自旧版本百步），拒绝还原以免降级。');
        console.error(`  备份：${entry.backup}`);
        console.error(`  指纹：${entry.stamp}`);
        return 4;
      }
      original = backupText;
      console.log(`检测到百步版本变化（指纹 ${stampedVersion} → 当前 ${version}），先从备份还原再打新版`);
    } else if (oldMark) {
      if (!(await exists(entry.backup))) {
        console.error(`检测到旧补丁（${oldMark}），但没有备份可以还原：${entry.backup}`);
        console.error('请用百步安装器重装该插件，或手工删除文件里的旧补丁段。');
        return 4;
      }
      original = await readFile(entry.backup, 'utf8');
      console.log(`检测到旧补丁（${oldMark}），先从备份还原再打新版`);
    }
    const eol = onDisk.includes('\r\n') ? '\r\n' : '\n';
    const plan = planReplacements(entry.spec.patches, original, eol);
    if (!plan.ok || plan.patched === undefined) {
      const fail = plan.fail ?? { name: '未知', count: 0, find: '' };
      console.error(`替换点「${fail.name}」命中 ${fail.count} 处（要求恰好 1 处）：${entry.file}`);
      console.error('百步可能已经改过这几行，补丁没有写入任何内容。请人工核对：');
      console.error(fail.find);
      return 3;
    }
    plans.push({ entry, original, patched: plan.patched, report: plan.report ?? [], oldMark });
  }

  if (plans.length === 0) {
    for (const entry of skipped) {
      console.log(`已打过（${entry.spec.mark}），跳过。目标：${entry.file}`);
    }
    console.log(`百步版本：${version ?? '未知'}${versionNote(version)}`);
    return 0;
  }

  for (const plan of plans) {
    console.log(`${dry ? '[dry] 将修改' : '将修改'}：${plan.entry.file}`);
    console.log(`  百步版本：${version ?? '未知'}${versionNote(version)}`);
    console.log(plan.report.join('\n'));
    console.log(`  SHA-256 ${sha256(plan.original).slice(0, 16)} → ${sha256(plan.patched).slice(0, 16)}`);
  }
  for (const entry of skipped) {
    console.log(`已打过（${entry.spec.mark}），跳过。目标：${entry.file}`);
  }
  console.log(`百步版本：${version ?? '未知'}${versionNote(version)}`);

  if (dry) {
    console.log('\n[dry] 未写入任何文件。');
    return 0;
  }

  // 写入阶段：每个文件先备份再临时写+重命名；任一文件失败就把本次已写的文件回滚，
  // 避免四个文件只打了一半（HUD 打了、语音没打，行为不一致）。
  /** @type {Array<{entry: Entry, original: string, previousStamp: string | null}>} */
  const written = [];
  try {
    for (const plan of plans) {
      const { entry } = plan;
      if (plan.oldMark) {
        // 旧补丁文件：original 刚从备份还原，备份本身就是这次要保留的原文。
        console.log(`备份已存在，保留：${entry.backup}`);
      } else {
        // 无补丁原文（首次打，或百步升级后打新版）：备份必须与当前原文同步，
        // 否则百步升级后 --restore 会把旧版本文件写回去。
        const previous = (await exists(entry.backup)) ? await readFile(entry.backup, 'utf8') : null;
        if (previous === null) {
          await copyAtomic(entry.file, entry.backup);
          console.log(`原始文件已备份：${entry.backup}`);
        } else if (previous !== plan.original) {
          await copyAtomic(entry.file, entry.backup);
          console.log(`备份已更新为当前原文：${entry.backup}`);
        } else {
          console.log(`备份已存在且与原文一致，保留：${entry.backup}`);
        }
      }
      const previousStamp = (await exists(entry.stamp)) ? await readFile(entry.stamp, 'utf8') : null;
      await writeAtomic(entry.file, plan.patched);
      written.push({ entry, original: plan.original, previousStamp });
      await mkdir(path.dirname(entry.stamp), { recursive: true });
      const stampText = `${JSON.stringify(
        {
          protocol: 1,
          mark: entry.spec.mark,
          baibuVersion: version,
          file: path.basename(entry.file),
          before: sha256(plan.original),
          after: sha256(plan.patched),
          at: new Date().toISOString(),
        },
        null,
        2,
      )}\n`;
      await writeAtomic(entry.stamp, stampText);
      console.log(`指纹已记录：${entry.stamp}`);
    }
  } catch (error) {
    for (const item of written.reverse()) {
      try {
        await writeAtomic(item.entry.file, item.original);
      } catch {
        /* 回滚尽力而为：备份 .ca-orig 仍在，可手动还原 */
      }
      try {
        if (item.previousStamp === null) await unlink(item.entry.stamp);
        else await writeAtomic(item.entry.stamp, item.previousStamp);
      } catch {
        /* 指纹文件回滚失败不影响文件原文 */
      }
    }
    console.error(`写入失败，已回滚本次修改的文件：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  console.log('\n完成。彻底退出 westplay.exe 再重新打开，补丁才会生效。');
  console.log(`回滚：${restoreHint}`);
  return 0;
}
