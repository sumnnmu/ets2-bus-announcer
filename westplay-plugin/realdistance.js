// @ts-check
/**
 * 真实公里数：沿路线折线到下一站的实际几何米数（与百步 2.1.8 的「真实公里数」同一口径）。
 *
 * 游戏 telemetry / route.distances 是按区域比例（欧陆 19、英国 15、城市 3）把压缩地图的
 * 几何长度乘回去的"模拟公里"。这里换算成地图几何本身的实际公里：
 *   1. 优先：宿主地图画出的路线折线 `routeShown`（span 点集的原始米数，天然按区域）。
 *      车当前位置沿折线 `locate`，下一站节点沿折线 `alongOf`，两者差值 = 真实剩余米数。
 *   2. 拿不到折线时：行驶中实测的比例（导航剩余米数的减少量 ÷ 车实际移动的几何米数）。
 *      实测比例只属于当前这条路线的路况，换路线时重置，避免把城内实测的 ~3 倍比例
 *      拿来乘下一段 400 km 的城际路线（实机 12-22 20:12: 130799m 假距离，0.3 s 后才被轨迹纠正）。
 *      实测比例按区域格存进宿主 storage，同区域冷启动直接沿用
 *      （英国 15、城市 3 这类非默认区域不用再等行驶约 40 m 才准）；一有本路线的新实测就立刻替换。
 *   3. 还没有实测比例：地图数据的 `scale`（地图页开过时）→ 区域记忆 → 默认比例 19
 *      （宿主持有 api.map 但地图页没开过时，与百步同一口径）。
 *   4. 宿主完全没有地图（连 `api.map` 都没有）：保留宿主原始 `distances`（旧行为），不做猜测。
 *
 * 只影响距离/剩余时间/到站阈值；站表、站名、班次、去重逻辑都不动。
 */

import { routeKeyOf } from './trip.js';

const SCALE_MIN = 1.5;
const SCALE_MAX = 40;
const DEFAULT_SCALE = 19;
const CELL = 250;
const MOVE_SAMPLE_M = 40;
const LOCATE_LIMIT_M = 25;
const ALONG_LIMIT_M = 40;
/** 区域记忆网格：游戏坐标 ≈ 真实米，10 km 一格（城内 3 与城外 19 不再挤在同一格互相覆盖），最多 64 格。 */
const COORD_CELL = 10000;
const MAX_SAVED_CELLS = 64;
const SAVED_KEY = 'realScale';
/** 路线重排瞬间 routeShown 滞后时，轨迹距离最多沿用上一帧这么久（避免 1.5 km 掉成 376 m）。 */
const TRACK_HOLD_MS = 1500;
/** 区域记忆结构版本：v2 起改为 10 km 格；旧的 100 km 格（v1）不再读取，避免旧城内比例污染。 */
const SAVED_VERSION = 2;

/** @param {unknown} value */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 地图上的 routeShown 与 state.route 是不是同一条路线。
 * 宿主给插件的 state 是只读拷贝、地图上下文里是原对象，不能用 `===` 比较；
 * 比较 id、节点/路径数量与首中尾三个节点的坐标（新路线或改道后节点会变）。
 * @param {any} shown
 * @param {any} route
 */
export function sameRoute(shown, route) {
  const own = shown?.route;
  if (!own || !route) return false;
  if (own === route) return true;
  if (own.id != null && route.id != null && own.id !== route.id) return false;
  const a = own.nodes;
  const b = route.nodes;
  if (!a?.length || a.length !== b?.length || own.paths?.length !== route.paths?.length) return false;
  /** @param {any} one @param {any} other */
  const same = (one, other) =>
    Array.isArray(one) && Array.isArray(other) && one[0] === other[0] && one[1] === other[1];
  return (
    same(a[0]?.position, b[0]?.position) &&
    same(a.at(-1)?.position, b.at(-1)?.position) &&
    same(a[a.length >> 1]?.position, b[b.length >> 1]?.position)
  );
}

/**
 * 路线折线 → 可查询的轨迹。
 * @param {any} spans 地图 routeShown 的 spans（多个 span，每个是 [x, z] 点数组）
 */
