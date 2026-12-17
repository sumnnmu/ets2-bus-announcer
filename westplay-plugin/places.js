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
 *   fetch?: (...args: any[]) => Promise<any>,
 *   storage?: {get?: (key: string, fallback?: any) => any, set?: (key: string, value: any) => void},
 *   retryMs?: number,
 * }} [options]
 */
export function createPlaceNames(api, options = {}) {
  const log = options.log ?? (() => {});
  const fetchFn = options.fetch ?? ((...args) => fetch(...args));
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
