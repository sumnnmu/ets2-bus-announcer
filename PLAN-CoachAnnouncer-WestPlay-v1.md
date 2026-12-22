# 客运报站 · WestPlay 车机插件重构规划（v1）

> **已归档（2026-12-21）**：本规划对应早期 1.0.x 架构，其中 HUD 仪表小条、`ui/hud.js`、隐藏设置等已在后续版本移除或改名（如设置键 `approachMetres`、`voiceYield` 仍在，`hud` 已不存在；语音协作后来由 `PLAN-VoiceLock-v1.md` 的握手协议取代）。当前行为与设置以 `westplay-plugin/README.md` 为准，本文仅作历史记录保留。

> 目标：不再在旧代码上打补丁，按实机 ABI 重写一版，与 WestPlay 3.1.0 和百步地图 2.1.6 真正协作。
> 本文只定架构与验收标准，确认后再动代码。

---

## 1. 先回答「界面形态有什么区别」

| 形态 | 开车时看得见吗 | 能放设置/试听吗 | 风险 | 适合谁 |
| --- | --- | --- | --- | --- |
| **A. 主屏应用 + 仪表小条** | 看得见：仪表上常驻一行「下一站 · 5.6 km」 | 能：点开主屏应用就是完整页 | 中：多一条 HUD 渲染路径，但宿主有错误边界 | 想随时看到进度，又需要偶尔调设置 |
| B. 只要主屏应用 | 看不见：不开应用就没有任何显示 | 能 | 低 | 只要播报，界面可有可无 |
| C. 只要仪表小条 | 看得见，但不占主屏图标 | 不能：没有页面放按钮和设置 | 低 | 界面越少越好，设置写死 |
| D. 纯后台 | 完全看不见 | 不能 | 最低 | 只信声音，出问题看日志 |

差别不在「好不好看」，而在**有没有一个地方承载设置和试听**。C/D 都得把音量、提前距离写死在代码里，实机上想改只能改文件重载；A 把「看」和「调」分开：HUD 负责看，应用页负责调。

推荐 **A**：主屏应用沿用百步的 `launcher` 排位逻辑，HUD 只在有客运任务且自动播报开启时出现，`pointer-events:none`，不挡地图操作。

---

## 2. 实机事实（这次重写的地基）

### 2.1 宿主加载器（`ui/assets/cabin-*.js`，已读原码）

- `ui/plugins/plugins.json` 是**目录名数组**，每项 `/^[a-z0-9][a-z0-9_-]{0,63}$/`，最多 64 项。
- `plugin.json` 硬校验：`id === 目录名`、`name` 非空、`version` 必须是字符串、`api === 1`、`entry` 必须是插件目录内的安全相对路径；`styles[]` 可选；`clusterCard` 给了就必须有 `title/setting/page`。
- 入口是 ES module，导出 `activate(api)` 或 default；返回函数会在卸载时调用；**整段加载 5 秒超时**，超时整体回滚。
- 应用容器是 `div.screen.app-window`：`position:absolute; inset:0; background:var(--app-background)`。`render(container)` 返回卸载函数。
- **HUD 可用**：`api.dashboard.overlay(appId, ReactComponent, 'hud')`，宿主把组件渲染进仪表板，外面包了错误边界；组件收到的 props 是 `{ laneApp, dashboard }`。
- 音频：`api.audio.duck(n)` 只作用于**宿主播放器注册表**里的音源；百步的语音是自建 WebAudio 图，**duck 管不到**。
- `api.places.nearby` 的真实签名是 `nearby(places, kind, from)`，不是 `nearby(point, radius)`——旧版按后者调用，永远拿不到结果。

### 2.2 客运数据（实机日志确认）

```
state.route = {
  id, nodes[{position,forward}], distances[], heights[],
  coachStops[], activeEnd,
  coachAnchors: [[node, {position, span}], ...]   // 站节点在路线上的锚点
}
state.routeNext   // 当前节点序号
state.coach       // { currentStage, stageArrival, stageCount }
state.schedule.stages[i] = {
  source, sourceName, target: 'bus_stop.city.olhao', targetName: '奥良',
  distance, travelled, due, stageTime
}
state.job         // 客运时恒为 null
```

到站距离只有一个正确算法：

```
metres = distances[routeNext] − distances[下一站节点]
```

`distances[i]` 是节点 i 到终点的剩余米数，已经包含地图比例，**不需要 `local.scale`、不需要 416 条坐标、不需要「学到的站位」**。

