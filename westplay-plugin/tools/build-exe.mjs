// @ts-check
/**
 * 把安装/补丁脚本与插件运行时文件打包成单个 Windows exe（Node SEA，无需另装 Node）。
 *
 *   npm run build:exe
 *   → westplay-plugin/build/CoachAnnouncer-Setup.exe
 *
 * 产物行为：
 *   CoachAnnouncer-Setup.exe                 一键安装（自动定位 WestPlay、复制内嵌插件、登记 plugins.json、自动打百步补丁）
 *   CoachAnnouncer-Setup.exe --dry-run ...   只看计划
 *   CoachAnnouncer-Setup.exe patch [--dry|--restore|--target <file>]  百步补丁入口（等价 patch-baibu.cmd）
 *
 * 打包不联网：esbuild 打包脚本为单文件 CJS，Node 生成 SEA blob，
 * tools/sea-inject.mjs 把 blob 作为 PE 资源注入 node.exe 副本。
 */

import { build } from 'esbuild';
import { readFile, writeFile, readdir, rm, mkdir, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { buildSeaExecutable } from './sea-inject.mjs';
import { makeIconImages, buildIcoFile, renderIconPng } from './build-icon.mjs';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOLS_DIR, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const OUT_EXE = path.join(BUILD_DIR, 'CoachAnnouncer-Setup.exe');

const SKIP_DIRS = new Set(['.legacy-0.2.0', 'test', 'types', 'node_modules', 'build', '.git']);
const SKIP_FILES = new Set(['package.json', 'package-lock.json', 'jsconfig.json']);

/**
 * 收集要嵌入 exe 的插件文件（与安装复制范围一致，排除开发/构建目录）。
 * @param {string} dir
 * @param {string} [rel]
 * @returns {Promise<{key: string, abs: string}[]>}
 */
async function collectAssets(dir, rel = '') {
  /** @type {{key: string, abs: string}[]} */
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (!rel && SKIP_DIRS.has(entry.name)) continue;
    if (!rel && SKIP_FILES.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectAssets(abs, relPath)));
    } else if (entry.isFile()) {
      out.push({ key: relPath, abs });
    }
  }
  return out;
}

async function main() {
  await mkdir(BUILD_DIR, { recursive: true });
  // 清理上次构建的中间产物；不整目录删除，避免 exe 正被占用时无法清理整个 build/
  for (const stale of ['install.exe', 'install.cjs', 'sea-config.json', 'sea-prep.blob', 'icon.ico', 'icon.png']) {
    try {
      await rm(path.join(BUILD_DIR, stale), { force: true });
    } catch {
      /* 直接覆盖即可 */
    }
  }

  // 1) 打包脚本为单文件 CJS（SEA 入口要求 CJS）
  const bundleOut = path.join(BUILD_DIR, 'install.cjs');
  await build({
    entryPoints: [path.join(TOOLS_DIR, 'install.mjs')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: bundleOut,
    logLevel: 'warning',
  });

  // 2) 生成 SEA 配置与 blob（内嵌插件运行时文件）
  const assets = await collectAssets(ROOT);
  /** @type {Record<string, string>} */
  const assetMap = {};
  for (const item of assets) assetMap[item.key] = item.abs;
  const configPath = path.join(BUILD_DIR, 'sea-config.json');
  const blobPath = path.join(BUILD_DIR, 'sea-prep.blob');
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        main: path.relative(ROOT, bundleOut).split(path.sep).join('/'),
        output: path.relative(ROOT, blobPath).split(path.sep).join('/'),
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets: assetMap,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const gen = spawnSync(process.execPath, ['--experimental-sea-config', configPath], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (gen.status !== 0) throw new Error(`生成 SEA blob 失败（退出码 ${gen.status}）`);

  // 3) 生成插件图标（替换 node.exe 自带的 Node 图标），把 blob 注入 node.exe 副本
  const icons = makeIconImages();
  await writeFile(path.join(BUILD_DIR, 'icon.ico'), buildIcoFile(icons));
  await writeFile(path.join(BUILD_DIR, 'icon.png'), renderIconPng(256));
  const blob = await readFile(blobPath);
  const info = await buildSeaExecutable({ nodeExe: process.execPath, blob, outFile: OUT_EXE, icons });
  const exeSize = (await stat(OUT_EXE)).size;
  console.log(`✓ 已生成 ${path.relative(ROOT, OUT_EXE)}（${(exeSize / 1024 / 1024).toFixed(1)} MB，${assets.length} 个内嵌文件）`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
