// @ts-check
/**
 * 百步地图协作层。
 *
 * 百步没有对外接口，但它把两样东西留在同一份 localStorage 里：
 *   westplay.plugins.baibu.settings  语音开关、音量、播报时音乐策略
 *   baibu-cluster                    仪表数据（当前路段、到下一个转向、变道提示、车速）
 *
 * 只读、只判断"它现在是不是在说话"，不改百步任何设置。读不到就当作未知：不占麦，也不影响播报。
 *
 * 为什么不看距离看秒数：百步的播报时机是秒数驱动的（westplay-lane-voice.js 的
 * VOICE_TIMING = { far: 40, near: 14, now: 4 }），路口前 40 / 14 / 4 秒各说一次，
 * near 那次是复合句（前方X米右转 + 请走右侧两条车道 + 然后靠右行驶，2~3 个片段，4~8 秒）。
 * "距路口 250 m 内算占麦"在 50 km/h 时是 18 秒、90 km/h 时是 10 秒，窗口宽度随车速飘，
 * 根本卡不住它开口的那几秒。这里改成：用 cluster 的距离和车速算出剩余秒数，
 * 跨过 40 / 14 / 4 这三个门槛的那一刻，就是它张嘴的那一刻。
 */

const SETTINGS_KEY = 'westplay.plugins.baibu.settings';
const FEED_KEY = 'baibu-cluster';
/**
 * 协作协议 v1（见 PLAN-VoiceLock-v1.md）。
 * 百步补丁把 player.busy（playing || queue.length）写进 BUSY_KEY——这是**事实**，不是预测。
 * 我们反过来把"正在播报到什么时候"写进 wp-coach-until，供补丁礼貌延后。
 */
const PROTO = 1;
const BUSY_KEY = 'wp-voice-busy';
const UNTIL_KEY = 'wp-coach-until';
/** 信号超过这么久没更新就当作没有：补丁未生效，或百步已经停了。 */
const BUSY_FRESH_MS = 1500;
/** 百步仪表数据几秒写一次；超过这个时间就认为不新鲜。 */
const FRESH_MS = 2500;
/** 车速未知时退回距离判定：这个距离内认为它可能在报路口。 */
const TURN_WINDOW_M = 250;
/** 秒数门槛对应的"它要说多久"（含片段间的 120 ms 停顿）。 */
const WINDOWS = [
  { at: 40, leadMs: 4000 }, // 前方五百米右转（+ 进入 A7，实测 2.1 / 3.9 秒）
  { at: 14, leadMs: 7000 }, // 近路口：转向 + 车道 + 然后，实测 6.5 秒
  { at: 4, leadMs: 2500 }, // 现在右转，实测 1.8 秒
];
/** 没有上一次采样时，用这个带宽判断"正在窗口里"。 */
const BAND = 1.5;
/** 变道提示只说一句。 */
const CHANGE_MS = 2500;
/** 到站提示（arrived 实测 3.6 s）。 */
const ARRIVE_MS = 4000;
/** 只在这个距离内认到站提示：20 km 外它也可能是 arrive，全程占麦就没法报站了。 */
const ARRIVE_NEAR_M = 250;

/**
 * @param {{read?: (key: string) => string | null, now?: () => number}} [options]
 */