### 2.3 百步地图（`ui/plugins/baibu/`，2.1.6）

- 插件 id `baibu`，应用 id 却是 `laneNav`，`launcher:1`、`occupiesMap:true`；它自己画车道、自己播语音。
- 语音设置存在 `localStorage['westplay.plugins.baibu.settings']`，字段含 `voice`、`voiceVolume`、`voiceMusic`、`voicePack`。
- 仪表数据每几秒写一次 `localStorage['baibu-cluster']`，字段含 `towards`（当前路段）、`distance`（到下一个转向）、`change`（变道提示）、`left/minutes/arrive`。
- 它**没有对外的报站接口**，也不监听其它插件；能协作的只有「读它的设置与仪表数据」和「和它用同一条 `state.route`」。

---

## 3. 旧版为什么推倒

| 问题 | 根因 | 重写后的处理 |
| --- | --- | --- |
| 实机黑屏 | 根元素 `height:100%` 依赖父级高度；内容缩成窄条 | 根元素 `position:absolute; inset:0`，显式背景与文字色；挂载后打容器/根元素 rect |
| 站名经常缺 | `places.nearby` 签名用错，坐标兜底永远失败 | 站名只认 `schedule.stages[].target` + `targetName`；拿不到就显示「第 N 站」，不猜 |
| 和百步语音叠在一起 | `duck` 对百步的 WebAudio 无效 | 读百步语音开关；按 `baibu-cluster` 的转向距离让路（见 6.2） |
| 数据层两套 | 旧 C++ 版的坐标/比例思路残留 | 只保留 `distances[routeNext] - distances[stop]` 一条路径 |
| 界面异常不可见 | React 错误边界整块吞掉，远端只剩黑屏 | 应用页纯 DOM，异常把原文写进页面；HUD 才用 React |

---

## 4. 新架构

```
main.js            装配：读设置 → 起数据 → 起播报 → 注册应用/HUD → 返回卸载
├─ adapter.js      唯一的 api.* 访问层：版本守卫、缺能力降级、日志、storage、定时器
├─ trip.js         纯函数：state.live → Trip（站、距离、段、站名候选）
├─ announcer.js     纯状态机：事件 → 该不该播、播哪条、去重、排队、让路
├─ audio.js         片段播放：HEAD 探活、顺序播放、duck、打断淡出
├─ baibu.js         百步协作：读设置与 baibu-cluster，给出「现在适合说话吗」
├─ ui/app.js        主屏应用页（DOM）
├─ ui/hud.js        仪表小条（React 组件工厂）
styles.css          全部挂 .ca- 前缀，颜色走宿主 CSS 变量 + 显式兜底
types/*.d.ts        宿主接口声明（按实机原码修订）
audio/              现有 2.0 MB 普通话包，不动
test/*.mjs          纯逻辑测试 + 假宿主冒烟
```

原则：

1. **`api.*` 只出现在 `adapter.js`**。其它模块只依赖普通对象，方便单测。
2. **纯逻辑不碰 DOM**，`trip.js` / `announcer.js` 可以在 Node 里直接跑用例。
3. **一个数据源**：`state.route`。百步看到的线和这里算出的站必须同一条。
4. **一个声音出口**：`audio.js`。所有播报、试听、提示音都从这里走，方便统一音量和让路。
5. **呈现层可拆**：应用页、HUD 都是订阅 `announcer.view` 的消费者，关掉任何一个不影响播报。

---

## 5. 数据契约

```js
// trip.js
readTrip(state) => null | {
  routeId,            // 换单检测
  nextNode,           // routeNext
  stopNode,           // 下一站节点
  stopIndex, stopCount,
  metres,             // max(0, distances[next] − distances[stop])
  isLast,
  stageIndex, stageCount,
  targetToken,        // 'olhao'
  targetName,         // '奥良'
  sourceName,         // '阿尔赫西拉斯'
  paused, gameShown
}
```

规则：

- `telemetry.paused` 或 `gameShown === false` → `null`（不播、界面显示「未在客运任务中」）。
- 站表优先级：`route.coachStops` → `coach.coachStops` → `routeStops` → `[route.activeEnd]` → `[distances.length-1]`。
- 没有站表但 `coach` 存在时，退化为「只报终点站」，日志写明 `fallback`，不静默。
- 站名解析顺序（每一步都打日志，说明命中哪一条）：
  1. `stages[currentStage].target` → `tokenSlug()`（与音频文件同名，实机已验证）
  2. `stages[currentStage].targetName`（界面显示用）
  3. stage 内 `stops[].name`（若宿主以后给）
  4. 都没有 → 界面「第 N 站」，音频只播前后片段
