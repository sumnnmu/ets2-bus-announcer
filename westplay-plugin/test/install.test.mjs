// 卸载脚本 / 安装器流程 / 定位脚本自测：全部在临时目录里进行，不碰真实 WestPlay 与注册表。
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildUninstallScript } from '../tools/uninstall-script.mjs';
import { PATCH_FILES } from '../tools/patch-lib.mjs';
import { findInstalledWestPlay, looksLikeWestPlay } from '../tools/locate.mjs';

const run = promisify(execFile);
const TOOLS = fileURLToPath(new URL('../tools/', import.meta.url));
const INSTALL = path.join(TOOLS, 'install.mjs');
const REGISTER = path.join(TOOLS, 'register.mjs');

/** @param {string} file */
async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

// ---- 1. 卸载脚本：还原全部被补丁改过的百步文件（清单来自 PATCH_FILES，不再手抄）----
{
  const script = buildUninstallScript({ pluginDir: 'C:\\WestPlay\\ui\\plugins\\coachannouncer', version: '1.0.0' });
  assert.ok(script.startsWith('\uFEFF'), '卸载脚本必须带 BOM，Windows PowerShell 5.1 才能正确解析中文');
  assert.equal(PATCH_FILES.length, 4, '补丁清单应覆盖语音 / HUD / 液晶仪表 / 车道视图四个文件');
  const rows = script.match(/@\{ File = '[^']+'; Marks = @\([^)]*\); Stamp = '[^']+' \}/g) ?? [];
  assert.equal(rows.length, PATCH_FILES.length, '卸载脚本必须为每个被补丁文件生成一条还原记录');
  for (const spec of PATCH_FILES) {
    const row = rows.find((line) => line.includes(`File = '${spec.file}'`));
    assert.ok(row, `卸载脚本缺少 ${spec.file}`);
    assert.ok(row.includes(`Stamp = '${spec.stampName}'`), `${spec.file} 的还原记录指纹文件名不对`);
    for (const mark of [spec.mark, ...spec.oldMarks]) {
      assert.ok(row.includes(`'${mark}'`), `${spec.file} 的还原记录缺少标记 ${mark}`);
    }
  }
  assert.ok(script.includes("$backup = \"$($target).ca-orig\""), '每个文件读各自的 .ca-orig 备份');
  assert.ok(script.includes('recorded.before'), '还原前必须校验备份指纹，避免降级百步');
  assert.ok(script.includes('Remove-Item -LiteralPath $stamp'), '还原后清理对应指纹文件');
  assert.ok(script.includes("Join-Path $baibuDir $item.Stamp"), '指纹文件按清单里的名字查找');
}

// ---- 2. 不允许再出现写死的开发机路径 ----
{
  for (const name of ['install.mjs', 'patch-lib.mjs', 'register.mjs', 'locate.mjs', 'uninstall-script.mjs']) {
    const text = await readFile(path.join(TOOLS, name), 'utf8');
    assert.ok(!/[A-Za-z]:[\\/]+rj[\\/]+WestPlay/i.test(text), `${name} 不应写死开发机路径`);
  }
}

