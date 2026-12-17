# CoachAnnouncer 0.7.3 · ETS2 四键报站测试版

面向 Windows x64、ETS2 1.62.x 和 Coaches DLC。插件通过 SCS Telemetry SDK 读取线路和当前阶段，支持手动广播及行驶中的自动广播。默认每按一次按顺序播放德语、英式英语、普通话和日语，开头只响一次提示音。不需要额外启动程序。

四语城市名录音可继续使用。0.7.3 的安装、地图导入及实测步骤见更新包中的 INSTALL-ZH.txt。

游戏内交互面板的安装、使用和测试见 [0.7.0 面板说明](PANEL_0.7.0.md)。主插件可以独立运行。

## 安装

1. 完全退出 ETS2。在 Steam 库右键 **Euro Truck Simulator 2 → 管理 → 浏览本地文件**。
2. 打开 `bin\win_x64\plugins`。若装过 `CoachAnnouncerProbe.dll`，先把它移到游戏目录外备份。把本包 `release\CoachAnnouncer.dll` 复制进 `plugins`，没有这个目录就创建。Truck Dash、CabPlay 等其他 DLL 可以继续保留。
3. 把 `%LOCALAPPDATA%` 粘到 Windows 资源管理器地址栏。在里面创建或打开 `CoachAnnouncer` 文件夹。把本包的 `settings.ini` 和 0.4.0 的 `audio` 文件夹复制进去。已有配置和音频的玩家可直接保留。目录应如下：

   ```text
   %LOCALAPPDATA%\CoachAnnouncer\settings.ini
   %LOCALAPPDATA%\CoachAnnouncer\audio\de\welcome.wav
   %LOCALAPPDATA%\CoachAnnouncer\audio\en\welcome.wav
   ```

4. 启动 64 位 ETS2，继续进入游戏。接客运合同，回到驾驶界面后测试按键。

## 四个按键

默认使用数字小键盘，请打开 Num Lock。

| 默认组合 | `settings.ini` | 内容 |
| --- | --- | --- |
| Num1 | `welcome` | 发车欢迎。音频覆盖时读整条线终点。 |
| Num2 | `next` | 下一站。使用当前阶段目的站，发车后自动播，也可手动播。 |
| Num3 | `approaching` | 即将到站。使用同一目的站，可手动播或启用到站前距离触发。 |
| Num5 | `finish` | 抵达前是终点预告，抵达后是终点致谢。可手动播。 |

修改 `settings.ini` 后重启游戏。默认 `language=all`。可用 `language=de`、`language=en`、`language=zh`、`language=ja` 切换到单语，`volume` 为 0–100（默认 65）。每一项组合键可使用 `Ctrl`、`Shift` 和 `Alt`，主键支持 A–Z、0–9、F1–F24、Home、End、Insert、PageUp、PageDown 和 Num0–Num9，也可填 `off` 禁用该项。字母和按键名忽略大小写。两项使用同一组合时，两项都停用。手柄背键可映射为对应的键盘组合。若游戏已有相同按键功能，改用未占用的组合。

游戏需要在前台且处于驾驶状态。按下触发，长按只触发一次。播放中再按同一键会停止并清空待播项，播完再按可重播。不同广播可以排队；暂停、切到后台或线路切换时会停止并清队列。抵达最后一站后，「下一站」和「即将到站」会停止响应。

## 语音

四语播报在一次播放中依次播出。以 `audio/zh` 为例，按下「即将到站」且游戏目标为塔林时，DLL 把 `parts/approaching.before.wav`、`stations/tallinn.wav`、`parts/approaching.after.wav` 拼成一次播放。语段接缝留 100 毫秒，语言之间留 450 毫秒。提示音从共用的 `audio/chime.wav` 播放一次。「下一站」只有前段和站名。欢迎与结束复用终点站名，下一站与即将到站复用当前目标站名。

