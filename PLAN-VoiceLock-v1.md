# 语音互斥方案（Voice Lock）v1

> **已归档（2026-12-21）**：协议 v1 已在 1.5.0 落地并沿用至今（补丁标记 `ca-voice-lock v5`；百步 2.1.7 为当前锚点快照版本，见 `tools/patch-lib.mjs` 的 `TESTED_BAIBU_VERSIONS`）。后续又扩展了真实公里数 HUD / 液晶仪表 / 车道视图三份补丁与补偿协议；当前行为以 `westplay-plugin/README.md` 为准，本文保留作为协议设计记录。

> 目标：客运报站与百步导航语音**永不重叠**，且在百步或 WestPlay 升级后能自愈或优雅降级。
> 版本跨度：1.4.0 → 1.5.0。界面文件（`ui/app.js`、`styles.css`）不动。

---

## 一、问题定论

现有做法（1.0.8 起）是**预测**百步何时说话：读 `baibu-cluster` 的 `distance / speed` 算剩余秒数，
跨过 `VOICE_TIMING = { far: 40, near: 14, now: 4 }` 的门槛就判它张嘴。十个版本过去仍在打架，因为四个信息**结构上不可知**：

| 不可知 | 后果 |
| --- | --- |
| `turn.*.arrive` / `arrived` 按**距离**报，不走秒数窗口 | 终点段必撞，只能 250 m 内一刀切 |
| `change` 是**状态**不是事件 | 1.1.3 曾每 tick 续 hold → 永久占麦 |
| 车速为 0 时 `seconds` 无法计算 | 18:38 那单停在路口 → 永久让路、整段没播报 |
| 它这一句**还要说多久** | 只能等满 8 s 上限或盲压成 core/name |

根因一句话：**两个插件都没有把"我正在说话"写成事实**。宿主 `api.audio.duck` 只压自己的播放器注册表，
压不到百步的 WebAudio 图（1.0.8 已确认），所以除了握手没有别的出路。

---

## 二、已查证的三项平台事实

1. **共享通道存在**：两插件同处一个 localStorage 分区。我们已在读
   `westplay.plugins.baibu.settings` 与 `baibu-cluster`，说明免新增权限即可互通。
2. **百步有现成的事实量**：`westplay-lane-voice.js` 的 `createVoicePlayer` 内
   `get busy() { return playing || queue.length > 0; }`，`playing` 在 `pump()` 置真、`play()` 的
   `finally` 置假——这正是"张嘴/闭嘴"，只是 ES 模块私有，跨插件取不到。
3. **百步文件的改动是安全的**：`.install/manifest.txt` 的 SHA-256 与磁盘文件逐一相符，
   但 `entry.js` / `baibu-cluster.js` / `lane-source.js` / `westplay-lane-health.js` 中
   **没有**任何读取或校验该清单的代码（grep 为空）→ 运行时不会自检失败，只会记录文件指纹。

---

## 三、协议（v1，两个键，单向各一）

| 键 | 写入方 | 值 | 读取方 |
| --- | --- | --- | --- |
| `wp-voice-busy` | 百步补丁 | `{"v":1,"at":<ms>,"busy":<bool>,"queued":<n>}` | 本插件 |
| `wp-coach-until` | 本插件 | `{"v":1,"at":<ms>,"until":<ms>,"kind":"<ClipKind>","form":"full\|core\|name"}` | 百步补丁 |

规则：

- **协议版本**：两侧都写 `v: 1`，读方校验 `v === 1`；不等于就当作没有信号、退回预测。
  这样"旧补丁 + 新插件"或"新补丁 + 旧插件"都只会降级，不会静默错判。

- **新鲜度**：`busy` 值超过 1500 ms 未更新视为无效（补丁未生效或百步已停），退回预测。
- **写入时机**：状态变化即写；`pump()` 每次进入写一次（覆盖"连续两句之间"的缝隙）。
- **让路**：`busy === true` → 不开口（`finish` 例外，见下）；`busy === false` → 立刻可播，
  **不再看预测的 holdUntil**（这是摆脱 change 假占麦的关键）。