- **不再调用 `places.nearby`**。它的签名需要整份 places 目录，插件拿不到；坐标反查城市留到以后用 `usePlaces` 探针再做。

---

## 6. 播报与百步协作

### 6.1 事件与优先级

| 事件 | 触发 | 片段 | 优先级 |
| --- | --- | --- | --- |
| `finish` | 末站 ≤ 40 m，或目标节点已被走过 | finish.before + 站名 + finish.after | 5 |
| `terminal_soon` | 下一站是末站 | terminal_soon.* | 4 |
| `next` | `stopNode` 变化，非末站 | next.* | 3 |
| `approaching` | 非末站且 ≤ 触发距离（默认 600 m） | approaching.* | 2 |
| `welcome` | 新单第一帧（可选） | welcome.* | 1 |

- 去重键 `routeId:stopNode:kind`，换单清空。
- 同一时刻只播一条；高优先级可打断低优先级（淡出 120 ms）。
- 两条之间至少 1.5 s；被 `paused` 打断立即停。
- 手动「试听这一段」走同一队列，但不受自动开关限制。

### 6.2 让路（与百步语音共存）

`baibu.js` 每 500 ms 读一次：

```js
localStorage['westplay.plugins.baibu.settings'] // { voice: true, voiceVolume: 80, ... }
localStorage['baibu-cluster']                   // { at, towards, distance, change, junction, ... }
```

策略 `voiceYield: 'auto'`（默认）：

1. 百步 `voice === false` → 正常播，音量按用户设置。
2. 百步语音开着：
   - 音量上限压到 `min(userVolume, 0.65)`；
   - 播报前看 `baibu-cluster.at` 是否新鲜（< 2 s）：
     - `distance < 250`（百步正在报路口）或 `change` 非空 → 延后最多 3 s，每 300 ms 重试；
     - 超过 3 s 仍未安静 → 照播，日志记 `yield-timeout`；
   - 跳过 `welcome`，保留 `next / approaching / finish`。
3. 用户可选 `always`（永远让路，只在百步语音关闭时播）或 `never`（不检测）。

说明：这不是「压百步的音量」——宿主做不到。它是**错开时间**，并且用百步自己的仪表数据判断它大概什么时候在说话。比旧版「duck + 祈祷」靠谱得多。

### 6.3 界面上的百步信息

- 报站页显示「当前路段：A1 / 25 号公路」，来自 `baibu-cluster.towards`，读不到就不显示。
- 报站页显示「百步语音：开 / 关」，让用户知道为什么音量变小了。
- 不复制百步的车道图，也不改百步的设置。

---

## 7. 界面

### 7.1 主屏应用页（`ui/app.js`，纯 DOM）

```
┌──────────────────────────────────────┐
│ 客运报站            ● 自动播报   ⚙   │
│                                      │
│ 5.6 km                               │
│ 下一站 · 第 1/3 站 · 班次第 2/5 段    │
│ 奥良 · olhao                         │
│ ●────●────○────○        当前 A1      │
│                                      │
│ [暂停自动播报] [试听这一段] [响一声]  │
│ 最近播报：next · 百步语音：开          │
└──────────────────────────────────────┘
```

尺寸与防黑屏：

```css
.ca-app{
  position:absolute; inset:0;      /* 不依赖父级高度 */
  display:flex; flex-direction:column;
  min-width:0; min-height:0;
  padding:18px 20px;
  color:var(--text,#eaf1f5);
  background:var(--app-background,#0f172a);
}
```

- 挂载后打一行：`容器 tag/class/rect + 根 rect + getComputedStyle(display/height)`，黑屏时一眼定性。
- 任何异常 `try/catch`，把 `error.message` 原文写进页面，不留黑屏。
- 设置用页内展开面板，不跳宿主设置页（宿主没给设置注入接口）。

### 7.2 仪表小条（`ui/hud.js`，React）

- `api.dashboard.overlay('coachannouncer', Hud, 'hud')`。
- 只在 `view.active && auto` 时渲染；`pointer-events:none`。
- 一行：`🚌 下一站 奥良 · 5.6 km · 第 1/3 站`，深色半透明胶囊，取宿主 `--glass` / `--panel-radius`，浅色主题下自动反色。
- 组件内部再包一层 try/catch，出错返回 `null`，不把仪表板带黑。