export function createTrack(spans) {
  /** @type {number[][]} */
  const points = [];
  /** @type {number[]} */
  const along = [];
  for (const span of Array.isArray(spans) ? spans : []) {
    for (const p of Array.isArray(span) ? span : []) {
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      const last = points.length ? points[points.length - 1] : null;
      const step = last ? Math.hypot(p[0] - last[0], p[1] - last[1]) : 0;
      if (last && step < 0.05) continue;
      along.push(last ? along[along.length - 1] + step : 0);
      points.push([p[0], p[1]]);
    }
  }
  const length = along.length ? along[along.length - 1] : 0;

  /** @type {Map<string, number[]>} */
  const grid = new Map();
  /** @param {number} x @param {number} z */
  const cellOf = (x, z) => `${Math.floor(x / CELL)}_${Math.floor(z / CELL)}`;
  /** @param {string} key @param {number} segment */
  const addCell = (key, segment) => {
    const list = grid.get(key);
    if (list) list.push(segment);
    else grid.set(key, [segment]);
  };
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 2)) || 1;
    let lastKey = '';
    for (let s = 0; s <= steps; s += 1) {
      const key = cellOf(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
      if (key === lastKey) continue;
      lastKey = key;
      addCell(key, i);
    }
  }

  /**
   * 线段 i（points[i-1] → points[i]）上离 (x, z) 最近的点。
   * @param {number} i
   * @param {number} x
   * @param {number} z
   */
  const project = (i, x, z) => {
    const a = points[i - 1];
    const b = points[i];
    const len = along[i] - along[i - 1];
    if (!(len > 0)) return { distance: Math.hypot(x - a[0], z - a[1]), at: along[i - 1] };
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    const t = Math.max(0, Math.min(len, (x - a[0]) * ux + (z - a[1]) * uz));
    const px = a[0] + ux * t;
    const pz = a[1] + uz * t;
    return { distance: Math.hypot(x - px, z - pz), at: along[i - 1] + t };
  };

  /**
   * 折线上离 (x, z) 最近、且距离不超过 limit 的位置（沿路线的米数）；没有返回 null。
   * @param {number} x @param {number} z @param {number} limit
   */
  const nearest = (x, z, limit) => {
    let best = null;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let a = -1; a <= 1; a += 1) {
      for (let b = -1; b <= 1; b += 1) {
        const list = grid.get(`${cx + a}_${cz + b}`);
        if (!list) continue;
        for (const i of list) {
          const hit = project(i, x, z);
          if (hit.distance <= limit && (!best || hit.distance < best.distance)) best = hit;
        }
      }
    }
    return best;
  };

  return {
    length,
    /**
     * 车当前位置在路线上的里程（米）；偏离路线超过 limit 返回 null。
     * @param {number} x
     * @param {number} z
     * @param {number} [limit]
     */
    locate(x, z, limit = LOCATE_LIMIT_M) {
      return nearest(x, z, limit)?.at ?? null;
    },
    /**
     * 路线上的某个点（节点坐标）对应的里程（米）；离路线超过 limit 返回 null。
     * @param {number} x
     * @param {number} z
     * @param {number} [limit]
     */
    alongOf(x, z, limit = ALONG_LIMIT_M) {
      return nearest(x, z, limit)?.at ?? null;
    },
  };
}

/**
 * 节点坐标统一成 [x, z]：实机是 2 元 [x, z]，也兼容 [x, y, z]。
 * @param {unknown} position
 */
function pointOf(position) {
  if (!Array.isArray(position) || position.length < 2) return null;
  const x = Number(position[0]);
  const z = Number(position.length >= 3 ? position[2] : position[1]);
  return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null;
}

/**
 * @param {{
 *   getMap?: () => any,
 *   hasMap?: () => boolean,
 *   log?: (message: string) => void,
 *   storage?: {get?: (key: string, fallback?: any) => any, set?: (key: string, value: any) => void},
 *   now?: () => number,
 * }} [options]
 */
