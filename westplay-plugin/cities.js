// @ts-check
/**
 * 用**游戏坐标**查城市 slug。
 *
 * 为什么需要它：有的任务宿主不下发 `schedule.stages`，站名只能靠地图反查，
 * 而地图给的 `city` 是本地化中文（"希洪"），slugify 之后是空串，
 * 对不上 `audio/stations/gijon.ogg`——播报就只能哑着播"欢迎乘坐本班车"。
 *
 * `station-map-ets2-1.62.tsv` 里有"城市 slug + 游戏坐标"，与 `route.nodes[stop].position`
 * 同一套坐标（实测 gijon 站点与城市中心差 81 m）。所以坐标最近邻是最可靠的兜底：
 * 不依赖游戏语言，也不依赖地图 places 是否就绪。
 *
 * 只认基线地图（ets2-1.62）。换 ProMods 一类改坐标的地图时，距离会超出阈值 → 查不到，
 * 自动退回原来的"地图 places 中文名"路径，不会给出错误站名。
 */

import { CITIES, MAP } from './cities-data.js';

/**
 * @param {{maxMetres?: number}} [options]
 */
export function createCities(options = {}) {
  const limit = Number.isFinite(options.maxMetres) ? Number(options.maxMetres) : 5000;

  /**
   * 离 (x, z) 最近的城市。超出 `limit` 米就返回 null——宁可不报，也不报错城市。
   * @param {number} x
   * @param {number} z
   * @param {number} [maxMetres]
   * @returns {{slug: string, metres: number} | null}
   */
  function nearest(x, z, maxMetres = limit) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    let best = '';
    let bestD = maxMetres * maxMetres;
    for (const [slug, cx, cz] of CITIES) {
      const dx = cx - x;
      const dz = cz - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = slug;
      }
    }
    if (!best) return null;
    return { slug: best, metres: Math.round(Math.sqrt(bestD)) };
  }

  return { nearest, count: CITIES.length, map: MAP };
}
