// @ts-check
/**
 * 从基线站名坐标表生成 `cities-data.js`。
 *
 * 为什么要这张表：有些任务宿主不下发 `schedule.stages`（`schedule=null`、`job=null`），
 * 站名只能靠地图反查，而地图给的 `city` 是**本地化中文**（"希洪"），
 * slugify 之后是空串，对不上 `audio/stations/gijon.ogg`。
 *
 * 而 `station-map-ets2-1.62.tsv` 里正好有"城市 slug + 游戏坐标"，
 * 与 `route.nodes[stop].position` 是同一套坐标（实测 gijon 差 81 m）。
 * 于是坐标查表就成了零维护的正确解法：不用中英对照，也不用猜。
 *
 * 只用 `line` 类型（客运站 223 条）——`tourist` / `viewpoint` 是观景点，不是城市。
 *
 * 用法：node tools/build-cities.mjs [--tsv <文件>]
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_TSV = new URL('../../02-LocalAppData/CoachAnnouncer/station-map-ets2-1.62.tsv', import.meta.url);
const OUT = new URL('../cities-data.js', import.meta.url);

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--tsv');
  const tsv = at >= 0 ? path.resolve(argv[at + 1]) : DEFAULT_TSV;

  const text = await readFile(tsv, 'utf8');
  /** @type {Map<string, [string, number, number]>} */
  const map = new Map();
  let header = '';
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts[0] !== 'line') continue;
    const slug = parts[1];
    const x = Number(parts[2]);
    const z = Number(parts[3]);
    if (!slug || !Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (!map.has(slug)) map.set(slug, [slug, Math.round(x), Math.round(z)]);
  }
  const items = [...map.values()].sort((a, b) => a[0].localeCompare(b[0]));
  const version = path.basename(tsv instanceof URL ? fileURLToPath(tsv) : tsv).replace(/^station-map-/, '').replace(/\.tsv$/, '');
  if (!header) header = version;

  const body = items.map(([slug, x, z]) => `  ['${slug}', ${x}, ${z}],`).join('\n');
  const out = `// @ts-check
// 生成文件，不要手改。来源：station-map-${header}（只取 line 类型，${items.length} 条）。
// 重新生成：node tools/build-cities.mjs
export const MAP = '${header}';

/** @type {[string, number, number][]} slug, x, z（游戏坐标，与 route.nodes.position 同一套） */
export const CITIES = [
${body}
];
`;

  const previous = await readFile(OUT, 'utf8').catch(() => '');
  if (previous === out) {
    console.log(`未变化：${items.length} 条城市（${header}）`);
    return;
  }
  await writeFile(OUT, out, 'utf8');
  console.log(`已生成 ${items.length} 条城市 → ${path.relative(process.cwd(), OUT.pathname)}`);
}

await main();
