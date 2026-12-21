// @ts-check
/**
 * 幂等登记：确认插件目录完整，并把 id 加进 plugins.json。
 *
 * WestPlay 对 ui/plugins/ 只读不写（宿主加载器只有 fetch('/plugins/plugins.json')），
 * 所以插件文件不会被宿主更新删掉；真正会丢的是 plugins.json 里那一行。
 * 这个脚本替你把那一行补回去，重复运行无副作用。
 *
 * 用法：node tools/register.mjs [--plugins <插件根目录>]
 */

import { readFile, writeFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { findInstalledWestPlay } from './locate.mjs';

const ID = 'coachannouncer';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
/** 本脚本已随插件复制到 <WestPlay>/ui/plugins/coachannouncer/tools 时，直接认自己的位置。 */
const SELF_ROOT =
  path.basename(path.resolve(SCRIPT_DIR, '..')) === ID ? path.resolve(SCRIPT_DIR, '../..') : null;

/** @param {string} file */
async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const rootArg = argv.indexOf('--plugins');
  let root = rootArg >= 0 ? path.resolve(argv[rootArg + 1]) : SELF_ROOT;
  if (!root) {
    const installed = await findInstalledWestPlay();
    if (!installed) {
      console.error('没有自动找到 WestPlay 安装目录，请先安装 WestPlay，或用 --plugins "<WestPlay>\\ui\\plugins" 指定插件根目录。');
      process.exit(2);
    }
    root = path.join(installed.root, 'ui', 'plugins');
    console.log(`WestPlay 目录：${installed.root}（来源：${installed.origin}）`);
  }
  const dir = path.join(root, ID);

  if (!(await exists(dir))) {
    console.error(`插件目录不存在：${dir}`);
    console.error('先把 westplay-plugin/ 复制成该目录（main.js / plugin.json / audio / ui 等）。');
    process.exit(2);
  }

  for (const needed of ['main.js', 'plugin.json']) {
    if (!(await exists(path.join(dir, needed)))) {
      console.error(`插件目录不完整，缺 ${needed}：${dir}`);
      process.exit(2);
    }
  }

  const version = JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8')).version;
  const stationsDir = path.join(dir, 'audio', 'stations');
  const stations = (await exists(stationsDir))
    ? (await readdir(stationsDir)).filter((f) => f.endsWith('.ogg')).length
    : 0;
  console.log(`插件目录：${dir}`);
  console.log(`版本：${version} · 站名音频：${stations} 条`);

  const file = path.join(root, 'plugins.json');
  /** @type {string[]} */
  let list = [];
  if (await exists(file)) {
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      list = Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
    } catch {
      console.error(`${file} 不是合法 JSON，先手工修一下：${file}`);
      process.exit(3);
    }
  }

  if (list.includes(ID)) {
    console.log(`plugins.json 已包含 ${ID}，跳过：${JSON.stringify(list)}`);
    return;
  }

  const next = [...list, ID];
  await writeFile(file, `${JSON.stringify(next)}\n`, 'utf8');
  console.log(`已登记：${JSON.stringify(list)} → ${JSON.stringify(next)}`);
}

await main();