- **反向礼貌延后**：百步 `pump()` 若读到 `until > now`，且队首 `priority >= 2`
  （lane / place / info / alert），延后 600 ms 重试，**累计上限 2000 ms**。
  `priority 0/1`（route / turn / camera / speed）**永不延后**——导航指令不能迟到。

---

## 四、阶段与产出

### 阶段 0 · 协议冻结
产出：本文档第三节。键名、JSON 结构、新鲜度、优先级白名单，先定死再写码。

### 阶段 1 · 百步补丁（可幂等重打）

产出 `westplay-plugin/tools/patch-baibu.mjs` + 根目录 `patch-baibu.cmd`。

改动点（`D:/rj/WestPlay/ui/plugins/baibu/westplay-lane-voice.js`）：

1. `createVoicePlayer` 内新增 `shareVoice()`：写 `wp-voice-busy`。
2. `pump()` 三处调用：队列空、`playing = true` 之后、`finally` 里 `playing = false` 之后。
3. `pump()` 开头新增礼貌延后（读 `wp-coach-until`，带 `deferredFor` 累计上限）。
4. `clear()` 里补一次 `shareVoice()`（队列被清空也要落一次 false）。

脚本要求：

- **幂等**：文件内埋 `/* ca-voice-lock v1 */` 标记，已存在则跳过并打印"已打过"。
- **版本指纹**：记录百步 `plugin.json` 的 `version`（当前 2.1.6）+ 补丁前后 SHA-256
  到 `baibu/.install/voice-bus-patch.json`；版本不符时报"百步已升级，需重打"并仍可执行。
- **可回滚**：首次打补丁前把原文件备份为 `westplay-lane-voice.js.ca-orig`；
  `patch-baibu.cmd --restore` 还原。
- **不碰** `manifest.txt`（运行时不用它，改了反而在卸载时制造差异）。

### 阶段 2 · 本插件侧

- `baibu.js`
  - `fact()`：读 `wp-voice-busy` + 1500 ms 新鲜度检查，返回 `{busy, queued, at}` 或 `null`。
  - `speaking()`：预测计算全部保留（`seconds` / `nextIn` 要继续供 `formFor` 用），
    但**判定结果以 `fact` 为准**：`fact.busy` → `{busy:true, reason:'baibu-voice'}`；
    `fact.busy === false` → `idle('baibu-clear')`（忽略尚未到期的 `holdUntil`）。
  - 新增 `shared()`：当前是否读到有效事实信号（供自检与界面）。
- `main.js`
  - 新增 `shareUntil(ms, kind, form)`，写 `wp-coach-until`；播完写 `until: 0`。
  - 用**自增序号**防串台：只有最后一次 `speak` 结束时才允许清零
    （否则新播报刚写的 `until` 会被上一条的 `finally` 抹掉）。
  - 启动时与运行中打印一行协作状态：
    `百步协作 已启用（事实信号）` / `百步协作 未生效，退回预测（如需启用请运行 patch-baibu.cmd）`。
    用变化时才打印，避免刷日志。
  - `ctx.voiceBus` 暴露给界面（**不写 `ui/app.js`**，你改界面时自己接一个角标）。
  - `BUILD` → `1.5.0`；`plugin.json` 同步。
- `audio.js`：不动（`sequenceFor` 的 form 已经够用）。

### 阶段 3 · 测试

`test/model.test.mjs` 新增：

1. `busy:true` 新鲜 → `speaking().busy === true`，`reason === 'baibu-voice'`，且**忽略** holdUntil 尚未到期。
2. `busy:false` 新鲜 → 判定空闲（即便 `change` 状态仍挂着、即便预测窗口未过）。
3. `busy` 值过期（`at` 早于 1500 ms）→ 退回预测，行为与 1.4.0 一致。
4. 无信号键 → `shared() === false`，`shouldYield` 走旧路径。

`test/host.test.mjs` 补一条：假宿主里注入 `wp-voice-busy` 后 `activate` 能识别，
且 `wp-coach-until` 在 `speak` 期间有值、结束后归零。

补丁脚本自测（`test/patch.test.mjs`）：在临时目录造一份假 `westplay-lane-voice.js`，
连续跑两次补丁断言第二次无改动；跑 `--restore` 断言字节还原。

### 阶段 4 · 抗更新（外部）

