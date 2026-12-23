// @ts-check
/**
 * 地图地名兜底。
 *
 * 有些任务宿主不下发 `schedule.stages`（没有站名表），`job` 也是 null，
 * 于是 `trip.slug` 为空、报站只能播"欢迎乘坐本班车……"而没有目的地名。
 *
 * 但地图数据里有：`api.map.current().data.places` 是一个 JSON 地址，每条 place 带
 *   `at`（经纬度）和 `city`（所属城市）。
 * 用终点节点坐标（`state.route.nodes[stop].position`，游戏坐标）找最近的 place，
 * 取它的 `city`，再 slugify 成音频文件名（`A Coruña` → `a_coruna`）。
 *
 * 限制：`api.map.current()` 只有宿主地图页被打开过才有值（`Vo.current() => Po?.() ?? null`）。
 * 所以拉到的列表同时存进 `api.storage`，下次启动即使没开过地图页也能直接用；
 * 等地图页再次打开、拿到新的 places 地址时再刷新。
 *
 * 这是兜底，不是主路：主路永远是 `schedule.stages[].targetName`。
 */

import { slugify } from './trip.js';

const STORAGE_KEY = 'placeNames';

/**
 * 只允许加载同源的 places 列表，防止宿主地图数据里的异常绝对地址把请求带出站外：
 *   - 相对路径（不含协议、不以 // 或 \\ 开头、无控制字符）放行；
 *   - 带协议/协议相对的地址必须解析后与当前页面同源，且不能是 javascript:/data:/blob:/file:；
 *   - 没有 base（如 Node 环境）时只放行相对路径。
 * @param {unknown} raw
 * @param {string} [base]
 * @returns {string}
 */
export function safePlacesUrl(raw, base) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  if (/[\u0000-\u001f\u007f]/.test(text)) return '';
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
  const protocolRelative = /^[\\/]{2}/.test(text);
  if (!hasScheme && !protocolRelative) return text;
  const href = base ?? (typeof globalThis.location?.href === 'string' ? globalThis.location.href : '');
  if (!href) return '';
  try {
    const from = new URL(href);
    const to = new URL(text, from);
    if (from.origin === 'null' || to.origin !== from.origin) return '';
    if (['javascript:', 'data:', 'blob:', 'file:', 'vbscript:'].includes(to.protocol)) return '';
    return to.href;
  } catch {
    return '';
  }
}

/**
 * @param {{map?: any}} api
 * @param {{
 *   log?: (message: string) => void,
 *   fetch?: (url: string) => Promise<any>,
 *   storage?: {get?: (key: string, fallback?: any) => any, set?: (key: string, value: any) => void},
 *   retryMs?: number,
 * }} [options]
 */
