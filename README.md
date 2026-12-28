# 欧卡2客运报站（CoachAnnouncer）

欧洲卡车模拟 2（ETS2）客运任务的报站工具。当前主线是 **WestPlay 车机插件「客运报站」**（v1.8.18）：
不修改游戏文件，在 WestPlay 车机上显示下一站、剩余距离和班次进度，并在合适的时机语音报站；可与百步地图协作，没装百步也能独立运行。

适配基准：**WestPlay CN Vision 3.1.2**（Windows x64，ETS2 1.62 / Coaches DLC）。WestPlay 本体请从 [LucianLuu/WestPlay-CN-Vision](https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest) 下载。

- 下载：[Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases)
- 官网：[ets2.sjpacc.xyz](https://ets2.sjpacc.xyz/)（国内直连下载、不用梯子，含报站试听与问题反馈）
- 插件详细说明：[westplay-plugin/README.md](westplay-plugin/README.md)

## 界面预览

车机界面预览（由插件真实 UI 渲染，示例数据）：

<p>
  <img src="docs/screenshots/main.png" width="49%" alt="主界面：下一站法鲁，剩余 5.6 km，班次进度第 2 / 5 段" />
  <img src="docs/screenshots/arriving.png" width="49%" alt="即将到达终点：奥良，剩余 260 m，标题行与距离数字转绿" />
</p>
<p>
  <img src="docs/screenshots/paused.png" width="49%" alt="游戏暂停：标题行转琥珀色" />
  <img src="docs/screenshots/idle.png" width="49%" alt="待命状态：未在客运任务中，三格统计显示 —" />
</p>

<img src="docs/screenshots/settings.png" width="72%" alt="设置面板：宽屏两栏，音量、与百步语音协作方式、提前距离、五类播报开关、新单欢迎语、真实米数，状态默认折叠" />

- **主界面**：顶部「客运报站 1.8.18」与「自动播报 / 设置」；中间下一站大字、真实剩余距离、路线进度条与三格统计（当前速度 / 本段 / 语音协作），卡片与按钮配线条图标；底部「暂停播报 / 试听这一段 / 提示音 / 距离：真实」。进入提前距离后标题行变绿带呼吸圆点、距离数字转绿；游戏暂停时标题行转琥珀；待命时统计显示「—」。
- **设置面板**：宽屏（≥1000px）两栏布局，左栏声音与播报、右栏显示与「状态 · 排错用」；「状态 · 排错用」默认折叠，点开才看诊断，顶部吸顶「完成」。

## 功能

- **主屏应用**：下一站、剩余距离（真实公里数）、路线进度（绿条跟随本腿剩余距离前进，当前位置白点落在进度最前端）、当前速度、本段信息，可调设置和试听
- **自动播报**：下一站、即将到站、中途到站、终点站；欢迎语可选。按车速决定提前量，到站需停稳才报，过期不补播。五类播报可在设置页分别开关
- **与百步地图协作**：共用同一条路线与站表；打了可选补丁后双方通过共享信号互相让路（导航指令优先），百步报路口时报站自动避让；百步导航 HUD 的剩余距离 / 剩余时间也改用真实公里数。百步升级覆盖补丁后，主屏会提示重跑补丁
- **独立可用**：没有安装百步地图时不依赖它，站名/路线/语音照常工作
- **设置页诊断**：宽屏两栏，「状态 · 排错用」默认折叠，点开汇总百步协作状态、距离来源、当前换算比例、最近播报与让路原因，排错不用翻日志
- **自定义语音包**：插件目录 `custom/audio/` 下放同名 `.ogg` 即可覆盖内置片段，覆盖升级时保留
- **可回滚**：补丁先备份百步原文件，随时 `--restore` 还原，不改百步既有逻辑

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `westplay-plugin/` | **当前主线**：WestPlay 车机插件（v1.8.18），含源码、`audio/` 语音素材、`ui/` 界面、`tools/` 脚本、测试 |
| `CoachAnnouncer-Setup-v1.8.18.exe`（Release 包内） | 单文件安装器（Node SEA，内嵌插件文件与图形安装界面；免 Node.js，安装与 `patch` 子命令一体） |
| `install.cmd` | 脚本版一键安装（需要 Node.js）：定位 WestPlay、复制插件、登记 `plugins.json`、检测到百步时自动打协作补丁 |
| `patch-baibu.cmd` | 给百步地图打/还原协作补丁（语音协作 + 真实公里数 HUD）；同目录有 `CoachAnnouncer-Setup-v1.8.18.exe` 时自动转交 `CoachAnnouncer-Setup-v1.8.18.exe patch` |
| `docs/screenshots/` | README 展示用界面截图（主界面、即将到站、设置面板、游戏暂停、待命） |
| `source/CoachAnnouncer/` | 旧版 0.7.3 游戏内 C++ 插件源码（SPF 框架，存档） |
| `INSTALL-ZH.txt`、`Uninstall-CoachAnnouncer.cmd` | 旧版 0.7.3 的安装/卸载说明 |
| `PLAN-*.md` | 插件重构规划与设计记录 |

Release 资产只提供单文件安装器 `CoachAnnouncer-Setup-v1.8.18.exe`：已内嵌当前 WestPlay 插件及其安装/补丁逻辑，不含旧版 C++ 源码；源码可在 GitHub 页面下载 zip / tar.gz。

## 安装（WestPlay 插件）

需要：已安装 [WestPlay CN Vision](https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest) 3.1.0 或更新版本（车机）、Windows 10/11 x64。使用 `CoachAnnouncer-Setup-v1.8.18.exe` 时不需要 Node.js；从源码目录用 `install.cmd` 安装时需要 [Node.js](https://nodejs.org/)。

1. 从 [Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases) 下载 **`CoachAnnouncer-Setup-v1.8.18.exe`**（单个 exe，无需解压、无需 zip、无需 Node.js）。
2. **双击 `CoachAnnouncer-Setup-v1.8.18.exe`**（单文件，已内嵌插件全部运行时文件与安装/补丁逻辑，不需要源码目录、不需要解压、不需要另装 Node.js）。双击后弹出深色车机风格的图形安装界面，卡片里显示 WestPlay 目录与版本、游戏运行状态和百步地图状态（找不到 WestPlay 时点「更改」选择目录），流程用站点线路图展示，点「安装」后自动：
   - 定位 WestPlay 安装目录（`--dir` / 环境变量 `WESTPLAY_DIR` / 注册表 / 常见路径）；
   - 把内嵌插件复制到 `<WestPlay 安装目录>\ui\plugins\coachannouncer`（覆盖升级）；
   - 把 `coachannouncer` 登记进 `plugins.json`（幂等，首次改动前备份为 `plugins.json.bak-coach`）；
   - 检测到已安装百步地图时自动打协作补丁（语音协作 + 真实公里数 HUD，已有备份与指纹，可随时还原）；
   - 找不到百步地图则跳过补丁，报站照常独立工作。

   图形界面上会逐步显示安装进度与结果，失败时给出原因并可重试或返回。命令行参数与脚本版相同（带参数运行时仍是命令行流程，不弹图形界面）：

   ```powershell
   .\CoachAnnouncer-Setup-v1.8.18.exe --dir "<WestPlay 安装目录>"
   .\CoachAnnouncer-Setup-v1.8.18.exe --dry-run     # 只显示将做什么，不写任何文件
   .\CoachAnnouncer-Setup-v1.8.18.exe --no-baibu    # 跳过百步补丁
   .\CoachAnnouncer-Setup-v1.8.18.exe --plugins "<WestPlay 安装目录>\ui\plugins"
   ```

   也可以继续用 `install.cmd`（需要 Node.js，从 `westplay-plugin/` 源码目录复制）；自动定位不到 WestPlay 时同样用 `--dir` 指定目录。
3. **彻底退出 `westplay.exe`（包括托盘）再重新启动**，主屏确认出现「客运报站」。安装器同时会在 Windows「设置 → 应用 → 安装的应用」登记「客运报站」，之后可直接从系统设置卸载。

之后百步地图升级覆盖了补丁时，重跑补丁即可（`CoachAnnouncer-Setup-v1.8.18.exe patch` 不需要 Node.js，等价于 `patch-baibu.cmd`）：

```powershell
.\CoachAnnouncer-Setup-v1.8.18.exe patch                    # 打补丁（幂等）
.\CoachAnnouncer-Setup-v1.8.18.exe patch --dry              # 只检查能否命中，不写文件
.\CoachAnnouncer-Setup-v1.8.18.exe patch --restore          # 还原百步原文件
.\CoachAnnouncer-Setup-v1.8.18.exe patch --target "<WestPlay 安装目录>\ui\plugins\baibu\westplay-lane-voice.js"
```

`patch-baibu.cmd` 在同目录存在 `CoachAnnouncer-Setup-v1.8.18.exe` 时会自动转交 `CoachAnnouncer-Setup-v1.8.18.exe patch`，否则退回 Node 脚本版。

从源码目录开发时可自行构建 exe：

```powershell
cd westplay-plugin
npm install
npm run build:exe                      # 生成 westplay-plugin/build/CoachAnnouncer-Setup.exe（约 91 MB；Release 上传时重命名为带版本号的 CoachAnnouncer-Setup-v<版本号>.exe）
```

卸载：安装后 Windows「设置 → 应用 → 安装的应用」会出现「客运报站」，直接在那里卸载即可（自动还原百步补丁、从 `plugins.json` 移除登记、删除插件目录并清理卸载项）。手动卸载方法详见 [westplay-plugin/README.md](westplay-plugin/README.md)。

## 使用与设置

- 主屏打开「客运报站」可查看下一站、剩余距离、班次进度和当前速度，并试听/暂停播报。
- 设置项：音量、提前距离（默认 600 m）、与百步语音协作方式（自动 / 只在百步静音时播 / 不让路）、新单欢迎语开关、五类自动播报（下一站 / 即将到站 / 终点预告 / 中途到站 / 终点到达）分别开关、真实米数开关；宽屏下两栏排布，底部「状态 · 排错用」默认折叠，点开显示协作与距离来源等诊断信息。
- 不打开应用页也照常播报；运行日志在 `文档\WestPlay\logs\app.log`。

## 开发与验证

```bash
cd westplay-plugin
npm install          # 安装 TypeScript + esbuild（devDependencies）
npm run typecheck    # 类型检查（strict checkJs）
npm test             # 版本一致性检查 + model / host / patch 三套测试
npm run build:exe    # 打包单文件安装器 build/CoachAnnouncer-Setup.exe
```

版本号以 `plugin.json` 为唯一来源，改版本后运行 `npm run version:sync` 生成 `version.js`；
发布 CI 会校验测试、类型检查与 tag 一致性，并在 Windows runner 上构建并冒烟本地 `CoachAnnouncer-Setup.exe`，再以带版本号的 `CoachAnnouncer-Setup-v<版本号>.exe` 上传到 Release。

插件声明见 `westplay-plugin/plugin.json`（`id` 必须等于目录名 `coachannouncer`，`api` 必须为 `1`）。

## 旧版 CoachAnnouncer 0.7.3

仓库仍保留早期基于 SPF 1.2.6 的游戏内插件源码（`source/CoachAnnouncer/`）和安装说明 `INSTALL-ZH.txt`，面向 ETS2 1.62.x / Coaches DLC。该版本已不再作为主线，当前推荐使用 WestPlay 插件。

0.7.3 原版由原作者 [YSIier](https://space.bilibili.com/29851348) 发布，介绍与演示视频：[【欧卡2】客运dlc四语报站插件](https://www.bilibili.com/video/BV1mhsE6cEnc/)。