### 7.3 不做的

- 不做 `clusterCard`：百步已经占了液晶仪表，再加一个只会让用户二选一。
- 不嵌 `MapView`：宿主 React 地图组件在插件容器里的行为未验证，收益不值这个风险。
- 不改百步、不改 `westplay.exe`。

---

## 8. 设置项（`api.storage`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `auto` | `true` | 自动播报总开关 |
| `volume` | `0.8` | 本插件音量，0–1 |
| `approachMetres` | `600` | 提前播报距离 |
| `voiceYield` | `'auto'` | `auto / always / never` |
| `hud` | `true` | 仪表小条 |
| `welcome` | `false` | 新单欢迎语 |

---

## 9. 验证

### 9.1 Node 纯逻辑（无 DOM）

- `readTrip`：正常站表 / 只有 activeEnd / 无站表但有 coach / 无任务 / paused。
- 距离：`distances=[5000,3000,1200,0]`、`next=0`、`stops=[2,3]` → 3800 m，第 1/2 站。
- 换站：`next` 跨过 `stopNode` → `stopNode` 前进、`stopIndex` 前进。
- 去重：同一 `stopNode` 连续 10 帧只出一次 `next`。
- 让路：百步 `distance=120` 时延后，`distance=800` 时立即播。

### 9.2 假宿主冒烟

- `activate` 在 5 s 内 resolve；`apps.register` 参数合法；`overlay` 调用参数正确。
- 应用页挂载后根元素 rect 非零；卸载后节点移除。
- 播放顺序：`before → 站名 → after`，缺站名文件时自动跳过。
- `duck(true/false)` 成对，被打断时也能恢复。

### 9.3 实机（`Documents\WestPlay\logs\app.log`）

必须出现：

```
[plugin:coachannouncer] 启动 · version=1 compatible=true
[plugin:coachannouncer] 注册应用 成功 · launcher=12
[plugin:coachannouncer] 容器 rect=WxH · 根 rect=WxH · display=flex
[plugin:coachannouncer] 行程 route=... stops=3 stage=1/5 站名=olhao(奥良)
[plugin:coachannouncer] 播报 next · 距=5600m · 让路=off
```

同开百步跑一段：两套语音不重叠；报站页「百步语音：开」；HUD 数字与百步剩余里程不矛盾。

---

## 10. 里程碑

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| M1 | `trip.js` + `announcer.js` + Node 用例 | 所有用例通过，纯逻辑无 `api.*` |
| M2 | `adapter.js` + `audio.js` + 假宿主 | 播放/打断/duck 正确，5 s 内 resolve |
| M3 | 应用页（纯 DOM） | 假宿主挂载 rect 非零；实机不黑屏 |
| M4 | `baibu.js` 让路 + HUD | 百步开语音时延后生效；HUD 不挡操作 |
| M5 | 部署到 `D:/rj/WestPlay/ui/plugins/coachannouncer` | 实机日志齐全，跑一单完整客运 |

部署方式维持现状：`plugins.json` = `["baibu","coachannouncer"]`，备份已在 `plugins.json.bak-coach`。

---

## 11. 风险与未知

1. **HUD 的 `position:'hud'` 语义**只在宿主原码里见到字符串，没有实机验证；M4 先用最小方块试挂，确认位置和层级再加内容。
2. **百步 localStorage 键可能随版本变**；`baibu.js` 全部 `try/catch`，读不到就退化为「不让路」，不影响播报。
3. **中间站站名**：`schedule.stages` 只给本段终点名；三站以上的中间站暂时只能显示「第 N 站」。以后可用 `usePlaces` 做一次隐藏探针补名，但不进 v1。
4. **应用容器样式**由宿主 `.screen.app-window` 决定；根元素用 `position:absolute; inset:0` 规避高度继承问题，仍要在实机确认一次。
5. **5 秒加载超时**：`activate` 里不做 fetch/磁盘等待，音频探活全部延后到第一次播报。

---

## 12. 不做的事

- 不合并 C++ `CoachAnnouncer.dll`（重复注册 SCS 通道会 `-3`，面板还依赖 SPF）。
- 不换百步的语音包（没有城市名，只有导航指令）。
- 不做四语（用户已定只要普通话）。
- 不写构建步骤（本机 npm 装不上包；`// @ts-check` + `.d.ts` + `jsconfig` 足够）。
