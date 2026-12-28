# 欧卡2客运报站（CoachAnnouncer）

欧洲卡车模拟 2（ETS2）客运任务的报站工具。当前主线是 **WestPlay 车机插件「客运报站」**（v1.8.18）：
不修改游戏文件，在 WestPlay 车机上显示下一站、剩余距离和班次进度，并在合适的时机语音报站；
可与百步地图协作，没装百步也能独立运行。

> **官网：[ets2.sjpacc.xyz](https://ets2.sjpacc.xyz/)** —— 国内直连下载、不用梯子，含报站试听与问题反馈

| 入口 | 链接 |
| --- | --- |
| 官网 | https://ets2.sjpacc.xyz/ |
| 国内下载（CNB 镜像） | [CoachAnnouncer-Setup-v1.8.18.exe](https://cnb.cool/sumnnmu/ets2-bus-announcer/-/releases/download/v1.8.18/CoachAnnouncer-Setup-v1.8.18.exe) |
| GitHub 下载（备用） | [Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases) |
| 问题反馈 / 功能建议 | [CNB Issues](https://cnb.cool/sumnnmu/ets2-bus-announcer/-/issues)（国内直连） |
| 插件详细说明 | [westplay-plugin/README.md](westplay-plugin/README.md) |

适配基准：**WestPlay CN Vision 3.1.2**（Windows x64，ETS2 1.62 / Coaches DLC）。
WestPlay 本体请从 [LucianLuu/WestPlay-CN-Vision](https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest) 下载。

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

- **主界面**：下一站大字、真实剩余距离、路线进度条与三格统计（当前速度 / 本段 / 语音协作）；
  进入提前距离后标题行变绿带呼吸圆点、距离数字转绿；游戏暂停时标题行转琥珀；待命时统计显示「—」。
- **设置面板**：宽屏（≥1000px）两栏布局；「状态 · 排错用」默认折叠，点开看诊断。

## 功能

- **主屏应用**：下一站、剩余距离（真实公里数）、路线进度、当前速度、本段信息，可调设置和试听
- **自动播报**：下一站、即将到站、中途到站、终点站，欢迎语可选。按车速决定提前量，
  到站需停稳才报，过期不补播；五类播报可在设置页分别开关
- **与百步地图协作**：共用同一条路线与站表；打了可选补丁后双方通过共享信号互相让路（导航指令优先），
  百步导航 HUD 的剩余距离 / 剩余时间也改用真实公里数。百步升级覆盖补丁后，主屏会提示重跑补丁
- **独立可用**：没有安装百步地图时不依赖它，站名 / 路线 / 语音照常工作
- **设置页诊断**：「状态 · 排错用」默认折叠，点开汇总百步协作状态、距离来源、当前换算比例、
  最近播报与让路原因，排错不用翻日志
- **自定义语音包**：插件目录 `custom/audio/` 下放同名 `.ogg` 即可覆盖内置片段，覆盖升级时保留
- **可回滚**：补丁先备份百步原文件，随时 `--restore` 还原，不改百步既有逻辑

## 安装

需要：[WestPlay CN Vision](https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest) 3.1.0 或更新版本、Windows 10/11 x64。
用单文件安装器不需要 Node.js。

1. 下载 **`CoachAnnouncer-Setup-v1.8.18.exe`**（单个 exe，无需解压）：
   [国内下载](https://cnb.cool/sumnnmu/ets2-bus-announcer/-/releases/download/v1.8.18/CoachAnnouncer-Setup-v1.8.18.exe) ·
   [GitHub Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases)
2. **双击安装器**，在图形界面里确认 WestPlay 目录，点「安装」。它会自动：
   - 定位 WestPlay 安装目录（找不到时点「更改」选择）；
   - 把插件复制到 `<WestPlay 安装目录>\ui\plugins\coachannouncer` 并登记进 `plugins.json`（首次改动前备份）；
   - 检测到百步地图时自动打协作补丁（语音协作 + 真实公里数 HUD），找不到则跳过，报站照常独立工作。
3. **彻底退出 WestPlay（包括托盘）再重新启动**，主屏出现「客运报站」就装好了。

卸载：Windows「设置 → 应用 → 安装的应用」里卸载「客运报站」即可
（自动还原百步补丁、移除登记、删除插件目录）。手动卸载见 [westplay-plugin/README.md](westplay-plugin/README.md)。

<details>
<summary>命令行参数、百步补丁与源码构建</summary>

安装器带参数运行时是命令行流程，不弹图形界面：

```powershell
.\CoachAnnouncer-Setup-v1.8.18.exe --dir "<WestPlay 安装目录>"
.\CoachAnnouncer-Setup-v1.8.18.exe --dry-run     # 只显示将做什么，不写任何文件
.\CoachAnnouncer-Setup-v1.8.18.exe --no-baibu    # 跳过百步补丁
.\CoachAnnouncer-Setup-v1.8.18.exe --plugins "<WestPlay 安装目录>\ui\plugins"
```

也可以用 `install.cmd` 从源码目录安装（需要 [Node.js](https://nodejs.org/)），定位不到 WestPlay 时同样用 `--dir` 指定。

百步地图升级覆盖补丁后，重跑补丁即可（等价于 `patch-baibu.cmd`，同目录有安装器时自动转交）：

```powershell
.\CoachAnnouncer-Setup-v1.8.18.exe patch                    # 打补丁（幂等）
.\CoachAnnouncer-Setup-v1.8.18.exe patch --dry              # 只检查能否命中，不写文件
.\CoachAnnouncer-Setup-v1.8.18.exe patch --restore          # 还原百步原文件
.\CoachAnnouncer-Setup-v1.8.18.exe patch --target "<WestPlay 安装目录>\ui\plugins\baibu\westplay-lane-voice.js"
```

从源码自行构建安装器：

```powershell
cd westplay-plugin
npm install
npm run build:exe   # 生成 build/CoachAnnouncer-Setup.exe（约 91 MB；Release 时重命名为带版本号的 CoachAnnouncer-Setup-v<版本号>.exe）
```

</details>

## 使用与设置

- 主屏打开「客运报站」可查看下一站、剩余距离、班次进度和当前速度，并试听 / 暂停播报。
  不打开应用页也照常播报；运行日志在 `文档\WestPlay\logs\app.log`。
- 设置项：音量、提前距离（默认 600 m）、与百步语音协作方式（自动 / 只在百步静音时播 / 不让路）、
  新单欢迎语开关、五类自动播报（下一站 / 即将到站 / 终点预告 / 中途到站 / 终点到达）分别开关、真实米数开关。

## 问题反馈

在 [CNB Issues](https://cnb.cool/sumnnmu/ets2-bus-announcer/-/issues) 提，国内直连不用梯子；
有「错误反馈 / 功能建议」模板，附上版本号和截图定位更快。GitHub Issues 也可以提。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `westplay-plugin/` | **当前主线**：WestPlay 车机插件（v1.8.18），含源码、`audio/` 语音素材、`ui/` 界面、`tools/` 脚本、测试 |
| `install.cmd` / `patch-baibu.cmd` | 脚本版安装 / 百步补丁（需要 Node.js；同目录有安装器 exe 时补丁自动转交） |
| `docs/screenshots/` | README 展示用界面截图 |
| `source/CoachAnnouncer/` | 旧版 0.7.3 游戏内 C++ 插件源码（SPF 框架，存档） |
| `INSTALL-ZH.txt`、`Uninstall-CoachAnnouncer.cmd` | 旧版 0.7.3 的安装 / 卸载说明 |
| `PLAN-*.md` | 插件重构规划与设计记录 |

Release 只提供单文件安装器（已内嵌插件与安装 / 补丁逻辑，不含旧版 C++ 源码）；
源码可在 GitHub 页面下载 zip / tar.gz。国内镜像：[cnb.cool/sumnnmu/ets2-bus-announcer](https://cnb.cool/sumnnmu/ets2-bus-announcer)。

## 开发与验证

```bash
cd westplay-plugin
npm install          # 安装 TypeScript + esbuild（devDependencies）
npm run typecheck    # 类型检查（strict checkJs）
npm test             # 版本一致性检查 + model / host / patch 三套测试
npm run build:exe    # 打包单文件安装器 build/CoachAnnouncer-Setup.exe
```

版本号以 `plugin.json` 为唯一来源，改版本后运行 `npm run version:sync` 生成 `version.js`；
发布 CI 会校验测试、类型检查与 tag 一致性，并在 Windows runner 上构建、冒烟安装器，
再以 `CoachAnnouncer-Setup-v<版本号>.exe` 上传到 Release。

插件声明见 `westplay-plugin/plugin.json`（`id` 必须等于目录名 `coachannouncer`，`api` 必须为 `1`）。

## 旧版 CoachAnnouncer 0.7.3

仓库仍保留早期基于 SPF 1.2.6 的游戏内插件源码（`source/CoachAnnouncer/`）和安装说明 `INSTALL-ZH.txt`，
面向 ETS2 1.62.x / Coaches DLC。该版本已不再作为主线，当前推荐使用 WestPlay 插件。

0.7.3 原版由原作者 [YSIier](https://space.bilibili.com/29851348) 发布，
介绍与演示视频：[【欧卡2】客运dlc四语报站插件](https://www.bilibili.com/video/BV1mhsE6cEnc/)。
