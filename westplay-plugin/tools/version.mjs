// @ts-check
/**
 * 版本号单一来源：plugin.json 的 version 是唯一真值，version.js 由本脚本生成。
 *
 *   node tools/version.mjs           写入 version.js（同 --write）
 *   node tools/version.mjs --write   同上（发布前/改版本后运行）
 *   node tools/version.mjs --check   只校验 version.js 是否与 plugin.json 一致，
 *                                    不一致退出 1（npm test 与 CI 会先跑它）
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_JSON = path.join(DIR, 'plugin.json');
const VERSION_JS = path.join(DIR, 'version.js');
const check = process.argv.includes('--check');

/** @param {string} version */
function render(version) {
  return [
    '// 由 tools/version.mjs 从 plugin.json 生成，请勿手改；改版本走 npm run version:sync。',
    '// @ts-check',
    `export const VERSION = ${JSON.stringify(version)};`,
    '',
  ].join('\n');
}

const pkg = JSON.parse(await readFile(PLUGIN_JSON, 'utf8'));
const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`version.mjs 失败：plugin.json version 非法：${JSON.stringify(pkg.version)}`);
  process.exit(1);
}

const expected = render(version);
let current = '';
try {
  current = await readFile(VERSION_JS, 'utf8');
} catch {
  /* 还没有 version.js：check 会报不一致，写入模式会新建 */
}

// 行尾统一成 LF 再比较：Windows 检出可能把换行转成 CRLF，不能因此误报。
const normalize = (/** @type {string} */ text) => text.replace(/\r\n/g, '\n');
if (normalize(current) === expected) {
  console.log(`版本一致：${version}`);
  process.exit(0);
}
if (check) {
  console.error(`version.mjs 失败：version.js 与 plugin.json（${version}）不一致；请运行 npm run version:sync 更新`);
  process.exit(1);
}
await writeFile(VERSION_JS, expected, 'utf8');
console.log(`已写入 version.js：${version}`);
