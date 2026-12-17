# CoachAnnouncer 车机插件

WestPlay 车机上的客运报站应用。一个 ES module 插件，不改 WestPlay 一行代码。

**当前状态**：可运行的应用本体。界面、语音库、播报引擎都在，已装到本机 WestPlay 里；还差两件需要用真实客运单确认的事（见最后）。

## 装在哪

插件目录是 **`<WestPlay 安装目录>\ui\plugins\<id>\`**，清单是 `ui\plugins\plugins.json`：

```
D:\rj\WestPlay\ui\plugins\plugins.json   →  ["baibu","coachannouncer"]
D:\rj\WestPlay\ui\plugins\coachannouncer\ →  plugin.json / main.js / audio/...
```

`plugins.json` 的元素是**目录名**，不是路径、不是文件名。宿主读它时校验：

```js
/^[a-z0-9][a-z0-9_-]{0,63}$/   // 必须是小写开头的目录名
```

`plugin.json` 的校验是硬的（原文反编译）：

```js
manifest.id !== 目录名        → 'Invalid manifest/API'
!manifest.name                → 同上
typeof manifest.version !== 'string'   → 同上
manifest.api !== 1            → 同上
```

也就是说 `api: 1` 和 `version` **缺一个都会整包不加载**，报错只有一句 `Invalid manifest/API`，不说缺哪个。

## 它做什么

- 主屏注册「客运报站」应用（`launcher: 12`，排在百步之后）
- 250 ms 轮询 `api.state.live`，算「到下一站还有多远」并播普通话
- 播报不依赖面板打开：`activate` 起定时器后就一直在跑
- 开关状态存 `api.storage`（宿主的 localStorage）

距离是游戏自己算的：

```
到下一站 = distances[routeNext] − distances[下一站节点]
```

`distances[i]` 是节点 i 到终点剩余的距离（米，游戏刻度）。所以不需要 `local.scale` 换算、不需要 416 条站点坐标、也不需要「学到的站位」。

## 普通话语音库

`audio/` 下 **2.0 MB**，从原来的 4 语 WAV（20 MB，普通话部分）转成 Opus：

| 路径 | 内容 |
| --- | --- |
| `audio/stations/<slug>.ogg` | 398 个城市站名，`slug` 与 SCS 城市 token 同规则（`a_coruna`、`aalborg`） |
| `audio/parts/<kind>.before.ogg` / `.after.ogg` | `kind` ∈ `welcome` `next` `approaching` `terminal_soon` `finish` |
| `audio/chime.ogg` | 提示音 |

一段播报 = `parts/<kind>.before` + `stations/<slug>` + `parts/<kind>.after`。缺哪个文件就跳过哪个（`player.has()` 用一次 HEAD 请求判定并缓存），不会出现「缺一个文件整条哑」的情况——那正是 C++ 版最大的坑。

## 播报时机

| 条件 | 播报 |
| --- | --- |
| 目标节点变了，非末站 | `next` |
| 目标节点变了，末站 | `terminal_soon` |
| 非末站且距 ≤ 600 m | `approaching` |
| 末站且距 ≤ 40 m，或目标已被走过 | `finish` |
| `telemetry.paused` | 不播 |

同一站同一类只播一次，两次播报之间至少隔 1.2 s（防止数据跳变时连环播）。

**自动播报不需要打开应用**：引擎在 `activate` 时就起 250 ms 定时器，界面只负责显示和开关。

宿主若没给站表（`routeStops` / `coachStops` 都为空），会退化成"只报终点站"——把路线末端当唯一一站，至少还能报「即将到达终点站 <城市>」，不会整趟静默。没有任务（`job` 为空）时完全不播，所以跑货运不会误报。

## 文件

| 文件 | 作用 |
| --- | --- |
| `plugin.json` | 清单：`api: 1`、`entry`、`styles` |
| `main.js` | 入口：注册应用 + 启引擎 + React 界面 |
| `adapter.js` | **唯一允许出现 `api.*` 的文件**，含 version 守卫和降级 |
| `engine.js` | 播报状态机、站名解析、`slugify` |
| `player.js` | 片段顺序播放（`Audio` 元素，不接 AudioContext） |
| `types/westplay-plugin.d.ts` | 接口声明，来自 3.1.0 实机包反编译，标注了哪些未验证 |
| `styles.css` | 全部挂在 `.ca-` 前缀下（宿主全局注入，不隔离） |
| `jsconfig.json` | VS Code 开 `checkJs`，写错立刻标红 |

为什么先不上 React 构建/TS：本机 npm 装不上包，而插件要「改完刷新即生效」。用 `.js` + JSDoc + 单独 `.d.ts`，IDE 的补全和报错跟 `.ts` 一样，但没有构建步骤。

## 怎么验证

1. 打开 WestPlay 的**车机页**（或重启 WestPlay），主屏应出现「客运报站」
2. 看 `Documents\WestPlay\logs\app.log`（不是 `plugin.log`）：

```
cabin: [plugin:coachannouncer] [coach] 启动 · version=1 compatible=true
cabin: [plugin:coachannouncer] [coach] 宿主能力 {"version":1,...,"hasReact":true,...}
cabin: [plugin:coachannouncer] [coach] 注册主屏应用：成功
```

## 站名怎么来的（按实机数据结构，2026-12-13 日志）

客运数据在 `state.coach` + `state.schedule.stages`，**`state.job` 是 `null`**（所以任何依赖 `job.destinationCity` 的写法都拿不到名字）：

```json
coach:      {"currentStage":1,"stageArrival":11890,"stageCount":5}
stages[0]:  {"source":"bus_stop.city.algeciras","sourceName":"阿尔赫西拉斯",
             "target":"bus_stop.city.olhao","targetName":"奥良",
             "distance":373,"travelled":374,"due":11850,"stageTime":310}
