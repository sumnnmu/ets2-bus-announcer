// @ts-check
/**
 * 播报状态机。纯逻辑，不碰 DOM、不碰 api.*。
 *
 * 输入是 trip.js 算出的一腿，输出是"现在播哪一条"。负责：
 *   - 事件判定：finish > arrive > terminal_soon > next > approaching > welcome
 *   - 去重：同一 route + 同一站 + 同一类只播一次
 *   - 最小间隔：两条之间至少 minGapMs
 *   - 让路：百步在说话时等它说完，最多 yieldWaitMs；一安静就播，不等满
 *   - 有效期：排队等太久、车已过站，就放弃而不是补播过期内容
 *   - 长度分级：full（前句+站名+后句）/ core（前句+站名）/ name（只站名），
 *     由"离目标还剩多少秒"和"百步下一句何时开口"决定，不是由"等了多久"决定
 *   - 可见状态：每次 tick 把 view 交给界面
 */

import { stopKeyOf, legKeyOf } from './trip.js';
import {
  CLIP_MS,
  CORE_MS,
  BRIEF_MS,
  durationOf as clipDuration,
  reachOf as reachFor,
  normalizeKinds,
  APPROACH_MIN,
  APPROACH_MAX,
  SETTING_DEFAULTS,
} from './config.js';

/** 兼容旧引用：时长常量单点在 config.js。 */
export { CLIP_MS, CORE_MS, BRIEF_MS };

/** @typedef {'welcome'|'approaching'|'next'|'terminal_soon'|'arrive'|'finish'} ClipKind */

/** @type {Record<ClipKind, number>} */
const PRIORITY = { welcome: 1, approaching: 2, next: 3, terminal_soon: 4, arrive: 5, finish: 6 };
/** 预测路径的让路等待上限。 */
const YIELD_WAIT_MS = 8000;
/**
 * 事实信号（wp-voice-busy 的 baibu-voice）证明百步真的还在播时的等待上限。
 * 实机 11:52：百步连播「转弯 + 环岛 + 加油」几段复合提示超过 8 秒，8 秒一到我们起播，
 * 立刻又被百步的 playing 暂挂，等于白等；放宽到 15 秒等它收口，再播就干净了。
 */
const YIELD_FACT_WAIT_MS = 15000;
/** 到站判定：进站 80 m 内且停稳（或 40 m 内没速度信息）。 */
const ARRIVE_STOP_M = 80;
/**
 * 欢迎语允许被插队的最短时间。
 * welcome.before 4.1 s + 站名 0.62 s ≈ 4.7 s，这是"欢迎乘坐本班车，本车开往 X"整句；
 * 早于此就切，等于把站名吞掉——留 0.1 s 余量取 4.8 s。
 */
const WELCOME_MIN_MS = 4800;
/** 欢迎语等站名最多等多久：schedule / 地图反查可能晚一两秒才到，站名一到就播，等不到照播无站名版。 */
const WELCOME_NAME_WAIT_MS = 2000;

/**
 * 每条播报的实测时长（ms）、核心形态时长、只播站名时长与提前量公式
 * 都单点定义在 config.js（状态机与界面必须共用同一份）。
 */
/** 时间富余到"等它说完还能完整播一遍"的余量。 */
const SLACK_MS = 3000;
/** 到站时百步正在报"已到达目的地"：等它说完（arrived 3.6 s），最多这么多。 */
const ARRIVE_WAIT_MS = 4000;
/** 日志里区分三种形态。 */
const FORM_LABEL = { full: '', core: '(核心)', name: '(站名)' };
const ARRIVE_METRES = 40;
/** 车开过站多远还算"刚进站"，再远就不该补报到站了。 */
const FINISH_GRACE_M = 60;

function blankView() {
  return {
    active: false,
    paused: false,
    shown: true,
    metres: /** @type {number | null} */ (null),
    stopIndex: /** @type {number | null} */ (null),
    stopCount: 0,
    isLast: false,
    passed: false,
    slug: '',
    name: '',
    sourceName: '',
    nameSource: 'none',
    stageIndex: -1,
    stageCount: 0,
    stopsSource: 'none',
    metresSource: '',
    fallback: false,
    last: '',
    brief: false,
    form: '',
    dropped: '',
    yield: '',
    navigationDistance: /** @type {number | null} */ (null),
    speed: /** @type {number | null} */ (null),
    speedLimit: /** @type {number | null} */ (null),
  };
}

  /**
   * @param {{
   *   speak: (kind: ClipKind, name: {slug: string, name: string, brief?: boolean, form: 'full'|'core'|'name'}) => unknown,
   *   shouldYield?: () => {yield: boolean, reason: string, nextIn?: number | null, playing?: boolean | null},
   *   durationOf?: (kind: ClipKind, form: 'full'|'core'|'name') => number,
   *   onView?: (view: any) => void,
   *   onSilence?: () => void,
   *   log?: (message: string) => void,
   *   now?: () => number,
   *   minGapMs?: number,
   *   approachMetres?: number,
   *   welcome?: boolean,
   *   kinds?: Record<string, boolean>,
   *   yieldWaitMs?: number,
   * }} options
   */