export function createPlaceNames(api, options = {}) {
  const log = options.log ?? (() => {});
  /** @type {(url: string) => Promise<any>} */
  const fetchFn = options.fetch ?? ((url) => fetch(url));
  const storage = options.storage;
  /** 拉取失败后的重试间隔：避免每 250 ms tick 都发一次失败请求。 */
  const retryMs = Number.isFinite(Number(options.retryMs)) ? Math.max(0, Number(options.retryMs)) : 5000;

  /** @type {{url: string, list: {x: number, z: number, city: string}[] | null}} */
  let cache = { url: '', list: null };
  let loadedFromStorage = false;
  let failedUrl = '';
  let retryAt = 0;

  /** 上次存进 storage 的列表：紧凑格式 [x, z, city]。 */
  function loadSaved() {
    if (loadedFromStorage) return;
    loadedFromStorage = true;
    try {
      const saved = storage?.get?.(STORAGE_KEY, null);
      if (!saved || !Array.isArray(saved.items) || saved.items.length === 0) return;
      /** @type {{x: number, z: number, city: string}[]} */
      const list = [];
      for (const item of saved.items) {
        if (!Array.isArray(item) || item.length < 3) continue;
        const x = Number(item[0]);
        const z = Number(item[1]);
        const city = String(item[2] ?? '');
        if (Number.isFinite(x) && Number.isFinite(z) && city) list.push({ x, z, city });
      }
      if (list.length === 0) return;
      cache = { url: typeof saved.url === 'string' ? saved.url : '', list };
      log(`地图地名 读缓存 ${list.length} 处`);
    } catch {
      /* storage 坏了就当没有缓存 */
    }
  }

  /**
   * @param {string} url
   * @param {{x: number, z: number, city: string}[]} list
   */
  function save(url, list) {
    try {
      storage?.set?.(STORAGE_KEY, {
        url,
        items: list.map((entry) => [Math.round(entry.x * 10) / 10, Math.round(entry.z * 10) / 10, entry.city]),
      });
    } catch {
      /* 存不下就下次重新拉 */
    }
  }

  /** @returns {string} */
  function placesUrl() {
    try {
      const data = api.map?.current?.()?.data;
      // 只接受同源地址：跨源绝对地址/可疑协议直接丢弃，绝不发请求。
      return safePlacesUrl(typeof data?.places === 'string' ? data.places : '');
    } catch {
      return '';
    }
  }

  function ensure() {
    loadSaved();
    const url = placesUrl();
    if (!url || url === cache.url) return;
    // 上次同一地址失败过：等重试间隔到了再试，别每 250 ms 打一次失败请求。
    if (url === failedUrl && Date.now() < retryAt) return;
    cache = { url, list: cache.list };
    /** @param {string} reason */
    const failed = (reason) => {
      // 失败时清掉 url 占位，同时保留旧缓存列表（有旧数据仍可用），后续 warm 会重试。
      if (cache.url === url) cache = { url: '', list: cache.list };
      failedUrl = url;
      retryAt = Date.now() + retryMs;
      log(`地图地名 载入失败（${reason}），${Math.max(1, Math.round(retryMs / 1000))}s 后重试`);
    };
    Promise.resolve()
      .then(() => fetchFn(url))
      .then((response) => {
        if (!response || !response.ok) throw new Error(`HTTP ${response?.status ?? '?'}`);
        return response.json();
      })
      .then((data) => {
        if (cache.url !== url) return;
        /** @type {{x: number, z: number, city: string}[]} */
        const out = [];
        for (const place of Array.isArray(data) ? data : []) {
          if (!place || !Array.isArray(place.at) || !place.city) continue;
          let x = NaN;
          let z = NaN;
          try {
            [x, z] = api.map.fromLngLat(place.at[0], place.at[1]);
          } catch {
            continue;
          }
          if (Number.isFinite(x) && Number.isFinite(z)) out.push({ x, z, city: place.city });
        }
        if (out.length === 0) {
          failed('空数据');
          return;
        }
        cache.list = out;
        failedUrl = '';
        retryAt = 0;
        log(`地图地名 已载入 ${out.length} 处`);
        save(url, out);
      })
      .catch((error) => {
        if (cache.url === url) failed(error instanceof Error ? error.message : String(error));
      });
  }

  /**
   * 离 (x, z) 最近的 place 所属城市；找不到返回空串。
   * @param {number} x
   * @param {number} z
   * @param {number} [maxMetres]
   */
  function nearestCity(x, z, maxMetres = 800) {
    ensure();
    const list = cache.list;
    if (!list || list.length === 0) return '';
    let best = '';
    let bestD = maxMetres * maxMetres;
    for (const entry of list) {
      const dx = entry.x - x;
      const dz = entry.z - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = entry.city;
      }
    }
    return best;
  }

  return {
    /** 主动预热：地图数据还没就绪时每次调用都会重试，就绪后只拉一次。 */
    warm: ensure,
    nearestCity,
    get ready() {
      return Array.isArray(cache.list) && cache.list.length > 0;
    },
    get count() {
      return Array.isArray(cache.list) ? cache.list.length : 0;
    },
  };
}

/**
 * 站名兜底（坐标表 + 地图反查）。宿主没下发 `schedule.stages`（trip.slug 为空）时，
 * 用终点节点坐标查最近城市：
 *   1. 坐标表（cities.js）：得到音频 slug（gijon），与游戏坐标同源，不看游戏语言；
 *   2. 地图 places（placeNames）：只用来补给人看的中文名（希洪）；英文游戏时也能当 slug 来源。
 * 命中结果写回 trip.slug / trip.name / trip.nameSource。
 *
 * 同一终点（routeId + routeKey + stopNode）只查一次；routeKey 必须进键，
 * 否则 routeId 为空时会把上一单/上一段的查名结果错用到新行程的同站号节点上。
 *
 * @param {{
 *   cities: ReturnType<typeof import('./cities.js').createCities>,
 *   placeNames: ReturnType<typeof createPlaceNames>,
 *   log?: (message: string) => void,
 * }} deps
 */