routeStops: []          // 为空；站表其实在 route.coachStops
```

站名候选按顺序取，逐个试文件，第一个真的存在的就用：

| 顺序 | 来源 | 产物 |
| --- | --- | --- |
| 0 | `stages[currentStage].target` → 去掉 `bus_stop.` / `city.` | `olhao`（与音频文件同名，实机验证存在） |
| 1 | `coach.stops` / `schedule.stops` / `stages[i].stops` 的 `name` | slugify 后 |
| 2 | 末站的 `job.destinationCity` | slugify 后（实机恒为 null） |
| 3 | 目标节点坐标 → `api.map.toLngLat` → `api.places.nearby` 最近城市 | slugify 后 |

界面另外显示 `targetName`（游戏本地化的中文名），所以车机上看到的是「法鲁 · faro」，不是 slug。

## 卸载

删掉目录、把 `plugins.json` 改回 `["baibu"]`：

```powershell
Remove-Item -Recurse "D:\rj\WestPlay\ui\plugins\coachannouncer"
'["baibu"]' | Set-Content "D:\rj\WestPlay\ui\plugins\plugins.json"
```

`.bak-coach` 是安装前备份的原始 `plugins.json`。

## 已知取舍

- **没有物理按键**。宿主没开 keybind 接口，只能用屏幕上的按钮。C++ 版可以用 Num1/2/3/5 自定义热键，这是车机版唯一的功能退化。
- **界面是纯 DOM，不用 React**。宿主提供 `api.ui.React` / `ui.render`，但那套一旦组件抛错就是一片黑；现在自己 append DOM，异常直接把原文写进界面。尺寸和颜色也全部显式给出（`min-height: 260px`、固定前景色），不依赖容器撑开或颜色继承。
- **声音进的是车机 WebView，不是驾驶室音响的空间化图**。`api.audio.cab` 能拿到喇叭列表，但要做空间化得自己搭一套 WebAudio 图（百步的 `westplay-cab-voice.js` 是完整实现，155 行）。当前用最朴素的 `Audio`，避免 WebView2 里 `createMediaElementSource` 静音的坑。
- **播报时会调 `api.audio.duck(true)`**，结束后 `duck(false)`。宿主实现是「把已注册的播放器压到 0.2、按插件 id 计数」，所以能盖住音乐这类走宿主播放器的音源；但**百步的导航语音是自己搭的 WebAudio 图，不在那个注册表里**，duck 管不到它。和百步同时说话只能靠降低本插件音量（`VOLUME = 0.85`）或在百步设置里关掉它的语音。
