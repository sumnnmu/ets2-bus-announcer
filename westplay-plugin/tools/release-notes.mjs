// @ts-check
/**
 * 生成 GitHub Release 正文：固定安装说明 + CHANGELOG.md 中当前版本的更新内容。
 *
 *   node westplay-plugin/tools/release-notes.mjs [--version x.y.z] [--out release-notes.md]
 *
 * 不传 --version 时读取 westplay-plugin/plugin.json 的 version；不传 --out 时输出到 stdout。
 * 发版前在 CHANGELOG.md 顶部加一节 `## x.y.z` 即可。
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const plugin = JSON.parse(await readFile(path.join(ROOT, 'westplay-plugin', 'plugin.json'), 'utf8'));
const argv = process.argv.slice(2);
const valueOf = (flag) => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : null;
};
const version = String(valueOf('--version') ?? plugin.version ?? '').trim();
const outFile = valueOf('--out');

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`release-notes.mjs 失败：版本号非法：${JSON.stringify(version)}`);
  process.exit(1);
}

const changelog = await readFile(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const lines = changelog.replace(/\r\n/g, '\n').split('\n');
const start = lines.findIndex((line) => new RegExp(`^##\\s+v?${version.replace(/\./g, '\\.')}\\s*$`).test(line));
if (start < 0) {
  console.error(`release-notes.mjs 失败：CHANGELOG.md 里没有 ${version} 的条目（需要一行 "## ${version}"）`);
  process.exit(1);
}
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^##\s+/.test(lines[i])) {
    end = i;
    break;
  }
}
const changes = lines
  .slice(start + 1, end)
  .join('\n')
  .trim();

const setupExe = `CoachAnnouncer-Setup-v${version}.exe`;
const body = `WestPlay 车机插件「客运报站」v${version}。

## 本版更新

${changes || '- 维护更新。'}

## 安装

1. 从 Releases 下载 **\`${setupExe}\`**（单个 exe 即可，无需解压、无需 zip、无需 Node.js）；
2. **彻底退出 WestPlay（包括托盘进程）**；
3. 双击 \`${setupExe}\`：
   - 弹出图形安装界面：显示 WestPlay 目录与版本、游戏运行状态、百步地图状态，可点「更改」更换目录；
   - 单文件已内嵌插件全部运行时文件（JS、音频、样式）与安装/补丁逻辑，**不需要源码目录，也不需要另装 Node.js**；
   - 点「安装」后自动复制插件、登记 \`plugins.json\`；检测到百步地图时自动打可回滚的语音协作补丁；
   - 没装百步地图也能独立使用；
4. 重新启动 WestPlay，主屏出现「客运报站」，右上角构建号为 \`${version}\`。

自动找不到 WestPlay 时：

\`\`\`powershell
.\\${setupExe} --dir "<WestPlay 安装目录>"
\`\`\`

## 与百步地图协作（可选）

- 已安装百步地图：安装器会自动打「语音协作」补丁；已打过则跳过。百步升级覆盖补丁后可重跑：

  \`\`\`powershell
  .\\${setupExe} patch
  .\\${setupExe} patch --dry
  .\\${setupExe} patch --restore
  \`\`\`

- 没有安装百步地图：无需任何补丁，报站、真实米数与站名兜底照常工作。

## 环境要求

- Windows 10/11 x64
- 已安装 WestPlay CN Vision 3.1.0 或更新版本（ETS2 1.62 / Coaches DLC）
- 百步地图可选，不强制

## 从源码运行 / 校验

\`\`\`bash
cd westplay-plugin
npm install
npm run typecheck
npm test
npm run build:exe
\`\`\`

## 卸载

安装后可在 Windows「设置 → 应用 → 安装的应用」找到「客运报站」直接卸载：会自动还原百步地图语音协作补丁、从 \`plugins.json\` 移除登记并删除插件目录。

手动卸载（例如卸载项已被清理）：先用 \`${setupExe} patch --restore\` 还原百步（如装过补丁），再删除
\`<WestPlay 安装目录>\\ui\\plugins\\coachannouncer\`，并从 \`plugins.json\` 中移除 \`coachannouncer\`。
`;

if (outFile) {
  const target = path.resolve(process.cwd(), outFile);
  await writeFile(target, body, 'utf8');
  console.log(`已生成发布说明：${target}`);
} else {
  process.stdout.write(body);
}