export function createStopFallback({ cities, placeNames, log = () => {} }) {
  /** 坐标查名只做一次：同一个终点不重复扫。 */
  let placeKey = '';
  /** @type {{slug: string, name: string, metres: number | null} | null} */
  let placeHit = null;
  /** 查过且确定没得查了（城市表命中，或地图数据已就绪），避免每 tick 白扫。 */
  let placeTried = false;
  /** 整条线路终点（欢迎语目的地）的兜底缓存：按路线指纹换键。 */
  let destKey = '';
  /** @type {{slug: string, name: string} | null} */
  let destHit = null;
  let destTried = false;
  /** 途经站兜底缓存：按路线指纹换键，结果数组（含节点序）。 */
  let viaKey = '';
  /** @type {{slug: string, name: string, stopNode: number | null, source: string}[] | null} */
  let viaHit = null;
  let viaTried = false;
  let viaLogged = '';

  /**
   * 给 trip.destSlug 补名：宿主没下发 schedule.stages 时，整条线路的终点取路线末端节点坐标。
   * 实机 12-22 19:28：3 段班次（特雷勒堡→哥本哈根→欧登塞→不莱梅）schedule 为空，
   * 欢迎语只能看到首站节点（哥本哈根），必须用路线末端的坐标反查最终目的地（不莱梅）。
   * @param {any} state
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function applyDestination(state, trip) {
    if (trip.destSlug) return;
    const nodes = state?.route?.nodes;
    const pos = Array.isArray(nodes) && nodes.length > 0 ? nodes[nodes.length - 1]?.position : null;
    if (!Array.isArray(pos) || pos.length < 2) return;
    const key = `${trip.routeId}|${trip.routeKey ?? ''}`;
    if (key !== destKey) {
      destKey = key;
      destHit = null;
      destTried = false;
    }
    if (!destHit && !destTried) {
      const px = Number(pos[0]);
      const pz = Number(pos.length >= 3 ? pos[2] : pos[1]);
      if (Number.isFinite(px) && Number.isFinite(pz)) {
        const city = cities.nearest(px, pz);
        const shown = placeNames.nearestCity(px, pz, 3000);
        const slug = city?.slug || slugify(shown);
        if (slug || shown) {
          destHit = { slug: slug || '', name: shown || '' };
          log(
            `终点兜底 城市=${slug || '(无)'} 显示=${shown || '-'} 距=${city ? `${city.metres}m` : '-'}（坐标表 ${cities.map} / ${
              cities.count
            } 城）`,
          );
        }
        if (city || placeNames.ready) destTried = true;
      }
    }
    if (destHit) {
      if (destHit.slug) trip.destSlug = destHit.slug;
      if (destHit.name) trip.destName = destHit.name;
      trip.destSource = 'map';
    }
  }

  /**
   * 给 trip.via 的中间节点补名（宿主没下发 schedule.stages 时）：
   * 用 route.coachStops 里各中间站节点的坐标查城市，顺序按行车方向；
   * 查不到名字、与终点同名或重复的站剔除（欢迎语"途经 A、B"只说确定的站）。
   * @param {any} state
   * @param {NonNullable<ReturnType<import('./trip.js').readTrip>>} trip
   */
  function applyVia(state, trip) {
    if (!Array.isArray(trip.via) || trip.via.length === 0) {
      trip.via = [];
      return;
    }
    const hasRaw = trip.via.some((entry) => entry && entry.source === 'none' && !entry.slug);
    /** @type {{slug: string, name: string, stopNode: number | null, source: string}[]} */
    let resolved = trip.via;
    if (hasRaw) {
      const key = `${trip.routeId}|${trip.routeKey ?? ''}`;
      if (key !== viaKey) {
        viaKey = key;
        viaHit = null;
        viaTried = false;
        viaLogged = '';
      }
      if (!viaHit && !viaTried) {
        const nodes = state?.route?.nodes;
        /** @type {{slug: string, name: string, stopNode: number | null, source: string}[]} */
        const out = [];
        let settled = true;
        let mapped = false;
        for (const entry of trip.via) {
          if (!entry) continue;
          if (entry.source !== 'none' && entry.slug) {
            out.push(entry);
            continue;
          }
          const pos = Array.isArray(nodes) && typeof entry.stopNode === 'number' ? nodes[entry.stopNode]?.position : null;
          if (!Array.isArray(pos) || pos.length < 2) continue;
          const px = Number(pos[0]);
          const pz = Number(pos.length >= 3 ? pos[2] : pos[1]);
          if (!Number.isFinite(px) || !Number.isFinite(pz)) continue;
          const city = cities.nearest(px, pz);
          const shown = placeNames.nearestCity(px, pz, 3000);
          const slug = city?.slug || slugify(shown);
          if (slug) {
            mapped = true;
            out.push({ slug, name: shown || slug, stopNode: entry.stopNode, source: 'map' });
          } else if (!city && !placeNames.ready) {
            settled = false;
          }
        }
        if (settled) {
          viaHit = out;
          viaTried = true;
          if (mapped) {
            const text = out.map((entry) => `${entry.name}(${entry.slug})`).join('、');
            if (text !== viaLogged) {
              viaLogged = text;
              log(`途经兜底 站=${text}`);
            }
          }
        }
        resolved = out;
      } else {
        resolved = viaHit || trip.via;
      }
    }
    /** @type {Set<string>} */
    const seen = new Set();
    trip.via = resolved.filter((entry) => {
      if (!entry || !entry.slug || !/^[a-z0-9_-]+$/.test(entry.slug)) return false;
      if (trip.destSlug && entry.slug === trip.destSlug) return false;
      if (seen.has(entry.slug)) return false;
      seen.add(entry.slug);
      return true;
    });
  }

  /**
   * @param {any} state
   * @param {ReturnType<typeof import('./trip.js').readTrip>} trip
   */
  return function apply(state, trip) {
    if (!trip) return;
    if (!trip.slug) {
      const pos = state?.route?.nodes?.[trip.stopNode]?.position;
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
            log(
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
    applyDestination(state, trip);
    applyVia(state, trip);
  };
}
