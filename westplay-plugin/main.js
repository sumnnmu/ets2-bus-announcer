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
import { readTrip, tripKeyOf, slugify } from './trip.js';
import { createRealDistance } from './realdistance.js';
import { createPlaceNames } from './places.js';
import { createCities } from './cities.js';
import { createAnnouncer, CLIP_MS, CORE_MS, BRIEF_MS } from './announcer.js';
import { createAudio } from './audio.js';
import { createBaibu } from './baibu.js';
import { createAppPage } from './ui/app.js';
import { createHud } from './ui/hud.js';

const APP_ID = 'coachannouncer';
const APP_NAME = '客运报站';
const LAUNCHER = 12;
/** 界面右上角会显示这个号；实机没变就说明还跑着旧包。 */
const BUILD = '1.5.17';

/**
 * 协作协议 v1 的另一半：把自己的"正在说话"写给百步补丁看。
 * 补丁读到 until 在未来时，会把 lane/place/info/alert 这几类提示推后最多 2 秒；
 * 转向指令（priority 0/1）永远不推后——导航不能迟到。
 */
const UNTIL_KEY = 'wp-coach-until';
const PROTO = 1;
/** 提示音 chime.ogg 实测约 0.59 s，占麦按 0.8 s 计（含淡出余量）。 */
const CHIME_MS = 800;

/** @param {number} value @param {number} min @param {number} max */
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * 一条播报的真实占麦时长（ms），来源是 audio/ 里片段的实测：
 *   before + 站名(0.62) + after + 两处 110 ms 间隙。
 * 决策要用它判断"我们能不能在它下一次开口前说完"。
 * 精简版只播站名，约 0.7 秒。
 */
/** finish.after 实测 10.4 秒：这是那句客套/提醒。 */

