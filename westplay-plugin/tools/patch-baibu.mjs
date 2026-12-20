// @ts-check
/**
 * 百步地图协作补丁 CLI（开发/测试入口）：
 *   - 语音协作（westplay-lane-voice.js）
 *   - 真实公里数 HUD（entry.js）与液晶仪表行程（baibu-cluster.js）
 * 实际逻辑在 patch-lib.mjs：安装器 exe 与脚本共用同一份实现。
 *
 * 用法：
 *   node patch-baibu.mjs --dry           只看会不会命中，不写文件
 *   node patch-baibu.mjs                 打补丁
 *   node patch-baibu.mjs --restore       还原
 *   node patch-baibu.mjs --target <file> 指定文件（测试用；同目录下的另一个协作目标会一起处理）
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runPatch } from './patch-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

runPatch(process.argv.slice(2), { baseDir: HERE })
  .then((code) => {
    if (code) process.exit(code);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