export function createBaibu(options = {}) {
  const read =
    options.read ??
    ((key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    });
  const now = options.now ?? (() => Date.now());

  /** 占麦到什么时候，以及为什么。 */
  let holdUntil = 0;
  let holdReason = '';
  /** 上一次采样到的"到路口还剩几秒"，用来判跨门槛。 */
  let lastSeconds = null;
  /** 上一次采样的路口 + 转向；换路口就重算，避免拿旧值比出假跨门。 */
  let lastKey = '';
  /** 退回距离判定时，上一次是否已经在路口范围内（边沿触发用）。 */
  let fallbackNear = false;
  /**
   * cluster 的 change 是**状态**不是事件：需要变道时它一直挂着。
   * 只用"刚刚出现"那一刻算一次，否则每 250 ms 续一次 3 秒，就变成全程占麦。
   */
  let lastChange = '';

  /**
   * 解析结果按"原文串"缓存：内容没变就不重复 JSON.parse。
   * 一个 tick 里 speaking() 会被问两三次，界面刷新也走这里。
   * @type {Map<string, {raw: string, value: any}>}
   */
  const parsed = new Map();

  /** @param {string} key */
  function json(key) {
    let raw = null;
    try {
      raw = read(key);
    } catch {
      return null;
    }
    if (!raw) return null;
    const hit = parsed.get(key);
    if (hit && hit.raw === raw) return hit.value;
    try {
      const value = JSON.parse(raw);
      const result = value && typeof value === 'object' ? value : null;
      parsed.set(key, { raw, value: result });
      return result;
    } catch {
      return null;
    }
  }

  /** 百步的语音设置。字段缺失时用 null 表示"不知道"。 */
  function settings() {
    const saved = json(SETTINGS_KEY);
    const voice = saved && typeof saved.voice === 'boolean' ? saved.voice : null;
    const volume = saved && Number.isFinite(saved.voiceVolume) ? Number(saved.voiceVolume) : null;
    const music = saved && typeof saved.voiceMusic === 'string' ? saved.voiceMusic : null;
    return { voice, volume, music };
  }

  /** 百步写到仪表上的那一帧。 */
  function feed() {
    const value = json(FEED_KEY);
    if (!value) return null;
    return {
      at: Number.isFinite(value.at) ? Number(value.at) : 0,
      towards: typeof value.towards === 'string' ? value.towards : null,
      distance: Number.isFinite(value.distance) ? Number(value.distance) : null,
      speed: Number.isFinite(value.speed) ? Number(value.speed) : null,
      route: value.route === true,
      turn: typeof value.turn === 'string' ? value.turn : null,
      change: value.change ?? null,
      junction: value.junction ?? null,
      coach: value.coach === true,
      left: Number.isFinite(value.left) ? Number(value.left) : null,
      minutes: Number.isFinite(value.minutes) ? Number(value.minutes) : null,
    };
  }

  /**
   * 百步补丁写进来的"我现在真的在说话"。
   *
   * 这是本方案的关键：它由 westplay-lane-voice.js 的 `player.busy`（`playing || queue.length`）
   * 直接得来，是事实而不是预测。读不到（没打补丁、百步已停、协议版本不符）就返回 null，
   * 调用方自动退回下面的预测路径——这是升级后的降级通道，功能不会坏。
   * @returns {{busy: boolean, queued: number, at: number} | null}
   */
  function fact() {
    // 不走 json() 的原文缓存：这个键每秒都被心跳重写，缓存只会增加一次比较，
    // 但万一读到过一份解析失败的内容（写入瞬间），缓存会把 null 一直留在那儿。
    let raw = null;
    try {
      raw = read(BUSY_KEY);
    } catch {
      return null;
    }
    if (!raw) return null;
    /** @type {any} */
    let saved = null;
    try {
      saved = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!saved || saved.v !== PROTO) return null;
    const at = Number(saved.at);
    if (!Number.isFinite(at) || now() - at > BUSY_FRESH_MS) return null;
    return {
      busy: saved.busy === true,
      /** v3 补丁才有：是否真的在出声。旧补丁没有这个字段 → null。 */
      playing: typeof saved.playing === 'boolean' ? saved.playing : null,
      queued: Number(saved.queued) || 0,
      at,
    };
  }

  /**
   * 它此刻**真的在出声**吗。
   *
   * 只认 `playing`（v3 补丁加的）。`busy` 不够：被我们礼貌推后的提示会让 `busy` 为真，
   * 但那时它是静音的——拿 busy 来判断"要不要暂停自己的播报"会来回抖。
   * 旧补丁没有 playing → 返回 false，不做动态让位（保持原行为，等升级补丁）。
   */
  function speakingNow() {
    const truth = fact();
    return !!truth && truth.playing === true;
  }

  /**
   * 记一次占麦。多个原因叠加时取最长的那个。
   * @param {number} ms
   * @param {string} reason
   */
  function hold(ms, reason) {
    const until = now() + ms;
    if (until > holdUntil) {
      holdUntil = until;
      holdReason = reason;
    }
  }

  /**
   * 它现在在说话吗？返回"还要占多久"，而不只是一个布尔。
   * nextIn 是"它下一句大概多久后开口"：我们自己的播报有 9.7 秒长，
   * 起播时安静不代表说完了还安静，所以要能预判下一次窗口。
   * @returns {{busy: boolean, reason: string, until: number, waitMs: number, seconds: number | null, nextIn: number | null}}
   */
  function speaking() {
    const t = now();
    /** 它下一句还有多久开口（ms）；数据不够就是 null。 */
    let nextIn = null;

    /** @param {string} reason */
    const idle = (reason) => ({
      busy: false,
      reason,
      until: holdUntil,
      waitMs: 0,
      seconds: lastSeconds,
      nextIn: nextIn,
    });

    const saved = settings();
    // 读不到 ≠ 关着：百步只在用户改过设置时才落盘（entry.js 第 94 行），
    // 从没改过就没有这个键，而它的默认值是"语音开着"。当成关着会永远不让路。
    if (saved.voice === false) return idle('baibu-voice-off');

    const scene = feed();
    if (!scene || t - scene.at > FRESH_MS) {
      lastSeconds = null;
      return idle('baibu-no-feed');
    }

    const key = `${scene.junction?.key ?? ''}:${scene.turn ?? ''}`;
    if (key !== lastKey) {
      lastKey = key;
      lastSeconds = null;
    }

    // cluster.speed 是百步按 km/h 写好的；distance 是 game metres。
    const metresPerSecond = scene.speed !== null && scene.speed > 0 ? scene.speed / 3.6 : 0;
    const seconds =
      metresPerSecond > 0 && scene.distance !== null && scene.distance > 0
        ? scene.distance / metresPerSecond
        : null;

    // 它下一句还有多久开口：越过哪些门槛就对应哪些时间点。
    if (seconds !== null) {
      for (const window of WINDOWS) {
        if (seconds <= window.at) continue;
        const wait = (seconds - window.at) * 1000;
        if (nextIn === null || wait < nextIn) nextIn = wait;
      }
    }

    if (seconds !== null) {
      fallbackNear = false;
      for (const window of WINDOWS) {
        const crossed = lastSeconds !== null && lastSeconds > window.at && seconds <= window.at;
        const inside = lastSeconds === null && Math.abs(seconds - window.at) <= BAND;
        if (crossed || inside) hold(window.leadMs, scene.turn === 'arrive' ? 'baibu-arrive' : 'baibu-turn');
      }
      lastSeconds = seconds;
    } else {
      // 车速或距离缺失：退回距离判定，只认"刚进入路口范围"那一下。
      // 不能每 tick 都 hold：车停着时 distance 不变，每 250 ms 续 4 秒就变成永久让路
      // （实机 18:38：让路开始 · baibu-turn · 它下一句 未知，之后再没结束过，整段没播报）。
      lastSeconds = null;
      const turning = scene.route && !!scene.turn && scene.turn !== 'arrive';
      const nearTurn =
        turning && scene.distance !== null && scene.distance > 0 && scene.distance < TURN_WINDOW_M;
      if (nearTurn && !fallbackNear) hold(4000, 'baibu-turn');
      fallbackNear = nearTurn;
    }

    // 变道提示是事件型的，没有可预测的秒数；而且它是状态，只在出现/变化那一下算一次。
    // 到站提示不在 40/14/4 秒窗口里：`turn.*.arrive`（前方 X 米到达目的地）和 `arrived`
    // 是按距离报的，靠秒数永远预测不到。终点前 250 m 内它随时会开口，这一段我们本来也不该抢话——
    // 否则到站广播会整段盖住"已到达目的地附近"（实机 14:05 的终点就是这么打架的）。
    const arriving = typeof scene.turn === 'string' && scene.turn.includes('arriv');
    if (arriving && (scene.distance === null || scene.distance <= ARRIVE_NEAR_M)) {
      hold(ARRIVE_MS, 'baibu-arrive');
    }

    const change = scene.change;
    const changeKey =
      change && typeof change === 'object'
        ? `${change.side ?? ''}:${change.lanes ?? ''}:${Math.round((Number(change.distance) || 0) / 50)}`
        : '';
    const nearChange = !!changeKey && (!Number.isFinite(Number(change.distance)) || Number(change.distance) < 400);
    if (nearChange && changeKey !== lastChange) hold(CHANGE_MS, 'baibu-change');
    lastChange = nearChange ? changeKey : '';

    // 有事实就用事实——不再猜它什么时候张嘴。
    // 注意 busy === false 时连预测出来的 holdUntil 也不认：change 是状态、窗口可能刚跨过，
    // 这些都会误判成"它还在说"；它自己报的 busy 才是真的。
    const truth = fact();
    if (truth) {
      if (!truth.busy) return idle('baibu-clear');
      // 它正在说这一句，nextIn 无从得知——交回 formFor 按我们自己的余量决定说多长。
      return {
        busy: true,
        reason: 'baibu-voice',
        until: t + BUSY_FRESH_MS,
        waitMs: BUSY_FRESH_MS,
        seconds,
        nextIn: null,
      };
    }

    if (t < holdUntil) {
      return { busy: true, reason: holdReason, until: holdUntil, waitMs: holdUntil - t, seconds, nextIn };
    }
    return idle('baibu-clear');
  }

  /**
   * 向后兼容的布尔视图。
   * @returns {{yield: boolean, reason: string}}
   */
  function shouldYield() {
    const verdict = speaking();
    return { yield: verdict.busy, reason: verdict.reason };
  }

  /** 界面用：开 / 关 / 未知。 */
  function label() {
    const voice = settings().voice;
    return voice === true ? '开' : voice === false ? '关' : '默认开';
  }

  /** 百步是否在写仪表数据（运行中，不代表有路线）。 */
  function running() {
    const scene = feed();
    return !!scene && now() - scene.at <= FRESH_MS;
  }

  /**
   * 百步是否真正在跑：有新鲜的仪表数据或事实信号。
   * 没装百步地图时两者都不存在（残留的旧键早已过期），不能把它当成"语音开着"。
   */
  function active() {
    return running() || shared();
  }

  /**
   * 是否见过百步留下的任何键（含过期的），用来区分
   * "没装百步、无需打补丁" 和 "装了百步但补丁没生效"。
   */
  function detected() {
    for (const key of [SETTINGS_KEY, FEED_KEY, BUSY_KEY]) {
      try {
        if (read(key) != null) return true;
      } catch {
        /* 读不到就看下一个键 */
      }
    }
    return false;
  }

  /** 界面用：当前路段（'A1'、'25 号公路'），没有就 null。 */
  function road() {
    const scene = feed();
    if (!scene || now() - scene.at > FRESH_MS) return null;
    return scene.towards;
  }

  /**
   * 是否读到了百步补丁的事实信号。启动自检与界面角标用：
   * false 说明补丁没打（或百步升级后覆盖了），此时走的是预测，仍会偶发重叠。
   */
  function shared() {
    return fact() !== null;
  }

  return {
    settings,
    feed,
    speaking,
    shouldYield,
    shared,
    speakingNow,
    label,
    road,
    running,
    active,
    detected,
    keys: { PROTO, BUSY_KEY, UNTIL_KEY, BUSY_FRESH_MS },
  };
}