/** @param {ReturnType<typeof adapt>} api */
function loadSettings(api) {
  const rawVolume = Number(api.storage.get('volume', 0.8));
  const volume = Number.isFinite(rawVolume) ? clamp(rawVolume, 0, 1) : 0.8;
  const rawApproach = Number(api.storage.get('approachMetres', 600));
  const approach = Number.isFinite(rawApproach) ? clamp(rawApproach, 300, 1500) : 600;
  const yieldMode = String(api.storage.get('voiceYield', 'auto'));
  return {
    auto: api.storage.get('auto', true) !== false,
    volume,
    approachMetres: Math.round(approach),
    voiceYield: ['auto', 'always', 'never'].includes(yieldMode) ? yieldMode : 'auto',
    hud: api.storage.get('hud', true) !== false,
    welcome: api.storage.get('welcome', false) === true,
    duckMusic: api.storage.get('duckMusic', true) !== false,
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
  const realDistance = createRealDistance({ getMap: api.mapCurrent, log: api.log });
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
    if (settings.voiceYield === 'never') return clamp(settings.volume, 0, 1);
    if (overlap) return clamp(settings.volume * 0.5, 0, 1);
    return clamp(settings.volume, 0, 1);
  };

  /** 这条播报按形态大概说多久；与 announcer.durationOf 同源（同一组实测常量）。 */
  const msFor = (kind, form) =>
    form === 'name' ? BRIEF_MS : form === 'core' ? (CORE_MS[kind] ?? 0) : (CLIP_MS[kind] ?? 0);

  /**
   * 写"我们正在说到什么时候"。序号是为了防止上一条的 finally 把下一条刚写的 until 抹掉：
   * 1.1.5 那次"自己的两条互相腰斩"就是同类问题——先写的被后执行的清掉。
   */
  let shareSeq = 0;
  const writeUntil = (ms, kind, form) => {
    try {
      localStorage.setItem(
        UNTIL_KEY,
        JSON.stringify({ v: PROTO, at: Date.now(), until: ms > 0 ? Date.now() + ms : 0, kind, form }),
      );
    } catch {
      /* 写不进去就只是少了礼貌延后，不影响播报 */
    }
  };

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
      const mine = ++shareSeq;
      writeUntil(msFor(kind, name.form), kind, name.form);
      try {
        await audio.playSequence(parts, {
          volume: volumeFor(verdict.busy),
          // 播报途中百步一开口就暂停自己、它说完接着播：转向指令永不推后，只能我们让。
          shouldPause: () => baibu.speakingNow(),
        });
      } finally {
        // 只有"最后一条"结束时才清零：被新一条顶掉时，新一条的 until 不能被我们抹掉。
        if (mine === shareSeq) writeUntil(0, kind, name.form);
      }
    },
  });

  if (!settings.auto) announcer.setEnabled(false);

  // 实时状态：host store 有 subscribe 就用推送，没有就 250 ms 轮询（adapter 已兜底）。
  let diagKey = '';
  const placeNames = createPlaceNames(api, { log: api.log, storage: api.storage });
  /**
   * 坐标 → 城市 slug。这是站名兜底的主路：地图 places 给的是本地化中文（"希洪"），
   * 中文 slugify 之后是空串，对不上 gijon.ogg；而这张表与 route.nodes 同一套坐标。
   */
  const cities = createCities({ maxMetres: 5000 });
  /** 坐标查名只做一次：同一个终点不重复扫。 */
  let placeKey = '';
  /** @type {{slug: string, name: string, metres: number | null} | null} */
  let placeHit = null;
  /** 查过且确定没得查了（城市表命中，或地图数据已就绪），避免每 tick 白扫。 */
  let placeTried = false;
  const stopLive = api.watchLive((state) => {
    try {
      const trip = readTrip(state, realDistance);
      // 每次 tick 都试着预热地图 places：地图数据可能晚几秒才就绪，就绪后只拉一次。
      // 不挂在"站名是否为空"上，否则永远没机会验证它到底能不能拉上。
      placeNames.warm();
      // 宿主没给站名表（schedule.stages 空）时，用终点坐标兜底。
      if (trip && !trip.slug) {
        const pos = state?.route?.nodes?.[trip.stopNode]?.position;
        // 路线指纹必须进键：routeId 常是空串，只看 routeId|stopNode 会把上一单/上一段的查名结果
        // 错用到新行程的同站号节点上（地点不同却报旧城市名）。
        const key = `${trip.routeId}|${trip.routeKey ?? ''}|${trip.stopNode}`;
        if (key !== placeKey) {
          placeKey = key;
          placeHit = null;
          placeTried = false;
        }
        if (!placeHit && !placeTried && Array.isArray(pos) && pos.length >= 2) {
          // SCS 的 position 可能是 [x, y, z]（y 是高度），也可能已经是 [x, z]。
          const px = Number(pos[0]);
          const pz = Number(pos.length >= 3 ? pos[2] : pos[1]);
          if (Number.isFinite(px) && Number.isFinite(pz)) {
            // 1) 坐标表：拿到的是音频 slug（gijon），与游戏坐标同源，不看游戏语言
            const city = cities.nearest(px, pz);
            // 2) 地图 places：只用来补"给人看的中文名"（希洪）；英文游戏时它也能当 slug 来源
            const shown = placeNames.nearestCity(px, pz);
            const slug = city?.slug || slugify(shown);
            if (slug || shown) {
              placeHit = { slug: slug || '', name: shown || '', metres: city?.metres ?? null };
              api.log(
                `站名兜底 城市=${slug || '(无)'} 显示=${shown || '-'} 距=${
                  city ? `${city.metres}m` : '-'
                }（坐标表 ${cities.map} / ${cities.count} 城）`,
              );
            }
            // 城市表命中 → 定案；没命中但有地图数据 → 也算查过（中文名救不了 slug，别每 tick 重扫）
            if (city || placeNames.ready) placeTried = true;
          }
        }
        if (placeHit) {
          trip.slug = placeHit.slug;
          if (placeHit.name) trip.name = placeHit.name;
          trip.nameSource = 'map';
        }
      }
      if (trip) {
        const key = tripKeyOf(trip);
        if (key !== diagKey) {
          diagKey = key;
          api.log(
            `行程 route=${trip.routeId || '-'} 站=${trip.stopCount}(${trip.stopsSource}) 段=${trip.stageIndex + 1}/${
              trip.stageCount
            } 站名=${trip.slug || '(无)'}(${trip.name || '-'}) 距=${Math.round(trip.metres)}m(${trip.metresSource})${
              trip.fallback ? ' fallback' : ''
            }`,
          );
          // 只随行程变化打一次：宿主到底给了哪些可能藏站表的字段。
          // 这样下次"站=1 兜底"时能一眼分清是数据本来没有，还是我们找错了地方。
          const route = state?.route ?? {};
          const stages = state?.schedule?.stages ?? [];
          const job = state?.job;
          api.log(
            `站表字段 route=[${Object.keys(route).join(',')}] coach=[${Object.keys(
              state?.coach ?? {},
            ).join(',')}] stages=${Array.isArray(stages) ? stages.length : 0}`,
          );
          // 站名为什么是空：schedule.stages 为空时要看 job.destinationCity 有没有值。
          api.log(
            `名字字段 job=${job && typeof job === 'object' ? `[${Object.keys(job).join(',')}]` : String(job)} destCity=${
              job?.destinationCity ?? '(无)'
            } destCompany=${job?.destinationCompany ?? '(无)'} coachStageCount=${state?.coach?.stageCount ?? '(无)'} schedule=${
              state?.schedule && typeof state.schedule === 'object' ? `[${Object.keys(state.schedule).join(',')}]` : String(state?.schedule)
            }`,
          );
          // 顶层还有哪些字段，以及 coach 的原值——用来找站名到底藏在哪。
          api.log(
            `顶层字段 [${Object.keys(state ?? {}).join(',')}] coach=${JSON.stringify(
              state?.coach ?? null,
            ).slice(0, 240)}`,
          );
          // schedule 为 null 时，站名只可能藏在 routeStops / offeredLines 里。各打一小段看结构。
          try {
            const brief = (v) => {
              const json = JSON.stringify(v ?? null);
              return json == null ? 'undefined' : json.slice(0, 420);
            };
            api.log(`候选 routeStops=${brief(state?.routeStops)} offeredLines=${brief(state?.offeredLines)}`);
          } catch {
            /* 诊断失败不影响播报 */
          }
          // 地图兜底为什么没生效：api.map 在不在、places 是什么类型、终点节点长什么样。
          try {
            const cur = api.map?.current?.();
            const node = state?.route?.nodes?.[trip.stopNode];
            api.log(
              `地图诊断 hasMap=${!!api.map} mapKeys=${
                api.map && typeof api.map === 'object' ? `[${Object.keys(api.map).join(',')}]` : String(api.map)
              } hasCurrent=${typeof api.map?.current === 'function'} currentKeys=${
                cur && typeof cur === 'object' ? `[${Object.keys(cur).join(',')}]` : String(cur)
              } dataKeys=${cur?.data && typeof cur.data === 'object' ? `[${Object.keys(cur.data).join(',')}]` : String(cur?.data)} places=${
                typeof cur?.data?.places
              } node=${JSON.stringify(node ?? null).slice(0, 180)}`,
            );
          } catch (error) {
            api.log(`地图诊断 失败：${error instanceof Error ? error.message : String(error)}`);
          }
          // schedule 会不会放在另一个 store（cabin）里。
          try {
            const cs = api.state?.cabin;
            const cstate = typeof cs?.getState === 'function' ? cs.getState() : cs;
            if (cstate && typeof cstate === 'object') {
              api.log(
                `cabin 字段 [${Object.keys(cstate).join(',')}] schedule=${
                  cstate.schedule == null ? String(cstate.schedule) : `[${Object.keys(cstate.schedule).join(',')}]`
                }`,
              );
            }
          } catch {
            /* 读不到就算了，只是诊断 */
          }
        }
      } else if (diagKey) {
        diagKey = '';
        api.log('行程结束');
      }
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
          settings.volume = clamp(next, 0, 1);
          break;
        }
        case 'approachMetres': {
          const next = Number(value);
          if (!Number.isFinite(next)) return;
          settings.approachMetres = Math.round(clamp(next, 300, 1500));
          announcer.setApproach(settings.approachMetres);
          break;
        }
        case 'voiceYield':
          if (['auto', 'always', 'never'].includes(String(value))) settings.voiceYield = String(value);
          break;
        case 'hud':
          settings.hud = value !== false;
          break;
        case 'welcome':
          settings.welcome = value === true;
          announcer.setWelcome(settings.welcome);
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
      const mine = ++shareSeq;
      writeUntil(CHIME_MS, 'chime', 'full');
      audio
        .playSequence(['audio/chime.ogg'], { volume: volumeFor(false) })
        .catch(() => false)
        .finally(() => {
          if (mine === shareSeq) writeUntil(0, 'chime', 'full');
        });
    },
    baibuLabel: () => baibu.label(),
    baibuRoad: () => baibu.road(),
    baibuRunning: () => baibu.running(),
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
    // 卸载就别再占着"我们在说话"的牌子，否则百步会白等 2 秒。
    try {
      localStorage.removeItem(UNTIL_KEY);
    } catch {
      /* 已经不可写了 */
    }
    listeners.clear();
  };
}

export default activate;
