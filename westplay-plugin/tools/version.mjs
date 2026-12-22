// @ts-check
/**
 * 版本号单一来源：plugin.json 的 version 是唯一真值，version.js 由本脚本生成。
 *
 *   node tools/version.mjs           写入 version.js 并同步文档里的版本号（同 --write）
 *   node tools/version.mjs --write   同上（发布前/改版本后运行）
 *   node tools/version.mjs --check   只校验 version.js 与文档里的版本号是否与 plugin.json 一致，
 *                                    不一致退出 1（npm test 与 CI 会先跑它）
 *
 * 文档同步范围（不碰历史版本记录）：
 *   - 根 README.md：`CoachAnnouncer-Setup-v<版本>.exe`、`（v<版本>）`
 *   - 本目录 README.md：标题里的版本号、`CoachAnnouncer-Setup-v<版本>.exe`、构建号说明里的版本号
 * CHANGELOG 的各版本条目是历史记录，不在此列。
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_JSON = path.join(DIR, 'plugin.json');
const VERSION_JS = path.join(DIR, 'version.js');
const check = process.argv.includes('--check');

const SEMVER = '\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?';

/** @param {string} version */
function render(version) {
  return [
    '// 由 tools/version.mjs 从 plugin.json 生成，请勿手改；改版本走 npm run version:sync。',
    '// @ts-check',
    `export const VERSION = ${JSON.stringify(version)};`,
    '',
  ].join('\n');
}

/**
 * 文档里需要跟着版本号走的位置。每条规则是 [正则, 用版本号生成新文本]；
 * 正则必须只命中当前版本号的位置，不能放宽到历史版本描述。
 * @param {string} version
 */
function docTargets(version) {
  const exe = `CoachAnnouncer-Setup-v${version}.exe`;
  return [
    {
      name: '../README.md',
      file: path.join(DIR, '..', 'README.md'),
      rules: [
        [new RegExp(`（v${SEMVER}）`, 'g'), () => `（v${version}）`],
        [new RegExp(`CoachAnnouncer-Setup-v${SEMVER}\\.exe`, 'g'), () => exe],
      ],
    },
    {
      name: 'README.md',
      file: path.join(DIR, 'README.md'),
      rules: [
        [new RegExp(`^(# 客运报站 · WestPlay 车机插件 )${SEMVER}$`, 'm'), (_m, head) => `${head}${version}`],
        [new RegExp(`CoachAnnouncer-Setup-v${SEMVER}\\.exe`, 'g'), () => exe],
        [
          new RegExp(`(构建号是不是最新的（\`)${SEMVER}(\`）)`),
          (_m, head, tail) => `${head}${version}${tail}`,
        ],
      ],
    },
  ];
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
const versionJsOk = normalize(current) === expected;

/** 检查/同步文档，返回被改动（或需要改动）的文件名列表。 @param {boolean} write */
async function syncDocs(write) {
  /** @type {string[]} */
  const changed = [];
  for (const target of docTargets(version)) {
    let raw = '';
    try {
      raw = await readFile(target.file, 'utf8');
    } catch {
      continue;
    }
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const text = raw.replace(/\r\n/g, '\n');
    let next = text;
    for (const [pattern, replace] of target.rules) next = next.replace(pattern, /** @type {any} */ (replace));
    if (next === text) continue;
    changed.push(target.name);
    if (write) {
      await writeFile(target.file, eol === '\r\n' ? next.replace(/\n/g, '\r\n') : next, 'utf8');
    }
  }
  return changed;
}

if (check) {
  const stale = await syncDocs(false);
  if (!versionJsOk) {
    console.error(`version.mjs 失败：version.js 与 plugin.json（${version}）不一致；请运行 npm run version:sync 更新`);
  }
  if (stale.length > 0) {
    console.error(`version.mjs 失败：文档里的版本号与 plugin.json（${version}）不一致：${stale.join('、')}；请运行 npm run version:sync 更新`);
  }
  if (!versionJsOk || stale.length > 0) process.exit(1);
  console.log(`版本一致：${version}`);
  process.exit(0);
}

if (versionJsOk) {
  console.log(`version.js 已是最新：${version}`);
} else {
  await writeFile(VERSION_JS, expected, 'utf8');
  console.log(`已写入 version.js：${version}`);
}
const synced = await syncDocs(true);
if (synced.length > 0) console.log(`已同步文档版本号：${synced.join('、')}`);