// ---- 3. 定位：WESTPLAY_DIR 环境变量优先；register.mjs 不再退回写死路径 ----
{
  const root = await mkdtemp(path.join(tmpdir(), 'ca-locate-'));
  try {
    const pluginsRoot = path.join(root, 'ui', 'plugins');
    const pluginDir = path.join(pluginsRoot, 'coachannouncer');
    await mkdir(pluginDir, { recursive: true });
    await writeFile(path.join(root, 'westplay.exe'), '', 'utf8');
    await writeFile(path.join(pluginDir, 'main.js'), 'export default function activate() {}\n', 'utf8');
    await writeFile(path.join(pluginDir, 'plugin.json'), JSON.stringify({ id: 'coachannouncer', version: '0.0.1' }), 'utf8');
    await writeFile(path.join(pluginsRoot, 'plugins.json'), '[]\n', 'utf8');

    assert.equal(await looksLikeWestPlay(root), true, '带 ui 与 westplay.exe 的目录应被认成 WestPlay');
    const previous = process.env.WESTPLAY_DIR;
    process.env.WESTPLAY_DIR = root;
    try {
      const found = await findInstalledWestPlay();
      assert.deepEqual(found, { root, origin: '环境变量 WESTPLAY_DIR' }, '定位应优先采用 WESTPLAY_DIR');
    } finally {
      if (previous === undefined) delete process.env.WESTPLAY_DIR;
      else process.env.WESTPLAY_DIR = previous;
    }

    const env = { ...process.env, WESTPLAY_DIR: root };
    const reg = await run(process.execPath, [REGISTER], { env, cwd: TOOLS });
    assert.match(reg.stdout, /环境变量 WESTPLAY_DIR/, 'register.mjs 应通过共享定位找到 WestPlay');
    assert.deepEqual(JSON.parse(await readFile(path.join(pluginsRoot, 'plugins.json'), 'utf8')), ['coachannouncer']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// ---- 4. 安装器：复制 → 登记 → 再次覆盖升级（暂存目录整体替换，不留旧文件）----
{
  const root = await mkdtemp(path.join(tmpdir(), 'ca-install-'));
  try {
    const pluginsRoot = path.join(root, 'ui', 'plugins');
    await mkdir(pluginsRoot, { recursive: true });
    await writeFile(path.join(root, 'westplay.exe'), '', 'utf8');
    await writeFile(path.join(pluginsRoot, 'plugins.json'), '["baibu"]', 'utf8');
    // 隔离：LOCALAPPDATA 指向临时目录；PATH 清空让 reg.exe 找不到（不写这台机器的注册表）。
    const env = { ...process.env, LOCALAPPDATA: path.join(root, 'local'), PATH: '' };

    const first = await run(process.execPath, [INSTALL, '--dir', root], { env, cwd: TOOLS });
    assert.match(first.stdout, /已登记/, '首次安装应登记 plugins.json');
    const target = path.join(pluginsRoot, 'coachannouncer');
    assert.equal(await exists(path.join(target, 'main.js')), true, '插件入口应复制到位');
    assert.equal(await exists(path.join(target, 'audio', 'chime.ogg')), true, '语音素材应复制到位');
    assert.equal(await exists(path.join(target, 'test')), false, '开发测试目录不应复制');
    assert.equal(await exists(path.join(target, 'node_modules')), false, 'node_modules 不应复制');
    assert.deepEqual(JSON.parse(await readFile(path.join(pluginsRoot, 'plugins.json'), 'utf8')), ['baibu', 'coachannouncer']);
    assert.equal(await readFile(path.join(pluginsRoot, 'plugins.json.bak-coach'), 'utf8'), '["baibu"]', '首次改动前应备份 plugins.json');
    if (process.platform === 'win32') {
      assert.equal(await exists(path.join(root, 'local', 'CoachAnnouncer', 'Uninstall.ps1')), true, '卸载脚本应写到 LOCALAPPDATA');
    }

    // 自定义语音包目录：覆盖升级必须保留用户放进去的片段（整目录替换不能把它删掉）。
    assert.equal(await exists(path.join(target, 'custom', 'README.txt')), true, '首次安装应带上 custom/ 说明文件');
    await mkdir(path.join(target, 'custom', 'audio', 'parts'), { recursive: true });
    await writeFile(path.join(target, 'custom', 'audio', 'parts', 'next.after.ogg'), 'CUSTOM-AUDIO', 'utf8');

    // 模拟旧版本残留文件：覆盖升级后必须消失（旧目录被整体替换而不是合并）。
    await writeFile(path.join(target, 'stale-from-old-version.js'), '// old\n', 'utf8');
    const second = await run(process.execPath, [INSTALL, '--dir', root], { env, cwd: TOOLS });
    assert.match(second.stdout, /已覆盖更新/, '第二次安装应报告覆盖更新');
    assert.equal(await exists(path.join(target, 'stale-from-old-version.js')), false, '覆盖升级后旧文件不得残留');
    assert.equal(
      await readFile(path.join(target, 'custom', 'audio', 'parts', 'next.after.ogg'), 'utf8'),
      'CUSTOM-AUDIO',
      '覆盖升级必须保留用户自定义语音片段',
    );
    assert.equal(await exists(path.join(target, 'custom', 'README.txt')), true, '覆盖升级后 custom/ 说明文件仍在');
    assert.equal(await exists(path.join(target, 'main.js')), true, '覆盖升级后新文件应完整');
    const entries = await readdir(pluginsRoot);
    assert.deepEqual(
      entries.filter((name) => name.startsWith('.coachannouncer.')),
      [],
      '暂存/退役目录不应残留',
    );
    assert.deepEqual(JSON.parse(await readFile(path.join(pluginsRoot, 'plugins.json'), 'utf8')), ['baibu', 'coachannouncer'], '重复安装不重复登记');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

console.log('install.test.mjs 全部通过');