export function createRealDistance(options = {}) {
  const getMap = options.getMap ?? (() => null);
  const hasMap = options.hasMap ?? (() => false);
  const log = options.log ?? (() => {});
  const storage = options.storage;
  const now = options.now ?? (() => Date.now());

  /** @type {{length: number, locate: (x: number, z: number, limit?: number) => number | null, alongOf: (x: number, z: number, limit?: number) => number | null} | null} */
  let track = null;
  /** @type {any} */
  let trackSpans = null;
  /** 上次记录「真实公里 轨迹」时的长度 / 段数：按 ±100 m 迟滞去重，不因桶边界抖动刷屏。 */
  let trackLoggedLen = -1;
  let trackLoggedSpans = -1;
  /** 行驶实测的"游戏米 / 几何米"比例（EMA），只对当前路线有效；换路线时清零。 */
  let scale = 0;
  /** @type {{x: number, z: number, nav: number} | null} */
  let scaleFrom = null;
  let scaleRoute = '';
  /** 换路线后的首帧不读区域记忆（避免城内格 3 被用到出城长路线），等新路线实测或轨迹。 */
  let skipSaved = false;
  let lastSource = 'game';
  /** 最近一次读到的车坐标：查区域记忆比例用。 */
  let lastX = /** @type {number | null} */ (null);
  let lastZ = /** @type {number | null} */ (null);
  /** 区域记忆：10 km 坐标格 → 上次在该区域实测到的比例（按最近使用排序）。 */
  /** @type {Record<string, number>} */
  const savedCells = {};
  let savedLoaded = false;
  let savedLogged = '';
  /** 最近一次轨迹测得的到站米数（含判定范围键与时刻）：地图折线短暂滞后时沿用。 */
  let heldTrack = /** @type {{key: string, value: number, at: number} | null} */ (null);
  /** 当前比例来自区域记忆、还没被本路线的实测替换：第一个新样本直接换掉，不与记忆值做 EMA。 */
  let fromSaved = false;

  /**
   * 轨迹沿用范围键：同一段目标站 + 同一路线终点。
   * 换段（目标站变了）或换单（终点变了）立即失效，不会把上一站/上一段的 0 m 带到新一段。
   * @param {any} state
   */
  function holdKeyOf(state) {
    const stages = state?.schedule?.stages;
    const index = finite(state?.coach?.currentStage);
    const target = Array.isArray(stages) && index !== null ? String(stages[index]?.target ?? '') : '';
    const nodes = state?.route?.nodes;
    const end = pointOf(Array.isArray(nodes) ? nodes[nodes.length - 1]?.position : null);
    const endKey = end ? `${Math.round(end[0] / 20)}:${Math.round(end[1] / 20)}` : '';
    return `${target}|${endKey}`;
  }

  /** @param {number} x @param {number} z */
  const cellOf = (x, z) => `${Math.round(x / COORD_CELL)}:${Math.round(z / COORD_CELL)}`;

  function loadSaved() {
    if (savedLoaded) return;
    savedLoaded = true;
    try {
      const raw = storage?.get?.(SAVED_KEY, null);
      if (!raw || typeof raw !== 'object' || /** @type {any} */ (raw).v !== SAVED_VERSION) return;
      const cells = /** @type {any} */ (raw).cells;
      if (!cells || typeof cells !== 'object') return;
      for (const [key, value] of Object.entries(cells)) {
        const n = Number(value);
        if (Number.isFinite(n) && n > SCALE_MIN && n < SCALE_MAX) savedCells[key] = n;
      }
    } catch {
      /* 缓存坏了就当没有区域记忆 */
    }
  }

  /** @param {string} key @param {number} value */
  function saveCell(key, value) {
    if (!storage) return;
    const rounded = Math.round(value * 100) / 100;
    const previous = savedCells[key];
    if (previous !== undefined && Math.abs(previous - rounded) < 0.05) return;
    delete savedCells[key];
    savedCells[key] = rounded;
    const keys = Object.keys(savedCells);
    while (keys.length > MAX_SAVED_CELLS) {
      const oldest = keys.shift();
      if (oldest !== undefined) delete savedCells[oldest];
    }
    try {
      storage.set?.(SAVED_KEY, { v: SAVED_VERSION, cells: { ...savedCells } });
    } catch {
      /* 存不下只是下次重新测 */
    }
  }

  /** 读地图状态；宿主没有 map 或读失败都返回 null。 */
  function mapNow() {
    try {
      if (typeof getMap !== 'function') return null;
      return getMap() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * 每个 tick 开头同步路线折线与实测比例。
   * @param {any} state
   */
  function sync(state) {
    const route = state?.route ?? null;
    const shown = mapNow()?.routeShown ?? null;
    const spans = sameRoute(shown, route) ? shown.active ?? shown.spans : null;
    const usable = Array.isArray(spans) && spans.length > 0;
    if (!usable) {
      track = null;
      trackSpans = null;
    } else if (spans !== trackSpans) {
      track = createTrack(spans);
      trackSpans = spans;
      if (track.length > 0) {
        // 长度按 ±100 m 迟滞去重：宿主重算 routeShown 时同一路线会在 16274↔16340 m、
        // 10244↔10273 m 之间抖动（且 route.id 可能从 0 变成空串），按米取整或按桶取整
        // 都会在边界上连打多行（实机 12-23 11:32:01-02、12:32:13-15）。
        const changed =
          trackLoggedLen < 0 ||
          spans.length !== trackLoggedSpans ||
          Math.abs(track.length - trackLoggedLen) >= 100;
        if (changed) {
          trackLoggedLen = track.length;
          trackLoggedSpans = spans.length;
          log(`真实公里 轨迹 ${Math.round(track.length)}m · ${spans.length} 段`);
        }
      }
    }

    const telemetry = state?.telemetry;
    // 路线指纹必须含几何：多段班次 / 重算路线的 route.id 常为空串，只看 id 会以为没换路线。
    const routeKey = route ? routeKeyOf(route) : '';
    if (routeKey !== scaleRoute) {
      if (scaleRoute) {
        // 换路线（换段 / 重算 / 换单）：上一条路线的实测比例只属于当时的路况，
        // 不能直接拿来乘新路线的整段长度；同时先不读区域记忆，等新路线轨迹或新样本。
        scale = 0;
        fromSaved = false;
        skipSaved = true;
      }
      scaleRoute = routeKey;
      scaleFrom = null;
    }
    const nav = finite(telemetry?.navigationDistance);
    const tx = finite(telemetry?.x);
    const tz = finite(telemetry?.z);
    if (tx !== null && tz !== null) {
      lastX = tx;
      lastZ = tz;
    }
    if (route && nav !== null && nav > 0 && telemetry?.paused !== true && tx !== null && tz !== null) {
      if (!scaleFrom) {
        scaleFrom = { x: tx, z: tz, nav };
      } else {
        const moved = Math.hypot(tx - scaleFrom.x, tz - scaleFrom.z);
        if (moved >= MOVE_SAMPLE_M) {
          const ratio = (scaleFrom.nav - nav) / moved;
          if (ratio > 0.8 && ratio < SCALE_MAX) {
            if (fromSaved) {
              // 区域记忆只是冷启动的猜测，第一个本路线实测样本直接替换它。
              scale = ratio;
              fromSaved = false;
            } else {
              scale = scale ? scale * 0.7 + ratio * 0.3 : ratio;
            }
            skipSaved = false;
            saveCell(cellOf(tx, tz), scale);
          }
          scaleFrom = { x: tx, z: tz, nav };
        }
      }
    } else if (nav === null || nav <= 0) {
      scaleFrom = null;
    }
  }

  /**
   * 回退比例：实测 → 地图清单 scale → 区域记忆（同格上次实测）→ 默认 19（仅当宿主持有 api.map）→ null。
   */
  function scaleInfo() {
    if (Number.isFinite(scale) && scale > SCALE_MIN && scale < SCALE_MAX) {
      return { value: scale, source: 'scale' };
    }
    const map = mapNow();
    const mapScale = finite(Number(map?.data?.scale));
    if (mapScale !== null && mapScale > SCALE_MIN) return { value: mapScale, source: 'map' };
    if (lastX !== null && lastZ !== null && !skipSaved) {
      loadSaved();
      const cell = cellOf(lastX, lastZ);
      const saved = savedCells[cell];
      if (Number.isFinite(saved) && saved > SCALE_MIN && saved < SCALE_MAX) {
        fromSaved = true;
        if (savedLogged !== cell) {
          savedLogged = cell;
          log(`真实公里 区域记忆比例 ${saved}（区域 ${cell}）`);
        }
        return { value: saved, source: 'saved' };
      }
    }
    let available = !!map;
    if (!available) {
      try {
        available = !!hasMap();
      } catch {
        available = false;
      }
    }
    if (!available) return null;
    return { value: DEFAULT_SCALE, source: 'default' };
  }

  /**
   * 这一腿到下一站的真实米数。由 readTrip 调用（第二个参数）。
   * @param {any} state
   * @param {{stop: number, gameMetres: number, passed: boolean}} info
   */
  function metres(state, info) {
    sync(state);
    if (info.passed) {
      lastSource = 'passed';
      return 0;
    }
    const telemetry = state?.telemetry;
    const tx = finite(telemetry?.x);
    const tz = finite(telemetry?.z);
    const holdKey = holdKeyOf(state);
    if (track && tx !== null && tz !== null) {
      const point = pointOf(state?.route?.nodes?.[info.stop]?.position);
      if (point) {
        const at = track.locate(tx, tz);
        if (at !== null) {
          const stopAt = track.alongOf(point[0], point[1]);
          if (stopAt !== null) {
            lastSource = 'track';
            const value = Math.max(0, stopAt - at);
            heldTrack = { key: holdKey, value, at: now() };
            return value;
          }
        }
      }
    }
    // 宿主重算路线后 routeShown 常滞后一两帧：同一段里刚沿轨迹量到的距离先沿用，
    // 别瞬间退回 map 比例（实机 12-24 12:26:12：2414→2644 m(track) 突然变 376 m(map)，
    // 再回 1488 m(track)，高速时足以误触发 approaching）。
    if (heldTrack && heldTrack.key === holdKey && now() - heldTrack.at <= TRACK_HOLD_MS) {
      lastSource = 'track';
      return heldTrack.value;
    }
    const game = Math.max(0, finite(info.gameMetres) ?? 0);
    const info2 = scaleInfo();
    if (!info2) {
      lastSource = 'game';
      return game;
    }
    lastSource = info2.source;
    return Math.max(0, game / info2.value);
  }

  return {
    sync,
    metres,
    source: () => lastSource,
    trackLength: () => track?.length ?? null,
    scale: () => scaleInfo()?.value ?? null,
  };
}
