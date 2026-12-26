// @ts-check
/**
 * 车机应用入口。
 *
 * activate 必须在 5 秒内 resolve（宿主内部 Promise.race 超时，超时整体回滚），
 * 所以这里不做任何 fetch / 磁盘等待；音频探活全部延后到第一次播报。
 *
 * 装配顺序：适配宿主 → 读设置 → 起声音/百步协作 → 起播报 → 订阅实时状态 → 注册应用。
 * 播报引擎不依赖界面：不打开应用也照常播。
 */

import { adapt, safeJson } from './adapter.js';
import { readTrip } from './trip.js';
import { createRealDistance } from './realdistance.js';
import { createPlaceNames, createStopFallback } from './places.js';
import { createCities } from './cities.js';
import { createAnnouncer } from './announcer.js';
import {
  durationOf,
  clamp,
  SETTING_DEFAULTS,
  normalizeKinds,
  APPROACH_MIN,
  APPROACH_MAX,
  VOLUME_MIN,
  VOLUME_MAX,
  YIELD_MODES,
} from './config.js';
import { createShare } from './coop.js';
import { createTripDiag } from './diag.js';
import { createAudio } from './audio.js';
import { createBaibu } from './baibu.js';
import { createAppPage } from './ui/app.js';
import { VERSION } from './version.js';

const APP_ID = 'coachannouncer';
const APP_NAME = '客运报站';
const LAUNCHER = 12;
/** 界面右上角会显示这个号；实机没变就说明还跑着旧包。单点在 plugin.json → version.js。 */
const BUILD = VERSION;

/** 提示音 chime.ogg 实测约 0.59 s，占麦按 0.8 s 计（含淡出余量）。 */
const CHIME_MS = 800;

/**
 * 路线短暂清空的宽限（ms）。宿主重算路线时 state.route 会空 1~2 帧（实机 12-22 20:00:45 约 0.26 s），
 * 不能立刻当成行程结束清空状态，否则欢迎语、下一站会整段重播。宽限过后仍没路线才真正收口。
 */
const TRIP_GAP_MS = 1500;

/** @param {ReturnType<typeof adapt>} api */
function loadSettings(api) {
  const rawVolume = Number(api.storage.get('volume', SETTING_DEFAULTS.volume));
  const volume = Number.isFinite(rawVolume) ? clamp(rawVolume, VOLUME_MIN, VOLUME_MAX) : SETTING_DEFAULTS.volume;
  const rawApproach = Number(api.storage.get('approachMetres', SETTING_DEFAULTS.approachMetres));
  const approach = Number.isFinite(rawApproach)
    ? clamp(rawApproach, APPROACH_MIN, APPROACH_MAX)
    : SETTING_DEFAULTS.approachMetres;
  const yieldMode = String(api.storage.get('voiceYield', SETTING_DEFAULTS.voiceYield));
  return {
    auto: api.storage.get('auto', SETTING_DEFAULTS.auto) !== false,
    volume,
    approachMetres: Math.round(approach),
    voiceYield: YIELD_MODES.includes(yieldMode) ? yieldMode : SETTING_DEFAULTS.voiceYield,
    welcome: api.storage.get('welcome', SETTING_DEFAULTS.welcome) === true,
    realDistance: api.storage.get('realDistance', SETTING_DEFAULTS.realDistance) !== false,
    kinds: normalizeKinds(api.storage.get('kinds', null)),
  };
}

/**
 * @param {unknown} raw
 * @param {{coopCheckMs?: number, tripGapMs?: number}} [options] 测试用：缩短协作自检 / 路线空档宽限的等待
 * @returns {() => void}
 */