随包提供 398 个城市或地点 ID 的四语站名。含 388 个地图导出中的可见城市（含冰岛 14 城），外加 10 个游戏定义里的港口、边检点等地点。详见 [地图覆盖](voice/CITY_SOURCES.md) 和 [站点清单](voice/city-coverage.csv)。添加地点时，按 SDK 的站点 ID 将每个需要的语种各录一份，比如 `audio/ja/stations/berlin.wav`。把文件放好后，该语种四个动作都会读取。缺站名或固定段时，使用同语种的通用整句 `{动作}.wav`。如有 `{动作}.{站点ID}.wav` 的自定义整句，优先播整句。WAV 统一用 22,050 Hz、单声道、16 位 PCM。站名限 15 秒。每种语言的主音频和拼接后的广播各限 45 秒。四语串播的播放时限按整段实际音频计算。

`preview/CoachAnnouncer-NextStop-Tallinn.wav` 为正式播报代码生成的四语「下一站，塔林」试听，无需加载游戏。

## 从 0.4.0 更新

退出游戏，将 `release/CoachAnnouncer.dll` 换到插件目录。保留原本的设置和音频。下一站可在发车后自动播放。启用到站前距离触发后，匹配到的地图站点可在首次靠近时播报，途经站按地图比例估算，终点优先使用游戏导航路程。站点坐标表随离线包提供。

## 实机验收

在赫尔辛基 → 塔林 → 派尔努班线，接单后试欢迎，抵达塔林之前试「下一站」和「即将到站」。进塔林渡轮港并不会切换目标，直到游戏发出中途停靠更新。继续开往派尔努时，再试这两键，内容应变成派尔努。到终点停车后试结束语，或先结算再回到驾驶界面试一次。线路不同也可以测试，城市按 SDK ID 匹配。观光景点如果没有对应录音会使用通用稿。

刚接观光线或线路切换时，可用一趟短任务复验回环线路的目标站。取消、读档后留意旧路线是否被清除。若按键无反应，退出游戏后查看：

```text
%LOCALAPPDATA%\CoachAnnouncer\logs
```

请提供最新的 `CoachAnnouncer-*.jsonl`，以及哪个操作、哪个站点的结果不符合预期。如果没有日志，查看 ETS2 用户目录 `game.log.txt` 中的 `[CoachAnnouncer]` 和 `[sdk]` 附近记录。

## 日志与回滚

`session` 记录游戏完整版本和 SDK 版本。 `registration` 的 `result: 0` 表示注册成功。 `configuration` 保存客运合同的原始属性和按阶段整理的 `bus` 摘要。 `gameplay` 保存完成、取消等事件。 `announcement` 记录动作、匹配的站点 ID 和播放状态（如 `playing_multilingual`、`playing_assembled`、`playing_named`、`playing_generic`、`no_route`、`missing_audio`、`audio_error`）。 `seq` 跳号和关闭时的 `dropped_records` 表示回调记录缺失。采集超限用 `stage_limit_exceeded`、`attribute_limit`、`text_limit` 诊断。单次会话日志上限 32 MiB。

回滚时关闭游戏，移除 `plugins\CoachAnnouncer.dll`，需要继续采集数据时可把旧探针放回去。语音、配置和日志保存在 `%LOCALAPPDATA%\CoachAnnouncer`，可以按需保留或删除。

## 构建

Windows 首选装有 C++ 桌面开发组件的 Visual Studio 2022，使用 CMake 3.21 或更新版本：

```powershell
cmake -S . -B build -G "Visual Studio 17 2022" -A x64 -DBUILD_TESTING=OFF
cmake --build build --config Release
```

DLL 在 `build\Release`，包括 `CoachAnnouncer.dll` 和独立的 `CoachAnnouncerPanel.dll`。若要构建并运行模拟测试，先将 0.4.0 音频目录放到源码根目录，再安装 Python 3 后用 `-DBUILD_TESTING=ON`，然后执行 `ctest --test-dir build -C Release --output-on-failure`。

随包 DLL 使用 LLVM-MinGW 交叉编译。把该工具链加入 PATH 后，可用以下命令复现：

```bash
cmake -S . -B build-win -DCMAKE_TOOLCHAIN_FILE=cmake/llvm-mingw-x64.cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
cmake --build build-win
```

Linux 上可以原生运行回调和线路逻辑测试：`cmake -S . -B build-test -DCMAKE_BUILD_TYPE=Release`、`cmake --build build-test`、`ctest --test-dir build-test --output-on-failure`。Linux 测试不包含 Windows 键盘和声音设备。