- 根目录 `install.cmd`（幂等）：确认 `plugins/coachannouncer/` 存在、数量抽查音频文件、
  若 `plugins.json` 缺 `coachannouncer` 则追加；已有则跳过并打印当前内容。

### 阶段 4b · 抗更新（自身升级）

我们自己的更新有两个已发生过的坑（11:41 实机跑旧包、12:52 `ui/app.js` 忘了同步），
以及一个还没踩的坑（协议结构漂移）。三条硬约束写死：

1. **不碰界面**：`ui/app.js`、`styles.css` 永不由部署脚本覆盖。
   判断规则：目标文件与源文件哈希不同且 mtime 更新 → 跳过并打印「保留你的改动」。
   这条比"记得别拷"可靠，因为人总会忘。
2. **不改身份**：插件目录名 `coachannouncer`、`APP_ID`、`plugin.json` 的 `id` 永不变——
   一改就丢全部设置、HUD 注册和 `westplay.plugins.coachannouncer.*` 下的所有键。
3. **单一版本源**：`plugin.json` 的 `version` 与 `main.js` 的 `BUILD` 必须相等，
   部署脚本先比对再复制，不等就中止（防止界面显示 1.4.0、实跑 1.5.0 这种事）。

部署方式：白名单清单（`files.json`：路径 + SHA-256）+ 逐文件 `cp` 后 `cmp`，
输出逐项 OK / 跳过 / 差异。**不做整目录覆盖**，避免把用户的界面改动和自定义音频冲掉。
- `README.md` 增两节：
  - 「语音协作（Voice Lock）」：协议、补丁作用、如何回滚。
  - 「升级后三步」：看构建号 → 看日志 `compatible=` / `宿主能力` → 看有无"百步协作未生效"。

### 阶段 5 · 实机验收

- 部署：`main.js` / `baibu.js` / `plugin.json` / `README.md`，逐文件 `cmp`。
- 打补丁后**彻底退出 `westplay.exe`** 再开（WebView2 模块缓存）。
- 日志验收清单：
  1. `百步协作 已启用（事实信号）` 出现。
  2. 至少有 3 条 `播报 … · 让路=baibu-voice`（证明让路依据换成了事实，不再是 `baibu-turn`）。
  3. `让路结束 · 可以说话` 之后 ≤1 s 内出现 `播报 …`（证明"一闭嘴就接"）。
  4. 终点段：`播报 finish（核心）` 与百步 `arrived` 不重叠（听感 + 时间戳差 > 0）。
- 30 分钟一单，人工听感确认 0 次重叠。

---

## 五、失败模式与回滚

| 情况 | 表现 | 处置 |
| --- | --- | --- |
| 百步升级覆盖补丁 | 读不到 `wp-voice-busy` → 自动退回预测 | 双击 `patch-baibu.cmd` |
| 补丁写入过频 | 日志正常、无感 | 只在状态变化 + pump 时写，实测频率 ≤ 4 次/句 |
| 宿主 duck 语义变化 | 音乐恢复时机异常 | 复核 `audio.js` 的 `releaseDuck`；必要时删掉推迟释放 |
| 真实想临时禁用 | — | 设置里 `voiceYield = never` 即绕过全部协作 |
| 补丁把百步弄坏 | 百步语音异常 | `patch-baibu.cmd --restore`，或用百步安装器重装 |

**回滚红线**：任何阶段出问题，只需还原 `westplay-lane-voice.js.ca-orig` 并部署回 1.4.0 的
`main.js` / `baibu.js`，两插件即回到当前状态，无数据迁移、无设置重置。

---

## 六、明确不做

- 不改 `ui/app.js` / `styles.css`（界面归你）。
- 不劫持 `window.Audio` / `HTMLMediaElement.prototype.play`：空间音效开时百步走
  `AudioBufferSourceNode`（`westplay-cab-voice.js` 的 `cabClip`），元素级钩子抓不到；
  上下文级钩子又无法区分"它的语音"与"宿主音乐"，误判代价是音乐被当导航。
- 不把报站音频塞进百步队列：耦合更深，且百步被卸载时报站会一起哑。
- 不改 `manifest.txt`：运行时无校验，改了只在卸载/升级时制造无意义的差异。
