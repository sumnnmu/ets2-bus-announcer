# 欧卡2客运报站（CoachAnnouncer）

欧洲卡车模拟 2（ETS2）客运任务的报站工具。当前主线是 **WestPlay 车机插件「客运报站」**（v1.5.17）：
不修改游戏文件，在 WestPlay 车机上显示下一站、剩余距离和班次进度，并在合适的时机语音报站；可与百步地图协作，没装百步也能独立运行。

- 下载：[Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases)
- 插件详细说明：[westplay-plugin/README.md](westplay-plugin/README.md)

## 功能

- **主屏应用**：下一站、剩余距离（真实公里数）、路线进度、当前速度、本段信息，可调设置和试听
- **仪表小条**：常驻显示「● 下一站 奥良 · 5.6 km」，进入提前播报距离时圆点转琥珀色，不挡地图操作
- **自动播报**：下一站、即将到站、中途到站、终点站；欢迎语可选。按车速决定提前量，到站需停稳才报，过期不补播
- **与百步地图语音协作**：共用同一条路线与站表；打了可选补丁后双方通过共享信号互相让路（导航指令优先），百步报路口时报站自动避让
- **独立可用**：没有安装百步地图时不依赖它，站名/路线/语音照常工作
- **可回滚**：补丁先备份百步原文件，随时 `--restore` 还原，不改百步既有逻辑

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `westplay-plugin/` | **当前主线**：WestPlay 车机插件（v1.5.17），含源码、`audio/` 语音素材、`ui/` 界面、`tools/` 脚本、测试 |
| `install.cmd` | 把 `coachannouncer` 登记进 WestPlay 的 `plugins.json`（幂等，可反复运行） |
| `patch-baibu.cmd` | 给百步地图打/还原「语音协作」补丁；支持 `--dry`、`--restore` |
| `source/CoachAnnouncer/` | 旧版 0.7.3 游戏内 C++ 插件源码（SPF 框架，存档） |
| `INSTALL-ZH.txt`、`Uninstall-CoachAnnouncer.cmd` | 旧版 0.7.3 的安装/卸载说明 |
| `PLAN-*.md` | 插件重构规划与设计记录 |

Release 压缩包 `coachannouncer-v1.5.17.zip` 只包含当前 WestPlay 插件及其安装脚本，不含旧版 C++ 源码。

## 安装（WestPlay 插件）

需要：已安装 [WestPlay](https://github.com/sumnnmu/ets2-bus-announcer/releases) 车机、Windows、[Node.js](https://nodejs.org/)（安装脚本用）。

1. 从 [Releases](https://github.com/sumnnmu/ets2-bus-announcer/releases) 下载 `coachannouncer-v1.5.17.zip` 并解压。
2. 把 `westplay-plugin` 整个文件夹复制到 WestPlay 插件目录，并重命名为 `coachannouncer`：

   ```powershell
   Copy-Item -Recurse ".\westplay-plugin" "<WestPlay 安装目录>\ui\plugins\coachannouncer"
   ```

3. 双击 `install.cmd` 完成登记（检查插件目录并把 `coachannouncer` 补进 `plugins.json`）。
   WestPlay 不在默认路径时，把插件根目录作为参数传入：

   ```powershell
   .\install.cmd --plugins "<WestPlay 安装目录>\ui\plugins"
   ```

   也可以直接运行已复制插件自带的脚本（会自动识别自身所在位置）：

   ```powershell
   node "<WestPlay 安装目录>\ui\plugins\coachannouncer\tools\register.mjs"
   ```

4. **（可选，仅装了百步地图时）** 双击 `patch-baibu.cmd` 打语音协作补丁：

   ```powershell
   .\patch-baibu.cmd                    # 打补丁（幂等）
   .\patch-baibu.cmd --dry              # 只检查能否命中，不写文件
   .\patch-baibu.cmd --restore          # 还原百步原文件
   .\patch-baibu.cmd --target "<WestPlay 安装目录>\ui\plugins\baibu\westplay-lane-voice.js"
   ```

   百步升级会覆盖补丁，重跑一次即可；不打补丁报站也能用，只是偶尔可能与导航语音重叠。
5. **彻底退出 `westplay.exe` 再重新启动**，在插件列表/主屏确认出现「客运报站」。

卸载：先用 `patch-baibu.cmd --restore` 还原百步，再删除插件目录并把 `coachannouncer` 从 `plugins.json` 移除。详见 [westplay-plugin/README.md](westplay-plugin/README.md)。

## 使用与设置

- 主屏打开「客运报站」可查看下一站、剩余距离、班次进度和当前速度，并试听/暂停播报。
- 设置项：音量、提前播报距离（默认 600 m）、与百步语音协作方式（自动 / 只在百步静音时播 / 不让路）、仪表小条开关、新单欢迎语开关。
- 不打开应用页也照常播报；运行日志在 `文档\WestPlay\logs\app.log`。

## 开发与验证

```bash
cd westplay-plugin
npm test
# 等价于
node test/model.test.mjs
node test/host.test.mjs
node test/patch.test.mjs
```

插件声明见 `westplay-plugin/plugin.json`（`id` 必须等于目录名 `coachannouncer`，`api` 必须为 `1`）。

## 旧版 CoachAnnouncer 0.7.3

仓库仍保留早期基于 SPF 1.2.6 的游戏内插件源码（`source/CoachAnnouncer/`）和安装说明 `INSTALL-ZH.txt`，面向 ETS2 1.62.x / Coaches DLC。该版本已不再作为主线，当前推荐使用 WestPlay 插件。