export function createAnnouncer(options) {
  const {
    speak,
    shouldYield = () => ({ yield: false, reason: 'off' }),
    durationOf = clipDuration,
    onView = () => {},
    onSilence = () => {},
    log = () => {},
    now = () => Date.now(),
    minGapMs = 1500,
    approachMetres = SETTING_DEFAULTS.approachMetres,
    welcome = SETTING_DEFAULTS.welcome,
    kinds = {},
    yieldWaitMs = YIELD_WAIT_MS,
  } = options;

  let enabled = true;
  let approach = approachMetres;
  let welcomeOn = welcome;
  /** 各自动播报类型的开关：关掉的那类事件不排队（手动试听不受限）。 */
  let kindOn = normalizeKinds(kinds);
  /** @type {Set<string>} */
  let announced = new Set();
  /** 这一腿/这一单的键（不含几何路线指纹）：绕路重算不清去重，换段/换单才清。 */
  let legKey = '';
  /** 当前几何路线的指纹：只用于换段竞态守卫与重置 reached。 */
  let routeKey = '';
  /** 上一个处理过的目标站身份（stopKeyOf）：绕路重算后节点号变了也不算换站。 */
  let lastStopKey = /** @type {string | null} */ (null);
  let lastAt = 0;
  /**
   * 上一条的预计结束时间与类型：播报之间不能互相腰斩。
   * minGap 只管"开始到开始"，真正的间隔要按片段时长算。
   */
  let playingUntil = 0;
  /** @type {ClipKind | ''} */
  let playingKind = '';
  /** 当前播报是否仍在真实进行：speak 返回 Promise 且尚未落定。 */
  let playingActive = false;
  /** 播报序号：被新播报顶掉 / 手动停止后，旧 Promise 的落定回调不再改状态。 */
  let speakSeq = 0;
  /** "站表不可用"的日志每单只打一次，别每 250 ms 刷一行。 */
  let thinWarned = false;
  /** 上次 tick 是否可播，用来在静音/恢复时各记一行。 */
  let lastCanPlay = true;
  /** 上次 tick 是否处于"自动播报关了 / 游戏画面不在前台"的硬静音状态（日志去重用）。 */
  let lastSilent = false;
  /** 上次 tick 是否处于"游戏暂停"状态（暂停只拦新播报，不打断正在播的，日志去重用）。 */
  let lastPaused = false;
  /** 欢迎语"等站名"的状态：哪一单、从什么时候开始等。 */
  let welcomeWaitKey = '';
  let welcomeWaitAt = 0;
  /** 欢迎语按整单只播一次，不能每换一段又寒暄 24 秒。 */
  let welcomeRoute = /** @type {string | null} */ (null);
  /** 欢迎语触发时的段号：识别"同一订单中途换 routeId / 站数"（不重播）。 */
  let welcomeStageCount = 0;
  let welcomeStageIndex = -1;
  /**
   * @type {null | {kind: ClipKind, key: string, stopKey: string, slug: string, name: string, stopNode: number, queuedAt: number, form: 'full'|'core'|'name'}}
   */
  let pending = null;
  /**
   * 最近一次"停在站上"的路线/站点/段号。
   * 宿主换段时先推进 currentStage（站名变成下一段终点），route 还是上一段旧路线、
   * 旧站节点已经 passed/0 m/停稳——这一瞬会被误判成"新终点到了"而提前播 finish。
   * 记住这个站点在更早的段已经到达过，等 route 换成新路线（routeKey 变化）再放行。
   * @type {{routeKey: string, stopNode: number, stageIndex: number} | null}
   */
  let reached = null;
  let view = blankView();
  let lastYield = '';
  let playable = false;

  /** @param {string} reason */
  function setYield(reason) {
    if (reason === lastYield) return;
    lastYield = reason;
    view.yield = reason;
    if (reason) log(`让路：${reason}`);
  }

  /** 声音已停（静音/暂停/卸载）：清掉占麦状态并作废旧播报 Promise 的回调。 */
  function clearPlaying() {
    speakSeq += 1;
    playingActive = false;
    playingUntil = 0;
    playingKind = '';
  }

  /**
   * 停稳了没有。没速度信息就当停稳（只能靠距离兜底）。
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function stoppedNow(trip) {
    const speed = trip.speed;
    return typeof speed !== 'number' || !Number.isFinite(speed) || speed < 1;
  }

  /**
   * 提前多远开始报"即将到站"。公式单点在 config.js 的 reachOf。
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function reachOf(trip) {
    return reachFor(trip.speed, approach);
  }

  /**
   * 宿主的站表能不能信。
   *
   * 实机 13:48 那种单：`route=-`、站表来源 `route.end`、`fallback=true`、站数 1、距 179793 m。
   * 这时"到下一站的距离"其实是整段路线长度——拿它判"即将到达"就是编，
   * 于是欢迎语和"即将到达终点站"前后脚撞在一起，站名还对不上（出发站 vs 终点站）。
   *
   * 多站（≥2）或宿主明确给了站表时才按距离播报；单站兜底只报到站。
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function stopsTrustworthy(trip) {
    return !trip.fallback || trip.stopCount > 1;
  }

  /**
   * 这一腿的终点是不是**整条线路**的终点站。
   *
   * 多段班次（stageCount > 1）里，非最后一段的目的地是「中途站」——Burgos 段=2/3 时，
   * 那里不能喊"终点站到了"（实机 12-15 11:42：`播报 finish · burgos · 第 1/1 站`）。
   * 段信息拿不到（stageCount <= 0 或 stageIndex < 0）时按旧行为当终点，避免把真终点也吞掉。
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function finalLeg(trip) {
    if (!(trip.stageCount > 0) || !(trip.stageIndex >= 0)) return true;
    return trip.stageIndex >= trip.stageCount - 1;
  }

  /**
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   * @returns {ClipKind | null}
   */
  function eventOf(trip) {
    // 换段竞态：新段站名已下发，但路线还是上一段刚到的旧站（同一路线同一节点在更早的段已到过）。
    // 等宿主的 route 刷新出新路线再判定，否则会把上一段的中途站当成新段的终点站提前播报。
    if (
      reached &&
      reached.stageIndex >= 0 &&
      reached.stageIndex < trip.stageIndex &&
      reached.routeKey === (trip.routeKey ?? '') &&
      reached.stopNode === trip.stopNode
    ) {
      return null;
    }
    const lastLeg = finalLeg(trip);
    const stopped = stoppedNow(trip);
    // 整条线路的终点（最后一段的末站）才说"终点站到了"；中途站（非最后一段的终点，
    // 或同一腿里站表上的中间站）只说"到了"——arrive 的素材是从 finish 的原声里裁出来的
    // "各位旅客" + "到了"，同一个嗓音，没有"终点站 / 行程结束"这些词。
    const finalStop = trip.isLast && lastLeg;
    if (trip.passed) return finalStop ? 'finish' : 'arrive';
    // 到站要"停稳"才算：40 m 处还开 50 km/h 就喊"到站了"是错的。
    // 没速度信息就退回旧判定；真开过站了由 passed 兜底。
    if (trip.metres <= ARRIVE_STOP_M && stopped) return finalStop ? 'finish' : 'arrive';

    const incoming = trip.metres <= reachOf(trip);

    // 换站看"目标站身份"而不是节点号：中途绕去加油站重新规划路线后节点号会变，
    // 但目标还是同一站，不能当成新的一站再喊一遍"下一站"。
    const stopKey = stopKeyOf(trip);
    if (stopKey !== lastStopKey) {
      lastStopKey = stopKey;
      if (!trip.isLast || !lastLeg) {
        // "下一站是 X" 是线路信息，换站就该说；已经贴站了就直接说"即将到站"，省一句。
        // 中途站（非最后一段的终点）同样按普通站处理。
        return incoming ? 'approaching' : 'next';
      }
      // 终点预告是距离信息：179 km 外说"即将到达终点站"是错的。
      // 实机 13:48 那条就是这么来的——`route.end` 兜底的直达单，metres 是整段路线长度。
      return incoming ? 'terminal_soon' : null;
    }

    if (!incoming) return null;
    // 末站进入提前量补一次"即将到达终点站"（换站那刻还在远处就靠这条）。
    // 中途站只报"即将到站"，不说"终点站"。
    // announced 保证同一站同类只播一次。
    if (trip.isLast && lastLeg) return 'terminal_soon';
    return trip.metres > ARRIVE_METRES ? 'approaching' : null;
  }

  /**
   * @param {ClipKind} kind
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   * @param {number} t
   */
  function queue(kind, trip, t) {
    const stopKey = stopKeyOf(trip);
    const key = `${stopKey}:${kind}`;
    if (announced.has(key)) return;
    if (pending) {
      if (PRIORITY[pending.kind] > PRIORITY[kind]) return;
      if (pending.key === key) return;
      // 还没播就被更急的顶掉：记一行，事后能看出"这一站只报了终点预告"。
      log(`播报替换 ${pending.kind} → ${kind} · 站=${trip.stopNode}`);
    }
    pending = {
      kind,
      key,
      stopKey,
      slug: trip.slug,
      name: trip.name,
      stopNode: trip.stopNode,
      queuedAt: t,
      form: 'full',
    };
  }

  /**
   * 排队中的这条还值得播吗。等太久、车已经开过去，就不该补播过期内容：
   * 停下三站了才喊"即将到站"，比不喊更糟。
   * @param {NonNullable<typeof pending>} job
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function stillValid(job, trip) {
    if (stopKeyOf(trip) !== job.stopKey) return false;
    if (job.kind === 'finish' || job.kind === 'arrive') return trip.passed || trip.metres <= FINISH_GRACE_M;
    if (job.kind === 'approaching') return !trip.passed && trip.metres > ARRIVE_METRES;
    return !trip.passed;
  }

  /**
   * @param {NonNullable<typeof pending>} job
   * @param {string} reason
   */
  function drop(job, reason) {
    announced.add(job.key);
    view = { ...view, dropped: job.kind };
    log(`播报放弃 ${job.kind} · 原因=${reason} · 站=${job.slug || '(无站名)'}`);
  }

  /**
   * 新的一条能不能打断正在播的那条。其余只让更急的插队；
   * 同级或更低的就等它说完——两句自己的话叠在一起，司机听不清任何一句。
   *
   * 寒暄例外：它 24 秒，等它说完会耽误正事，所以允许被更急的顶掉，
   * 但要先让"欢迎乘坐本班车，本车开往…"这半句说完（WELCOME_MIN_MS），
   * 否则就是实机 13:48 那种"开口 0.3 秒被切"的卡断声。
   * @param {ClipKind} next
   * @param {ClipKind | ''} current
   * @param {number} elapsed
   */
  function canPreempt(next, current, elapsed) {
    if (!current) return true;
    if (current === 'welcome') {
      // 首站 next（「下一站 X」）与欢迎语第一句「本车开往 X」是同一信息，是重复播报：
      // 绝不能让它在 4.8 秒后顶掉 24.9 秒的欢迎语，否则尾段安全提醒会被整段省略。
      if (next === 'next') return false;
      if (elapsed < WELCOME_MIN_MS) return false;
      return PRIORITY[next] > PRIORITY.welcome;
    }
    return PRIORITY[next] > PRIORITY[current];
  }

  /**
   * 离目标还剩多少毫秒。没有距离、或车已经停着（不着急）就当作"不限"。
   * @returns {number}
   */
  function timeLeft() {
    const m = view.metres;
    const s = view.speed;
    if (typeof m !== 'number' || m < 0) return Number.POSITIVE_INFINITY;
    if (typeof s !== 'number' || !(s > 1)) return Number.POSITIVE_INFINITY;
    return (m / s) * 1000;
  }

  /**
   * 这条播多说。
   *
   * 旧规则是"等超过 3 秒就压成只播站名"——那是错的：实机 14:05 那单在距终点 499 m、
   * 还有 13 秒余量的地方被压成 0.62 秒的"拉科鲁尼亚"一声，既没说清什么事，也没换来任何好处。
   * 压不压该看"还来不来得及"，不是"等了多久"：
   *   余量 > 完整时长 + 3 秒 → 完整播（等它说完都够）
   *   余量够说核心句        → 前句 + 站名（保住"什么事 + 哪一站"）
   *   只剩几秒              → 只报站名
   * 到站广播（stopFirst）不按"百步下一句还有几秒"的预测砍尾段（实机 13:14 终点停在勒阿弗尔：
   * 百步事实信号是 clear，仅因预测 nextIn 较近就被压成 core，尾句整段没播）。
   * @param {NonNullable<typeof pending>} job
   * @param {boolean} stopFirst
   * @param {{yield: boolean, reason?: string, nextIn?: number | null}} verdict
   */
  function formFor(job, stopFirst, verdict) {
    const full = durationOf(job.kind, 'full');
    if (full <= 0) return 'full';

    if (stopFirst) {
      // 到站优先：不让路、不精简——中途到站 arrive 与终点 finish 都完整播「前句 + 站名 + 尾句」。
      // 百步确实在忙也照样完整说：撞上时播放层会暂挂让位，它说完接着播，不拿"它在忙"换砍尾段。
      return 'full';
    }
    if (job.kind === 'welcome') {
      // 欢迎语同理不精简：核心形态只剩"各位旅客，本车开往 X"，20 秒安全提醒整段没了。
      // 预测的 nextIn 只说明百步可能开口，播放层会暂挂让位（实机 11:50 就是被 nextIn 压成 core）。
      return 'full';
    }

    const core = durationOf(job.kind, 'core');
    const name = durationOf(job.kind, 'name');
    const nextIn = verdict.nextIn;

    // 快到站时别压成光站名：「比利亚雷阿尔」四个字听不出是"即将到站"（实机 13:38 那单，
    // 距站 467 m、百步 2 秒后要报环岛，approaching 被砍成 0.7 s 纯站名）。至少说核心句
    // "各位旅客，车辆即将到达，[站名]"；百步真开口时播放层会暂挂让位、说完接回。
    if (job.kind === 'approaching' && typeof nextIn === 'number' && nextIn < full) {
      log(`它 ${(nextIn / 1000).toFixed(1)}s 后开口，approaching 改核心形态（${(core / 1000).toFixed(1)}s，不压成纯站名）`);
      return 'core';
    }

    // 它马上就要开口：选"能赶在它前面说完"的最长形态，抢完就收。
    if (typeof nextIn === 'number' && nextIn < full) {
      if (core + 300 <= nextIn) {
        log(`它 ${(nextIn / 1000).toFixed(1)}s 后开口，${job.kind} 改核心形态（${(core / 1000).toFixed(1)}s）`);
        return 'core';
      }
      if (name + 300 <= nextIn) {
        log(`它 ${(nextIn / 1000).toFixed(1)}s 后开口，${job.kind} 只报站名（${(name / 1000).toFixed(1)}s）`);
      }
      return 'name';
    }

    // 它一时不会开口：看自己还剩多少路。余量够就完整播，别为了"等久了"白丢信息。
    const left = timeLeft();
    if (left > full + SLACK_MS) return 'full';
    if (left > core + 1500) return 'core';
    return 'name';
  }

  /** @param {number} t */
  function flush(t) {
    if (!pending) return;

    // 上一条还没说完：只有更急的（或砍寒暄）才能插，否则等它播完。
    // playingActive 是真实播报状态：被百步暂挂时实际结束会晚于名义 playingUntil，
    // 此时仍算在播，避免按名义时长提前接话把长播报尾部切掉。
    const ready = Math.max(lastAt + minGapMs, playingUntil);
    if (playingActive || t < ready) {
      // 上一条还没播完就不抢：等下一条 tick 再看，等待上限由 queuedAt + waitCap 控制。
      if (!canPreempt(pending.kind, playingKind, t - lastAt)) return;
    }

    const verdict = shouldYield();
    // 事件信号只说明百步真的在出声/排队，预测路径才有"下一句几秒后开口"；
    // 事实说明它确实还在播时放宽等待上限，别卡在复合提示中间起播又被暂挂。
    const playing = 'playing' in verdict ? verdict.playing : undefined;
    const factSpeaking = verdict.reason === 'baibu-voice' && playing !== false;
    const waitCap = factSpeaking ? YIELD_FACT_WAIT_MS : yieldWaitMs;

    // 正常最多等 waitCap 就该播了。超过上限 4 秒还没播，说明被什么卡住了，记一行。
    const overdue = pending.queuedAt + waitCap + 4000;
    if (t - overdue >= 0 && t - overdue < 250) {
      log(
        `排队 ${((t - pending.queuedAt) / 1000).toFixed(1)}s 未播 · ${pending.kind} · ready 差 ${Math.max(
          0,
          Math.round((playingUntil - t) / 1000),
        )}s · 上一条=${playingKind || '(无)'}`,
      );
    }

    /**
     * 到站优先（用户定的 A）：客运广播是服务承诺，车已停/已进站就完整播完，
     * 不让路、不精简、也不因百步在报"已到达目的地"而省略。代价是那几秒会盖住导航，
     * 但停车状态下的路口指令本来也不该照做。
     */
    const stopFirst = pending.kind === 'finish' || pending.kind === 'arrive';
    /** 到站类播报不让路时的日志标签：终点是 finish-first，中途到站是 arrive-first。 */
    const firstLabel = pending.kind === 'arrive' ? 'arrive-first' : 'finish-first';

    /**
     * 到站不让路（客运承诺），但百步正在报"已到达目的地"时要等它说完——
     * 两条一起说"到了"是最刺耳的重叠。上限 4 秒，之后照播核心句。
     */
    if (stopFirst && verdict.reason === 'baibu-arrive' && t < pending.queuedAt + ARRIVE_WAIT_MS) {
      setYield('baibu-arrive');
      return;
    }

    if (!stopFirst && verdict.yield && t < pending.queuedAt + waitCap) {
      setYield(verdict.reason);
      return;
    }

    const job = pending;
    pending = null;
    job.form = formFor(job, stopFirst, verdict);

    announced.add(job.key);
    lastAt = t;
    playingKind = job.kind;
    playingUntil = t + Math.max(0, durationOf(job.kind, job.form));
    setYield(stopFirst ? firstLabel : verdict.yield ? 'timeout' : '');
    view = { ...view, last: job.kind, brief: job.form !== 'full', form: job.form };
    log(
      `播报 ${job.kind}${FORM_LABEL[job.form]} · 站=${job.slug || '(无站名)'}${job.name ? `(${job.name})` : ''} · 距=${Math.round(
        view.metres ?? 0,
      )}m` +
        `${view.stopIndex !== null ? ` · 第 ${view.stopIndex + 1}/${view.stopCount} 站` : ''} · 让路=${
          stopFirst ? firstLabel : verdict.reason
        }`,
    );
    const seq = ++speakSeq;
    playingActive = false;
    let result;
    try {
      result = speak(job.kind, { slug: job.slug, name: job.name, form: job.form });
    } catch (error) {
      log(`播报失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (result && typeof /** @type {any} */ (result).then === 'function') {
      playingActive = true;
      Promise.resolve(result).then(
        () => {
          if (seq !== speakSeq) return;
          playingActive = false;
          // 实际结束可能晚于名义时长（被百步暂挂）：把占麦终点推到真实结束时刻。
          playingUntil = Math.max(playingUntil, now());
        },
        (error) => {
          log(`播报失败：${error instanceof Error ? error.message : String(error)}`);
          if (seq !== speakSeq) return;
          playingActive = false;
          playingUntil = Math.max(playingUntil, now());
        },
      );
    }
  }

  /**
   * 每 250 ms 一次。
   * @param {ReturnType<import('./trip.js').readTrip>} trip
   */
  function tick(trip) {
    const t = now();

    if (!trip) {
      // 到站后游戏清掉路线（结算画面 / 行程结束）时，正在播的到站播报必须说完：
      // 实机 12:29 finish 全长约 13.4 s，路线在 10.6 s 就清空了，
      // 直接 clearPlaying + onSilence 会把尾句切掉。其余播报（欢迎语等）照旧立刻停。
      const arrivalSpeaking = playingActive && (playingKind === 'finish' || playingKind === 'arrive');
      pending = null;
      lastStopKey = null;
      legKey = '';
      routeKey = '';
      reached = null;
      announced.clear();
      if (arrivalSpeaking) {
        // 不清占麦：让 speak 的 Promise 正常落定后再更新状态；也不调 onSilence。
        playable = false;
      } else {
        clearPlaying();
        if (playable) {
          playable = false;
          onSilence();
        }
      }
      thinWarned = false;
      // 行程结束就忘掉"这一单欢迎过"：routeId 为空时，新订单靠 站数|段数 区分，
      // 残留的 welcomeRoute / welcomeWaitKey 会把下一单的欢迎语吞掉或跳过等站名。
      welcomeRoute = null;
      welcomeStageCount = 0;
      welcomeStageIndex = -1;
      welcomeWaitKey = '';
      welcomeWaitAt = 0;
      view = blankView();
      onView(view);
      return;
    }

    // 不能播分两档：
    //   silent：自动播报关了 / 游戏画面不在前台 → 立刻停声、清排队；
    //   paused：游戏暂停（Esc 菜单、公交站面板点「下车乘客」时游戏会短暂暂停一两秒）→
    //           不发起新播报，但不打断正在播的那条，否则到站播报会被拦腰切断。
    const silent = !enabled || !trip.shown;
    const paused = !silent && trip.paused;
    view = {
      active: true,
      paused: trip.paused,
      shown: trip.shown,
      metres: trip.metres,
      stopIndex: trip.stopIndex,
      stopCount: trip.stopCount,
      isLast: trip.isLast,
      passed: trip.passed,
      slug: trip.slug,
      name: trip.name,
      sourceName: trip.sourceName,
      nameSource: trip.nameSource,
      stageIndex: trip.stageIndex,
      stageCount: trip.stageCount,
      stopsSource: trip.stopsSource,
      metresSource: trip.metresSource ?? '',
      fallback: trip.fallback,
      last: view.last,
      brief: view.brief,
      form: view.form,
      dropped: view.dropped,
      yield: lastYield,
      navigationDistance: trip.navigationDistance,
      speed: trip.speed,
      speedLimit: trip.speedLimit,
    };

    // 换段/换单才清去重；中途绕路（如进加油站）重新规划路线只换了几何路线指纹，
    // 目标站还是同一站，announced / lastStopKey 必须保留，否会把同一站再报一遍。
    const tripRouteKey = trip.routeKey ?? '';
    const nextLegKey = legKeyOf(trip);
    if (nextLegKey !== legKey) {
      // 换段竞态：宿主先推进 stage（段号/目标已变）而 route 还是上一段旧路线，
      // 此时 reached 要留着继续拦住旧路线残影，等 routeKey 变化再清。
      const staleRace =
        !!reached &&
        reached.routeKey === tripRouteKey &&
        reached.stopNode === trip.stopNode &&
        reached.stageIndex < trip.stageIndex;
      legKey = nextLegKey;
      announced.clear();
      lastStopKey = null;
      lastAt = 0;
      pending = null;
      thinWarned = false;
      if (!staleRace) reached = null;
    }
    if (tripRouteKey !== routeKey) {
      routeKey = tripRouteKey;
      reached = null;
    }

    // 记录"已到达当前站"的快照（暂停时也要记，恢复后照样能认出换段竞态）。
    // 同一路线同一节点只记第一次到达的段号，段号后来推进了但路线没换 → eventOf 暂缓判定。
    if (trip.passed || (trip.metres <= ARRIVE_STOP_M && stoppedNow(trip))) {
      if (!reached || reached.routeKey !== tripRouteKey || reached.stopNode !== trip.stopNode) {
        reached = { routeKey: tripRouteKey, stopNode: trip.stopNode, stageIndex: trip.stageIndex };
      }
    }

    if (silent) {
      // 哪一项挡的要看得到：enabled=自动播报开关，shown=游戏画面不在前台（此时 paused 也可能为真）。
      if (!lastSilent) log(`静音 · enabled=${enabled} paused=${trip.paused} shown=${trip.shown}`);
      lastSilent = true;
      lastPaused = false;
      lastCanPlay = false;
      pending = null;
      // 静音会停声：清掉占麦状态，否则恢复后旧的 playingUntil 会挡住新播报，
      // 旧播放的 Promise 落定时也不该再改状态。
      clearPlaying();
      if (playable) {
        playable = false;
        onSilence();
      }
      onView(view);
      return;
    }

    if (paused) {
      // 暂停只拦住"新的播报"：不清 pending、不清占麦、不调 onSilence，正在播的片段照常播完；
      // 排队的等恢复后照常走 stillValid 判定，过期就放弃，不过期就补播。
      if (!lastPaused) log('游戏暂停 · 不发起新播报（正在播的照常播完）');
      lastPaused = true;
      lastSilent = false;
      lastCanPlay = false;
      onView(view);
      return;
    }

    lastSilent = false;
    lastPaused = false;
    playable = true;
    if (!lastCanPlay) {
      lastCanPlay = true;
      log('恢复可播');
    }
    if (!stopsTrustworthy(trip) && !thinWarned) {
      // 只有路线终点兜底（宿主没给站表）时留一行：告诉以后看日志的人"这一单是直达单"，
      // 不是插件坏了。播报本身照常按距离走，不会因为缺站表就不说话。
      thinWarned = true;
      log(`站表无中间站（来源=${trip.stopsSource} · ${trip.stopCount} 站 · 距 ${Math.round(trip.metres ?? 0)}m）→ 按直达单播报`);
    }

    // 欢迎语整单一次：按"订单"记，不随换段（routeKey 变化）重播。
    // routeId 为空时同一订单的各段只能靠 站数|段数 认出来（不能再用 tripKeyOf，它含 routeKey）。
    const orderKey = trip.routeId || `order:${trip.stopCount}|${trip.stageCount}`;
    if (welcomeOn && welcomeRoute !== orderKey) {
      // 同一订单中途改道导致 routeId / 站数变化：段号没有回退（>= 欢迎时所在段）就不重播。
      const sameOrder =
        welcomeRoute !== null &&
        welcomeStageCount > 0 &&
        trip.stageCount === welcomeStageCount &&
        trip.stageIndex >= welcomeStageIndex;
      if (sameOrder) {
        welcomeRoute = orderKey;
        welcomeWaitKey = '';
        log(`欢迎语 同单换路线不重播 · 段=${trip.stageIndex + 1}/${trip.stageCount}`);
      } else {
        // 站名还没到（schedule 晚一点下发，或地图反查还在拉）：最多等 2 秒，一到就播。
        if (!trip.slug) {
          if (welcomeWaitKey !== orderKey) {
            welcomeWaitKey = orderKey;
            welcomeWaitAt = t;
          }
          if (t - welcomeWaitAt < WELCOME_NAME_WAIT_MS) {
            onView(view);
            return;
          }
          log(`欢迎语 等站名 ${((t - welcomeWaitAt) / 1000).toFixed(1)}s 未到，先播无站名版`);
        }
        log(`欢迎语触发 · 站=${trip.slug || '(无站名)'}`);
        welcomeWaitKey = '';
        welcomeRoute = orderKey;
        welcomeStageCount = trip.stageCount;
        welcomeStageIndex = trip.stageIndex;
        const welcomeStopKey = stopKeyOf(trip);
        announced.add('trip:welcome');
        // 欢迎语第一句「本车开往 X」已覆盖首站 next「下一站 X」：把首站 next 记为已播，
        // 否则下一 tick 触发的 next 要么在排队时直接替换掉 welcome（百步正在说时），
        // 要么在 4.8 秒后顶掉欢迎语，把后面 20 秒安全提醒整段省掉。
        announced.add(`${welcomeStopKey}:next`);
        pending = {
          kind: 'welcome',
          key: 'trip:welcome',
          stopKey: welcomeStopKey,
          slug: trip.slug,
          name: trip.name,
          stopNode: trip.stopNode,
          queuedAt: t,
          form: 'full',
        };
        flush(t);
        onView(view);
        return;
      }
    }

    const kind = eventOf(trip);
    // 用户关掉的那一类不排队：不记 announced，换站/进提前量等事件下次照常判定，
    // 之后重新打开开关也不会补播已经错过的内容。
    if (kind && kindOn[kind] !== false) queue(kind, trip, t);
    // 等太久、车已过站：先放弃，再谈播不播。
    if (pending && !stillValid(pending, trip)) {
      const job = pending;
      pending = null;
      drop(job, '过期（站已变或已过站）');
    }
    flush(t);
    onView(view);
  }

  return {
    tick,
    stop() {
      pending = null;
      playable = false;
      clearPlaying();
    },
    /** @param {boolean} value */
    setEnabled(value) {
      enabled = value;
      if (!value) {
        pending = null;
        clearPlaying();
        if (playable) {
          playable = false;
          onSilence();
        }
        log('自动播报 关');
      } else {
        log('自动播报 开');
      }
    },
    /** @param {number} metres */
    setApproach(metres) {
      // 范围单点在 config.js，避免与 main.js 设置夹取范围漂移。
      if (Number.isFinite(metres)) approach = Math.max(APPROACH_MIN, Math.min(APPROACH_MAX, Math.round(metres)));
    },
    /** @param {boolean} value */
    setWelcome(value) {
      welcomeOn = value;
    },
    /** 播报类型开关：缺省项按开启处理（normalizeKinds）。 @param {Record<string, boolean> | unknown} next */
    setKinds(next) {
      kindOn = normalizeKinds(next);
    },
    /**
     * 试听：不受自动开关和去重限制，但仍走同一个声音出口。
     * 同时登记占麦（lastAt / playingKind / playingUntil），否则状态机会以为上一段自动播报
     * 还在播，或下一段和试听叠在一起。
     * @param {ClipKind} kind
     */
    preview(kind) {
      const t = now();
      lastAt = t;
      playingKind = kind;
      playingUntil = t + Math.max(0, durationOf(kind, 'full'));
      log(`试听 ${kind} · 站=${view.slug || '(无站名)'}${view.name ? `(${view.name})` : ''}`);
      const seq = ++speakSeq;
      playingActive = false;
      let result;
      try {
        result = speak(kind, { slug: view.slug, name: view.name, form: 'full' });
      } catch (error) {
        log(`试听失败：${error instanceof Error ? error.message : String(error)}`);
        return Promise.resolve();
      }
      if (result && typeof /** @type {any} */ (result).then === 'function') {
        playingActive = true;
        return Promise.resolve(result).then(
          () => {
            if (seq !== speakSeq) return;
            playingActive = false;
            playingUntil = Math.max(playingUntil, now());
          },
          (error) => {
            log(`试听失败：${error instanceof Error ? error.message : String(error)}`);
            if (seq !== speakSeq) return;
            playingActive = false;
            playingUntil = Math.max(playingUntil, now());
          },
        );
      }
      return Promise.resolve();
    },
    /**
     * 登记一次手动播放占麦（提示音等，不由自动播报发出）。
     * playingKind 用不对应任何 ClipKind 的标记：canPreempt 查不到其优先级，
     * 自动播报会等它占完再开口，而不是立刻把它切掉。
     * @param {number} durationMs
     */
    manual(durationMs) {
      const t = now();
      speakSeq += 1;
      playingActive = false;
      lastAt = t;
      playingKind = /** @type {any} */ ('manual');
      playingUntil = t + Math.max(0, Number(durationMs) || 0);
    },
    get view() {
      return view;
    },
    get enabled() {
      return enabled;
    },
  };
}
