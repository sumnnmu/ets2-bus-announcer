// @ts-check
/**
 * 车机应用入口。
 *
 * activate 必须在 5 秒内 resolve（宿主内部 Promise.race 超时，超时整体回滚），
 * 所以这里不做任何 fetch / 磁盘等待；音频探活全部延后到第一次播报。
 *
 * 装配顺序：适配宿主 → 读设置 → 起声音/百步协作 → 起播报 → 订阅实时状态 → 注册应用/HUD。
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
import { createHud } from './ui/hud.js';
import { VERSION } from './version.js';

const APP_ID = 'coachannouncer';
const APP_NAME = '客运报站';
const LAUNCHER = 12;
/** 界面右上角会显示这个号；实机没变就说明还跑着旧包。单点在 plugin.json → version.js。 */
const BUILD = VERSION;

/** 提示音 chime.ogg 实测约 0.59 s，占麦按 0.8 s 计（含淡出余量）。 */
const CHIME_MS = 800;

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
    hud: api.storage.get('hud', SETTING_DEFAULTS.hud) !== false,
    welcome: api.storage.get('welcome', SETTING_DEFAULTS.welcome) === true,
    realDistance: api.storage.get('realDistance', SETTING_DEFAULTS.realDistance) !== false,
    duckMusic: api.storage.get('duckMusic', SETTING_DEFAULTS.duckMusic) !== false,
  };
}

/**
 * @param {unknown} raw
 * @returns {() => void}
 */
export function activate(raw) {
  const api = adapt(raw);
  api.log(`启动 · version=${api.version} compatible=${api.compatible} build=${BUILD}`);
  api.log(`宿主能力 ${safeJson(api.probe())}`);

  const settings = loadSettings(api);
  const realDistance = createRealDistance({
    getMap: api.mapCurrent,
    hasMap: () => !!api.map,
    log: api.log,
  });
  const baibu = createBaibu();
  const audio = createAudio(api, {
    log: api.log,
    duckMusic: settings.duckMusic,
    // 宿主的 duck 只有一个开关，百步也在用。它还在说话时我们先别松，
    // 否则音乐会在导航念到一半时被掀起来——这一步只是错开，不是压它。
    shouldDeferRelease: () => baibu.speaking().busy,
  });

  /** @type {Set<(snapshot: any) => void>} */
  const listeners = new Set();
  /** @type {any} */
  let view = {};

  const snapshot = () => ({
    ...view,
    auto: settings.auto,
    hud: settings.hud,
    volume: settings.volume,
    approachMetres: settings.approachMetres,
    voiceYield: settings.voiceYield,
    welcome: settings.welcome,
    realDistance: settings.realDistance,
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
   *   - 真的叠在一起（让路超时那一瞬间）：0.45，让它先说。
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
  let voiceBus = /** @type {boolean | null} */ (null);
  const checkVoiceBus = () => {
    if (Date.now() - startedAt < 5000) return;
    const shared = baibu.shared();
    if (voiceBus === shared) return;
    if (voiceBus === null) {
      voiceBus = shared;
      if (shared) {
        api.log('百步协作 已启用（事实信号）');
      } else if (baibu.detected()) {
        api.log('百步协作 未生效 · 退回预测（如需启用：运行 patch-baibu.cmd 后重启 WestPlay）');
      } else {
        api.log('未检测到百步地图，语音协作跳过（报站照常）');
      }
      return;
    }
    voiceBus = shared;
    api.log(shared ? '百步协作 已启用' : '百步协作 信号中断 · 退回预测');
  };

  /**
   * 让路判定：auto 用百步的播报时机预测（跨过 40/14/4 秒窗口），
   * always 只在确认百步语音关闭时播，never 完全不检测。
   * 进出"让路"各打一行，事后能看出是它真在说话，还是我们把状态当事件了。
   */
  let lastYield = false;
  const shouldYield = () => {
    if (settings.voiceYield === 'never') return { yield: false, reason: 'off' };
    if (settings.voiceYield === 'always') {
      // 没装百步（或百步没在跑）就没有导航语音可让；否则会把自己一直判成让路，
      // 每条播报白等 8 秒超时才播出。
      if (!baibu.active()) return { yield: false, reason: 'baibu-absent' };
      return baibu.settings().voice === false
        ? { yield: false, reason: 'baibu-voice-off' }
        : { yield: true, reason: 'always' };
    }
    const verdict = baibu.speaking();
    if (verdict.busy !== lastYield) {
      lastYield = verdict.busy;
      api.log(
        verdict.busy
          ? `让路开始 · ${verdict.reason} · 它下一句 ${
              verdict.nextIn === null ? '未知' : `${(verdict.nextIn / 1000).toFixed(1)}s`
            }`
          : '让路结束 · 可以说话',
      );
    }
    return { yield: verdict.busy, reason: verdict.reason, nextIn: verdict.nextIn };
  };

  const announcer = createAnnouncer({
    log: api.log,
    approachMetres: settings.approachMetres,
    welcome: settings.welcome,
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
      const parts = audio.sequenceFor(kind, name.slug, { form: name.form });
      const token = share.begin(durationOf(kind, name.form), kind, name.form);
      try {
        await audio.playSequence(parts, {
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
  const stopLive = api.watchLive((state) => {
    try {
      const trip = readTrip(state, settings.realDistance ? realDistance : null);
      // 每次 tick 都试着预热地图 places：地图数据可能晚几秒才就绪，就绪后只拉一次。
      // 不挂在"站名是否为空"上，否则永远没机会验证它到底能不能拉上。
      placeNames.warm();
      // 宿主没给站名表（schedule.stages 空）时，用终点坐标兜底（缓存逻辑在 places.js）。
      stopFallback(state, trip);
      diag(state, trip);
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
        case 'hud':
          settings.hud = value !== false;
          break;
        case 'welcome':
          settings.welcome = value === true;
          announcer.setWelcome(settings.welcome);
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
    voiceBus: () => voiceBus,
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

  // HUD 是否显示由 snapshot.hud 决定，所以即使启动时关着也注册，
  // 用户之后打开设置里的开关即可出现（宿主没有 overlay 的移除接口）。
  const Hud = createHud(api, ctx);
  if (Hud) {
    const ok = api.overlay(APP_ID, Hud, 'hud');
    api.log(`仪表小条 ${ok ? '已注册' : '不可用'}`);
  }

  return () => {
    api.log('卸载');
    stopLive();
    announcer.stop();
    audio.dispose();
    // 卸载就别再占着"我们在说话"的牌子，否则百步会白等 2 秒；旧令牌一并作废。
    share.clear();
    listeners.clear();
  };
}

export default activate;