export function activate(raw, options = {}) {
  const api = adapt(raw);
  api.log(`启动 · version=${api.version} compatible=${api.compatible} build=${BUILD}`);
  api.log(`宿主能力 ${safeJson(api.probe())}`);

  const settings = loadSettings(api);
  const realDistance = createRealDistance({
    getMap: api.mapCurrent,
    hasMap: () => !!api.map,
    log: api.log,
    // 区域记忆（实测比例按粗粒度区域持久化）存在宿主 storage，下次冷启动直接沿用。
    storage: api.storage,
  });
  const baibu = createBaibu();
  const audio = createAudio(api, {
    log: api.log,
    // 宿主的 duck 只有一个开关，百步也在用。它还在说话时我们先别松，
    // 否则音乐会在导航念到一半时被掀起来——这一步只是错开，不是压它。
    shouldDeferRelease: () => baibu.speaking().busy,
  });

  /** @type {Set<(snapshot: any) => void>} */
  const listeners = new Set();
  /** @type {any} */
  let view = {};
  /**
   * 百步协作状态：pending 检测中 / enabled 事实信号生效 / stale 百步在跑但补丁没生效
   * （多半是百步升级覆盖了补丁）/ none 未检测到百步 / lost 信号中途断了。
   * @type {'pending'|'enabled'|'stale'|'none'|'lost'}
   */
  let voiceState = 'pending';
  /** 进入"未生效/中断"之前是否成功过：决定日志与界面提示的措辞。 */
  let voiceEverOn = false;

  const snapshot = () => ({
    ...view,
    auto: settings.auto,
    volume: settings.volume,
    approachMetres: settings.approachMetres,
    voiceYield: settings.voiceYield,
    welcome: settings.welcome,
    realDistance: settings.realDistance,
    kinds: { ...settings.kinds },
    // 应用内诊断卡片用：协作状态、百步运行/语音、当前回退比例。
    coop: voiceState,
    baibuRunning: baibu.running(),
    baibuVoice: baibu.label(),
    scaleValue: realDistance.scale(),
  });

  const emit = () => {
    const value = snapshot();
    for (const listener of listeners) {
      try {
        listener(value);
      } catch {
        /* 一个订阅者出错不影响其他人 */
      }
    }
  };

  /**
   * 音量分两档，不再固定压到 0.68：
   *   - 常态：按用户设置（百步是满音量，我们再压就听不清报站了）；
   *   - 真的叠在一起（让路超时那一瞬间）：0.5，让它先说。
   * 压的是我们自己，不是百步——宿主压不到它的语音图。
   * @param {boolean} overlap
   */
  const volumeFor = (overlap) => {
    if (settings.voiceYield === 'never') return clamp(settings.volume, VOLUME_MIN, VOLUME_MAX);
    if (overlap) return clamp(settings.volume * 0.5, VOLUME_MIN, VOLUME_MAX);
    return clamp(settings.volume, VOLUME_MIN, VOLUME_MAX);
  };

  /**
   * 协作协议写端（单点在 coop.js）：把自己的"正在说话"写给百步补丁看。
   * 补丁读到 until 在未来时，会把 lane/place/info/alert 这几类提示推后最多 2 秒；
   * 转向指令（priority 0/1）永远不推后——导航不能迟到。
   * begin/end 用令牌配对，被新一条顶掉时旧 finally 不会抹掉新一条的 until。
   */
  const share = createShare();

  /**
   * 协作自检。启动 5 秒后才首次判定——百步要跑一帧 tick 才会写第一次信号，
   * 太早判定会把"还没开始"误报成"补丁没打"。只在状态变化时打一行。
   */
  const startedAt = Date.now();
  const coopCheckMs = Number.isFinite(Number(options?.coopCheckMs)) ? Math.max(0, Number(options.coopCheckMs)) : 5000;
  const checkVoiceBus = () => {
    if (Date.now() - startedAt < coopCheckMs) return;
    const shared = baibu.shared();
    /** @type {'enabled'|'stale'|'none'} */
    const next = shared ? 'enabled' : baibu.detected() ? 'stale' : 'none';
    const prev = voiceState;
    // 归一化后的状态：一旦启用过，掉线后就停在 lost，恢复前每 tick 都还是 lost——
    // 日志只认真正的状态变化，不能拿原始 next 比较（否则掉线期间每 250 ms 刷一行「信号中断」）。
    const resolved = prev === 'pending' || next === 'enabled' ? next : voiceEverOn ? 'lost' : next;
    if (resolved === prev) return;
    voiceState = resolved;
    if (next === 'enabled') voiceEverOn = true;
    if (prev === 'pending') {
      if (next === 'enabled') {
        api.log('百步协作 已启用（事实信号）');
      } else if (next === 'stale') {
        api.log('百步协作 未生效 · 退回预测（百步可能已升级，运行 patch-baibu.cmd 重打补丁后重启 WestPlay）');
      } else {
        api.log('未检测到百步地图，语音协作跳过（报站照常）');
      }
      return;
    }
    api.log(next === 'enabled' ? '百步协作 已启用（事实信号）' : '百步协作 信号中断 · 退回预测');
  };

  /**
   * 让路判定：auto 用百步的播报时机预测（跨过 40/14/4 秒窗口），
   * always 只在确认百步语音关闭时播，never 完全不检测。
   * 进出"让路"各打一行（只在边沿打），事后能看出是它真在说话，还是我们把状态当事件了。
   */
  let lastYield = false;
  /**
   * @param {boolean} busy
   * @param {string} detail
   */
  const noteYield = (busy, detail) => {
    if (busy === lastYield) return;
    lastYield = busy;
    api.log(busy ? `让路开始 · ${detail}` : '让路结束 · 可以说话');
  };
  const shouldYield = () => {
    if (settings.voiceYield === 'never') return { yield: false, reason: 'off' };
    if (settings.voiceYield === 'always') {
      // 没装百步（或百步没在跑）就没有导航语音可让；否则会把自己一直判成让路，
      // 每条播报白等 8 秒超时才播出。
      if (!baibu.active()) {
        noteYield(false, 'baibu-absent');
        return { yield: false, reason: 'baibu-absent' };
      }
      if (baibu.settings().voice === false) {
        noteYield(false, 'baibu-voice-off');
        return { yield: false, reason: 'baibu-voice-off' };
      }
      noteYield(true, 'always · 百步在跑且语音开着');
      return { yield: true, reason: 'always' };
    }
    const verdict = baibu.speaking();
    if (verdict.busy !== lastYield) {
      // 事实信号只告诉"它忙/在播"，没有"下一句几秒后开口"的预测；直接写它正在做什么，
      // 别再打一个容易误解的「它下一句 未知」。
      const why =
        verdict.reason === 'baibu-voice'
          ? verdict.playing === false
            ? '它有待播'
            : '它正在说'
          : `它下一句 ${typeof verdict.nextIn === 'number' ? `${(verdict.nextIn / 1000).toFixed(1)}s` : '未知'}`;
      noteYield(verdict.busy, `${verdict.reason} · ${why}`);
    }
    return { yield: verdict.busy, reason: verdict.reason, nextIn: verdict.nextIn, playing: verdict.playing };
  };

  const announcer = createAnnouncer({
    log: api.log,
    approachMetres: settings.approachMetres,
    welcome: settings.welcome,
    kinds: settings.kinds,
    shouldYield,
    onView: (next) => {
      view = next;
      emit();
    },
    onSilence: () => audio.stop(80),
    speak: async (kind, name) => {
      // 说多长由状态机算好（formFor）：full / core / name。
      // 这里只负责编排和音量，不再自己判一遍——两处判断迟早会漂移。
      const verdict = baibu.speaking();
      const parts = audio.sequenceFor(kind, name.slug, { form: name.form, via: name.via });
      const token = share.begin(durationOf(kind, name.form), kind, name.form);
      try {
        // 把 playSequence 的结果（true 播完 / false 片段缺失、播放失败或被取消）交回状态机，
        // 否则真实的播放失败会被当成正常播完，日志里只剩一行带路径的「片段缺失」。
        return await audio.playSequence(parts, {
          volume: volumeFor(verdict.busy),
          // 播报途中百步一开口就暂停自己、它说完接着播：转向指令永不推后，只能我们让。
          shouldPause: () => baibu.speakingNow(),
        });
      } finally {
        share.end(token, kind, name.form);
      }
    },
  });

  if (!settings.auto) announcer.setEnabled(false);

  // 实时状态：host store 有 subscribe 就用推送，没有就 250 ms 轮询（adapter 已兜底）。
  const placeNames = createPlaceNames(api, { log: api.log, storage: api.storage });
  /**
   * 坐标 → 城市 slug。这是站名兜底的主路：地图 places 给的是本地化中文（"希洪"），
   * 中文 slugify 之后是空串，对不上 gijon.ogg；而这张表与 route.nodes 同一套坐标。
   */
  const cities = createCities({ maxMetres: 5000 });
  const stopFallback = createStopFallback({ cities, placeNames, log: api.log });
  const diag = createTripDiag({
    log: api.log,
    map: api.map,
    mapCurrent: () => api.map?.current?.(),
    cabinStore: api.cabinStore,
    // 完整字段诊断默认只打本次启动第一单；把设置 diag 设为 true 可每单都打（排查用）。
    verbose: api.storage.get('diag', false) === true,
  });
  const tripGapMs = Number.isFinite(Number(options?.tripGapMs)) ? Math.max(0, Number(options.tripGapMs)) : TRIP_GAP_MS;
  /** 路线空档宽限定时器：空档内路线回来则取消。 @type {ReturnType<typeof setTimeout> | null} */
  let tripGapTimer = null;
  /** 最近一次有效行程：用来判断空档前后是不是同一腿。 @type {ReturnType<typeof readTrip>} */
  let heldTrip = null;
  /** 段号与段数都已下发（不是段未知的 0/0 / -1/0）。 @param {any} t */
  const stageKnown = (t) => (Number(t?.stageCount) || 0) > 0 && Number(t?.stageIndex ?? -1) >= 0;
  /**
   * 空档前后是否仍是同一腿（同单、同段、同目标站、同终点）。
   * 路线重算后 routeKey / 节点数会变，但 stage/target/stopKey/destSlug 不变；换段或换单会变。
   * 段信息（schedule.stages）晚到会从「未知 0/0」补全成「第 1 段 1/1」，属于同一腿补全，
   * 不是换段——否则会在路线中途误报「行程结束」并重播欢迎语（实机 12-23 11:34:36）。
   * @param {any} a @param {any} b
   */
  const sameLeg = (a, b) => {
    if ((a.routeId ?? '') !== (b.routeId ?? '')) return false;
    const aKnown = stageKnown(a);
    const bKnown = stageKnown(b);
    if (aKnown && bKnown) {
      return (
        a.stageIndex === b.stageIndex &&
        a.stageCount === b.stageCount &&
        a.stopKey === b.stopKey &&
        a.destSlug === b.destSlug
      );
    }
    // 段信息晚到（0/0 → 第 1 段）：终点名可能从路线末端兜底换成整线终点，不能拿 destSlug 判换单；
    // 只认同路线、同站数与站序，且已补全段信息的一侧必须是首段，否则就是中途换段。
    if (aKnown && a.stageIndex !== 0) return false;
    if (bKnown && b.stageIndex !== 0) return false;
    if (aKnown || bKnown) return a.stopCount === b.stopCount && a.stopIndex === b.stopIndex;
    return a.stopKey === b.stopKey && a.destSlug === b.destSlug;
  };
  /**
   * 是否仍是同一订单（同一条班次）的另一腿：同单、段数未变（或未知）、段号没回退、终点不变。
   * 多段班次换段（如 1/2 → 2/2）时路线几何会变、目标站也会变（sameLeg 为 false），
   * 但欢迎语整单只播一次，不能让 main 先 tick(null) 把欢迎语记录清掉重播；
   * 换段竞态（宿主先推段号、旧路线还在）交给 announcer 的换段挂起处理。
   *
   * 不能要求 stopCount 相等：route.coachStops 是剩余站点表，换一段会递减
   * （实机 12-24 12:16/12:29/12:43：站数 4→3→2→1，每换一段都被当成新单重播欢迎语）。
   * 只要求站数没有变多，并用整条线路终点 destSlug 兜住换单。
   * @param {any} a @param {any} b
   */
  const sameOrder = (a, b) => {
    if ((a.routeId ?? '') !== (b.routeId ?? '')) return false;
    if (b.stageIndex < a.stageIndex) return false;
    if (a.stageCount > 0 && b.stageCount > 0 && a.stageCount !== b.stageCount) return false;
    if (b.stopCount > a.stopCount) return false;
    if (a.destSlug && b.destSlug && a.destSlug !== b.destSlug) return false;
    return true;
  };
  /** 空档超时：确认路线没了，才按真正的「行程结束」收口。 */
  const endTripNow = () => {
    tripGapTimer = null;
    heldTrip = null;
    diag(null, null);
    announcer.tick(null);
    checkVoiceBus();
  };
  const stopLive = api.watchLive((state) => {
    try {
      const trip = readTrip(state, settings.realDistance ? realDistance : null);
      // 每次 tick 都试着预热地图 places：地图数据可能晚几秒才就绪，就绪后只拉一次。
      // 不挂在"站名是否为空"上，否则永远没机会验证它到底能不能拉上。
      placeNames.warm();
      // 宿主没给站名表（schedule.stages 空）时，用终点坐标兜底（缓存逻辑在 places.js）。
      stopFallback(state, trip);
      if (!trip) {
        if (!heldTrip) {
          diag(state, null);
          announcer.tick(null);
          checkVoiceBus();
          return;
        }
        // 路线短暂清空（重算 / 换段前的空帧）：先不动状态，等路线回来或宽限超时。
        if (!tripGapTimer) tripGapTimer = setTimeout(endTripNow, tripGapMs);
        return;
      }
      if (tripGapTimer) {
        clearTimeout(tripGapTimer);
        tripGapTimer = null;
      }
      if (heldTrip && !sameLeg(heldTrip, trip) && !sameOrder(heldTrip, trip)) {
        // 空档期间换了另一单：先按旧行程结束收口，避免欢迎语、去重键串到新行程。
        // 同一单换段（段号推进、站数/段数不变）不收口：announcer 自己会清去重并挂起换段竞态，
        // 欢迎语保持整单只播一次（实机 12-23 13:01:39 到站换段时误报行程结束并重播欢迎语）。
        diag(null, null);
        announcer.tick(null);
      }
      heldTrip = trip;
      diag(state, trip);
      // 每帧都问一次让路状态：边沿日志（让路开始 / 让路结束）不能只在有排队播报时才有
      // （flush 里那次拿到同一结果，不会重复打）。
      if (settings.auto && trip.shown) shouldYield();
      announcer.tick(trip);
      checkVoiceBus();
    } catch (error) {
      api.log(`tick 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  /** @type {any} */
  const ctx = {
    snapshot,
    /** @param {(snapshot: any) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    toggleAuto() {
      settings.auto = !settings.auto;
      api.storage.set('auto', settings.auto);
      announcer.setEnabled(settings.auto);
      emit();
    },
    /** @param {string} key @param {any} value */
    setSetting(key, value) {
      switch (key) {
        case 'volume': {
          const next = Number(value);
          // 非数值就忽略，不能夹成 0 把音量静默清零。
          if (!Number.isFinite(next)) return;
          settings.volume = clamp(next, VOLUME_MIN, VOLUME_MAX);
          break;
        }
        case 'approachMetres': {
          const next = Number(value);
          if (!Number.isFinite(next)) return;
          settings.approachMetres = Math.round(clamp(next, APPROACH_MIN, APPROACH_MAX));
          announcer.setApproach(settings.approachMetres);
          break;
        }
        case 'voiceYield':
          if (YIELD_MODES.includes(String(value))) settings.voiceYield = String(value);
          break;
        case 'welcome':
          settings.welcome = value === true;
          announcer.setWelcome(settings.welcome);
          break;
        case 'kinds':
          settings.kinds = normalizeKinds(value);
          announcer.setKinds(settings.kinds);
          break;
        case 'realDistance':
          settings.realDistance = value === true;
          break;
        default:
          return;
      }
      api.storage.set(key, settings[key]);
      emit();
    },
    preview() {
      void announcer.preview(view?.isLast ? 'terminal_soon' : 'next');
    },
    chime() {
      // 提示音也走同一个出口与占麦登记：自动播报会等它响完，百步补丁也会礼貌延后。
      announcer.manual(CHIME_MS);
      const token = share.begin(CHIME_MS, 'chime', 'full');
      audio
        .playSequence(['audio/chime.ogg'], { volume: volumeFor(false) })
        .catch(() => false)
        .finally(() => {
          share.end(token, 'chime', 'full');
        });
    },
    baibuLabel: () => baibu.label(),
    baibuRoad: () => baibu.road(),
    baibuRunning: () => baibu.running(),
    /** 主屏「距离：真实/游戏」按钮：切换真实米数与原始游戏米数（下一 tick 生效）。 */
    toggleRealDistance() {
      settings.realDistance = !settings.realDistance;
      api.storage.set('realDistance', settings.realDistance);
      emit();
    },
    /** 界面角标用：true=事实信号生效，false=补丁未生效走预测，null=还没判定。 */
    voiceBus: () => (voiceState === 'pending' ? null : voiceState === 'enabled'),
    build: BUILD,
  };

  const registered = api.registerApp({
    id: APP_ID,
    name: APP_NAME,
    launcher: LAUNCHER,
    icons: { light: api.asset('icon.svg'), dark: api.asset('icon.svg') },
    render: createAppPage(api, ctx),
  });
  api.log(`注册应用 ${registered ? '成功' : '跳过'} · launcher=${LAUNCHER}`);

  return () => {
    api.log('卸载');
    if (tripGapTimer) {
      clearTimeout(tripGapTimer);
      tripGapTimer = null;
    }
    heldTrip = null;
    stopLive();
    announcer.stop();
    audio.dispose();
    // 卸载就别再占着"我们在说话"的牌子，否则百步会白等 2 秒；旧令牌一并作废。
    share.clear();
    listeners.clear();
  };
}

export default activate;
