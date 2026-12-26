# 客运报站 · WestPlay 车机插件 1.8.18

WestPlay 车机上的客运报站应用。一个 ES module 插件，不改 WestPlay；没装百步地图也能独立运行，装了百步地图才按需加一段可回滚的协作补丁（语音握手 + 百步 HUD 真实公里数，见「语音协作」）。

适配基准：**[WestPlay CN Vision](https://github.com/LucianLuu/WestPlay-CN-Vision) 3.1.2**（Windows x64，ETS2 1.62 / Coaches DLC）。

- 主屏有「客运报站」应用：看下一站、剩余距离、班次进度，调设置、试听
- 不打开应用也照常播报
- 与百步地图共用同一条路线；百步在报路口时，本插件自动让路
- 打了协作补丁后，百步导航 HUD、液晶仪表、语音播报里的距离与油量续航 / 里程表都按真实公里数显示

## 1.8.15 变化

- 适配 WestPlay CN Vision 3.1.2（12-24 发布）：核对 3.1.0 → 3.1.2 上游改动（车机「关闭车外音量削减」只改宿主向播放器/页面告知的 `outside`、安装包纯覆盖安装保留 `ui/plugins`、TruckersMP 首帧读玩家列表、地图渡轮距离、QQ/酷我/Apple Music、去掉自绘倒车画面），插件加载器、`plugin.json` 校验与 `api` 对象字面量均未变，无需改逻辑与百步补丁锚点；实机 3.1.2 启动 `compatible=true`，`宿主能力` 键集与 3.1.0 一致。适配基准更新为 3.1.2。

## 1.8.14 变化

- 修复多段班次换段（站点表递减 4→3→2→1）仍被当成新行程并重播欢迎语（实机 12-24 12:16 / 12:29 / 12:43）：同一订单判定不再要求站数相等（`route.coachStops` 是剩余站点表，换一段会递减），改为站数不变多、段号不回退、段数不变、终点不变；欢迎语整单只播一次，不再每站重播并把刚排队的到站播报丢掉。
- 修复到站广播在距站 61–80 m 被当场丢弃（实机 12-24 12:16 塔林站距 71 m 没播 arrive）：排队有效期与入站判定统一为 80 m；放弃日志写明具体原因（`已换站` / `已过站` / `距站变远（Nm）` / `已进站`）。
- 修复段信息晚到（段=0/0 补全成 1/5）后同一站 next 重复播报（实机 12-24 12:06:19 与 12:06:25 相隔 6 秒两次「下一站 tallinn」）：段补全时迁移去重键与排队项。
- 修复欢迎语带途经站播完后 next 立刻起播却被记成「排队 32.8s 未播」的假告警：排队超时从「入队 / 上一条播完」的较晚者起算。
- 修复路线重排瞬间 `routeShown` 滞后导致距离从 1.5 km 掉成 376 m（map 估算）再跳回的抖动（实机 12-24 12:26:12-14）：同一段内沿用上一帧轨迹距离最多 1.5 秒，换段/超时立即回落。

## 1.8.13 变化

- 修复多段班次换段（1/2 → 2/2）被当成新行程（实机 12-23 13:01:39 到站后）：`main.js` 新增同一订单判定，同一单换段不再先 `tick(null)` 收口，不再误报「行程结束」、重播欢迎语或用旧路线 0 m 残影误触发到站；由 `announcer.js` 的换段挂起等新路线（`换段等新路线` / `换段新路线已到`），欢迎语整单只播一次。
- 修复片段自然播完瞬间被百步开口时重复记「让位：百步开口，播报暂挂」（实机 12-23 12:23:42-43 两行之间没有「让位结束」）：让位判定前先看 `audio.ended`，已播完的片段不再 pause 记日志。
- `真实公里 轨迹` 日志改为 ±100 m 迟滞去重：实机 12-23 12:32:13-15 宿主重算路线时同一 162 段 10244 m 重复、10244→10273 m 抖动不再连打 3 行。

## 1.8.12 变化

- 修复段信息晚到被当成换单（实机 12-23 11:34:36：行驶到距终点约 193 km 时 `schedule.stages` 才非空，段从 `0/0` 补成 `1/1`）：`main.js` 的同一腿判定把「段未知」与「第 1 段」视为同一腿补全，不再误报「行程结束」并重播欢迎语；`announcer.js` 同步保留已播去重 / 排队状态，补全只记 `欢迎语 同单换路线不重播`。
- 修复百步协作掉线期间每 250 ms 重复记一行「百步协作 信号中断 · 退回预测」（实机 12-23 11:31:57 连打 4 行）：`checkVoiceBus` 改按归一化后的状态判定变化，掉线期间只记一行；信号恢复统一记 `百步协作 已启用（事实信号）`。
- 完整字段诊断改为行程稳定 600 ms 后再打一次：换单交接瞬间「旧路线 + 新 coach」闪出的假行程（实机 12-23 11:32:01 的 athens 0 m）不再消耗掉本次启动唯一一次 `站表字段 / 站表值 / 顶层字段` dump，真行程稳定后照常补打。
- `真实公里 轨迹` 日志按 100 m 分桶：宿主重算路线时同一 189 段在 16274↔16340 m 之间抖动不再连打多行。

## 1.8.11 变化

- 适配百步地图 2.1.8 升级：重校协作补丁全部锚点（语音播放器重写后的 `clear / pump`、语音指南的 `stepIdentity / aheadDistance`、HUD 语音输入与仪表数据字段、液晶仪表变道/路口放大图、变道提示迁到 `westplay-lane-planner.js` 的 `adviceFrom`），`TESTED_BAIBU_VERSIONS` 更新为 `2.1.8`；真实公里数适配 `routeShown.active`，并补充靠边 / 并线提示的真实米数换算。
- 补丁标记升级：语音 `ca-voice-lock v6`、HUD `ca-real-dist v6`、液晶仪表 `ca-real-dist-cluster v5`、车道视图 `ca-real-dist-lanes v2`（目标文件 `westplay-lane-planner.js`）；旧补丁仍会先从 `.ca-orig` 还原后升级。

## 1.8.10 变化

- 修复路线重算时 `state.route` 短暂为空被当成行程结束、导致欢迎语和下一站重复播报（实机 12-22 20:00:45 空档约 0.26 秒）：`main.js` 对无路线加 1.5 秒宽限，空档内路线回来且仍是同一腿（同单 / 同段 / 同目标站 / 同终点）则沿用原状态；空档期间换段或换单先收口旧行程再处理新行程；超过宽限仍无路线才记「行程结束」并清空。
- 修复换路线首帧沿用上一条路线实测比例导致距离放大约 4–5 倍（实机 12-22 20:04:29 `30095m(scale)` → 0.77 秒后 `7225m`；20:12:41 `130799m(scale)` → 0.26 秒后 `24816m`）：路线指纹改用含几何的 `routeKeyOf`（`route.id` 为空串或重算换几何也能识别），换路线时重置本路线实测比例并跳过区域记忆首帧；区域记忆改为 10 km 格 / 最多 64 格 / 存储结构 v2，旧 v1 记忆自动忽略。
- 播报途中让位恢复加 500 ms 静默迟滞：百步句间空隙约 0.1 秒时不再放开又立刻暂挂，避免碎片音（实机 12-22 20:03:09）。
- 欢迎语播报日志改为 `播报 welcome · 开往=… · 途经=…`，不再混入当前腿的 `站=… / 距=… / 第 x/y 站`。

## 1.8.9 变化

- 让路日志去重：播报前的让路统一由 `main.js` 的 `让路开始 · 原因 · 它正在说/有待播/下一句 Ns` 与 `让路结束 · 可以说话` 记录（`auto` 模式按百步状态，`always` 模式按百步是否在跑且语音开着），删掉状态机里重复的 `让路：原因` 一行；`让路超时：不再等，直接播`、`到站优先 · 不让路（…）` 与 `播报` 行的 `让路=` 字段保留。「让路」（播报前等待）与「让位」（播报中暂挂）含义不同，保持不变。

## 1.8.8 变化

- 播报日志审查修复：播放层提前返回（片段缺失 / 播放失败 / 播放被拒）不再被当成正常播完，补一行带类型与站名的 `播报失败 …`；`让路` 字段不再误导含义——到站优先写 `让路=否(finish-first)`，等超时写 `让路=超时(baibu-voice)`，单独的等待行区分 `让路超时：不再等，直接播` 与 `到站优先 · 不让路（…）`；被静音 / 关自动 / 行程结束 / 卸载丢弃的排队播报补 `播报丢弃` 一行（谁、为什么）；`让路开始 / 让路结束` 每帧判定，不再依赖有没有排队播报；`排队 … 未播` 改为每条只打一次，不再依赖 250 ms 时间窗；`播报` 行新增 `等=` 排队时长，按余量压缩时补一行 `余量 …` 说明；`播报放弃` 写明 `已换站` / `已过站或已进站` 并带站名，`播报替换` 写站名而非节点号，距离未知写 `距=未知`；欢迎语挡下首站 `next`、路线清空（`行程结束`）都留一行。
- 让路状态每帧询问百步一次（`auto` 模式、自动播报开启且游戏画面在前台时），跨过播报窗口的判定不再只在有排队播报时更新。

## 1.8.7 变化

- 修复多段班次欢迎语被首站 `next` 替换而没播的问题（实机 12-22 19:41：百步在说话时欢迎语排队，随后 `播报替换 welcome → next`）：排队中的欢迎语不再被 `next` 顶掉；被挡下的首站 `next` 留到欢迎语播完后按有效期补播。
- 修复同一订单行程信息补全后欢迎语重播（实机 12-22 19:42：段数 `0/0` 补成 `1/3` 被当成新订单）：欢迎时段数未知时也按同一单归属，信息补全不重播。

## 1.8.6 变化

- 起始播报（欢迎语）增加途经站播报：多段班次播「本车开往<终点>的长途客车，途经 A、B」再进入安全提醒。途经站优先取 `schedule.stages` 当前段到末段之前各段终点；宿主没下发 `stages` 时按 `route.coachStops` 中间站节点坐标经城市坐标表 / 地图地名兜底（日志 `途经兜底 站=…`），查不到名字、与终点同名或重复的站跳过。新增音频片段 `welcome.via.before.ogg` / `welcome.via.sep.ogg` / `welcome.via.after.ogg`（同音色克隆，可用 `custom/audio/parts/` 同名覆盖）；无途经站时仍用原 `welcome.before` / `welcome.after`。

## 1.8.5 变化

- 修复起始播报（欢迎语）目的地不对：欢迎语「本车开往 X」改为说整条线路的最终终点，而不是当前这一腿的下一站。`schedule.stages` 存在时取最后一段终点；宿主没下发 `stages` 时（实机 12-22 19:28 特雷勒堡→哥本哈根→欧登塞→不莱梅 3 段班次 `schedule=null`）按整条路线末端节点坐标经城市坐标表 / 地图地名兜底（日志 `终点兜底 城市=… 显示=…`）。多段班次目的地与下一站不同时，首站 `next` 不再被当成欢迎语的重复信息吞掉；单段直达 / 最后一段仍省掉重复的 next。

## 1.8.4 变化

- 修复换段竞态误播下一段 `approaching`：宿主先推进段号、路线还是上一段旧路线时挂起距离判定（日志 `换段等新路线` / `换段新路线已到`，10 秒超时兜底恢复），不再把旧站旁的距离当成新段站报到（实机 12-22 18:50：柏林换段后提前播了罗斯托克 460 m，实际 78 km）。旧站快照改为进入 80 m 就记，不要求先停稳。
- 修复换段前到站漏播 `arrive`：上一段已进站但到站播报还没播（滚动进站、换段瞬间、或换段时正好暂停）时，换段后按旧站快照补播一次（日志 `补播到站 arrive · 站=… · 换段前已进站`，并使用旧站距离/站序），随后新路线照常播 `next`。

## 1.8.3 变化

- 修复到站播报被行程结束掐断尾句：终点停稳后游戏会很快清空路线进结算画面（实机 12:29 `finish` 全长约 13.4 秒，10.6 秒时路线已清空），此前路线清空一律立刻停声。现在路线清空时若正在播的是 `finish` / `arrive`，不做停声、让它正常播完；欢迎语等其它播报在行程结束时仍照旧立刻停声。

## 1.8.2 变化

- 界面抗糊（低分辨率车机屏 / 游戏内车机贴图下更易读）：去掉 `-webkit-font-smoothing: antialiased`（小字不再发虚）；大号距离数字字重 300 → 400、站名/主体保持 600；次要文字统一提亮（`--ca-dim` #b1b1b1 → #c9c9c9、`--ca-faint` #797979 → #9d9d9d、描边 #3f3f3f → #454545、强调 #97c459 → #9fd063）；各档小字号整体上调约 0.06–0.08em（eyebrow / 班次 / ETA / 路线轨标签 / 统计标签 / 设置说明 / 诊断与提示条）。

## 1.8.1 变化

- 修复游戏暂停（如公交站面板点「下车乘客」、打开菜单时游戏会短暂暂停一两秒）会掐断正在播放的语音播报：暂停现在只拦新播报，正在播的那条照常播完，排队中的等恢复后按有效期照常判定；「游戏画面不在前台（`gameShown=false`）/ 关闭自动播报」仍然立刻停声。日志相应区分「游戏暂停 · 不发起新播报（正在播的照常播完）」与「静音 · …」。

## 1.8.0 变化

- 百步升级自愈提示：百步在跑但读不到协作事实信号（多半是百步升级覆盖了补丁）时，主屏显示「百步语音协作补丁未生效（百步可能已升级）· 重跑补丁后重启 WestPlay」提示条，设置页「状态」卡片同步提示；日志写「百步可能已升级，重跑补丁」。
- 补丁脚本：指纹记录百步版本，检测到百步版本变化时自动校验备份后还原再重打并刷新指纹；备份缺失 / 指纹不一致拒绝写入（退出码 4）；对不在锚点快照列表里的百步版本提示「未经锚点快照测试」。
- 真实米数区域记忆：行驶实测比例按 100 km 区域格持久化（最多 24 格），同区域冷启动直接沿用，英国 15 / 城市 3 不用再等行驶约 40 m；本路线第一个实测样本直接替换记忆值，地图清单 `scale` 仍优先。距离来源新增 `saved`。
- 应用内诊断卡片：设置页新增「状态」分组（百步协作、百步状态、距离来源、当前比例、最近播报、让路原因）。
- 分类播报开关：设置页「播报」分组可单独开关下一站 / 即将到站 / 终点预告 / 中途到站 / 终点到达（`kinds`）。
- 多站班次诊断采样：多站班次的完整诊断里记录 `schedule.stages`、`route.coachStops`、`coach.coachStops`、`route.coachAnchors` 原始值（`diag=true` 每单都记）。
- 用户自定义语音包：插件目录 `custom/` 下的同名 `.ogg` 覆盖内置片段，覆盖升级时保留。

## 1.7.5 变化

- 卸载修复：从 Windows「设置 → 应用 → 安装的应用」卸载时，语音协作、导航 HUD（`entry.js`）、液晶仪表（`baibu-cluster.js`）与车道视图（`westplay-lanes-v3.js`）四个已打补丁的文件全部还原；逐文件校验备份指纹，指纹不一致则跳过并保留备份。还原清单与 `patch-lib.mjs` 的 `PATCH_FILES` 同源。
- 覆盖升级改为暂存目录整体替换，升级失败时旧插件保持原样、升级成功后不残留旧文件；补丁写入改为逐文件临时写 + 重命名，多文件任一失败即回滚本次已写文件与指纹。
- 去掉写死的开发机路径：补丁 / 登记脚本改用与安装器共用的定位（`WESTPLAY_DIR` → 注册表 → 常见路径扫描）；`patch-baibu.cmd` 的 `--dry` / `--restore` 透传全部参数。
- 新增安装 / 卸载 / 回滚测试；移除隐藏设置 `duckMusic` 与未读取的 `deadline` 字段；修正过时注释。

## 1.7.4 变化

- 百步语音播报里的距离数字统一为真实米数：转向 / 到达 / 长路提示、沿途地点播报、收费站提前提示阈值、开始导航「全程约 N 公里」与「距离目的地还有 N 公里」都改用真实几何距离；`entry.js` 计算 `realGps` 与真实剩余公里传给语音指南。
- 百步液晶仪表底部里程表与燃油续航改用真实公里：仪表数据附带当前实测比例 `realScale`，里程表按行驶增量与当地比例累计（区域切换不跳变），续航按剩余路程游戏/真实比例换算；HUD 油量告警「续航约 X」同步改用真实公里。
- 补丁标记升级：语音 `ca-voice-lock v4 → v5`、HUD `ca-real-dist v4 → v5`、液晶仪表 `ca-real-dist-cluster v3 → v4`；旧补丁自动从 `.ca-orig` 还原后升级。

## 1.7.3 变化

- 修复百步服务区 / 收费站 / 休息区 / 加油站卡片仍显示游戏模拟公里的问题：HUD 卡片与详情卡片直接使用路线折线真实米数，液晶仪表服务区卡片 `restStop.metres` 同步改用真实米数，收费站提前提示与近处卡片也改用车道视图真实米数。
- 修复百步变道提示距离仍显示游戏模拟米数的问题：车道视图 `adviceFrom` 额外输出真实几何米数 `realDistance`（原 `distance` 保留给报站让路预测），HUD 与液晶仪表显示时优先使用，缺该字段时按剩余路程比例回退。
- 修复百步路口放大图出现时机与到站「即将」阈值仍按游戏米数判断的问题：HUD 与液晶仪表改按真实米数 800 m / 320 m 触发路口放大图，到目的地「即将」按真实 15 m 判断。
- 补丁标记升级：HUD `ca-real-dist v3 → v4`、液晶仪表 `ca-real-dist-cluster v2 → v3`，新增车道视图补丁 `ca-real-dist-lanes v1`（`westplay-lanes-v3.js`，指纹 `lanes-real-patch.json`）；旧补丁自动从 `.ca-orig` 还原后升级。

## 1.7.2 变化

- 修复百步转向卡片（“↑ 16 公里”这类下一转向距离）仍显示游戏模拟公里的问题：`entry.js` 新增按路线折线到转向节点的真实米数换算，导航 HUD 的转向卡片、路口放大图距离文本与无障碍标签改用真实距离；`wpClusterFeed` 额外写入 `realDistance`，液晶仪表 `baibu-cluster.js` 的转向卡片优先显示 `realDistance`（到目的地附近保留「即将」）。
- 补丁标记升级：HUD `ca-real-dist v2 → v3`、液晶仪表 `ca-real-dist-cluster v1 → v2`；旧补丁会从 `.ca-orig` 还原后自动升级，原有游戏米数 `distance / left / minutes` 字段保留给语音预测和车道视图 `gpsScale` 使用。

## 1.7.1 变化

- 修复百步液晶仪表（`baibu-cluster.js`）剩余距离/剩余时间仍显示游戏模拟公里的问题：`entry.js` 的 `wpClusterFeed` 额外写入真实字段 `realLeft / realMinutes / realArrive`，仪表页行程显示优先用它们；原有 `left / minutes / arrive` 保留（车道视图的 `gpsScale` 仍按游戏米数计算）。
- 百步补丁改为三个文件：语音 `westplay-lane-voice.js`、导航 HUD `entry.js`、液晶仪表 `baibu-cluster.js`；HUD 补丁标记升级为 `ca-real-dist v2`（已打 v1 的机器重跑补丁会自动从 `.ca-orig` 还原后升级），新增液晶仪表标记 `ca-real-dist-cluster v1` 与指纹 `cluster-real-patch.json`。

## 1.7.0 变化

- 修复开启「新单欢迎语」后欢迎语被首站 `next` 打断或替换的问题：欢迎语第一句「本车开往 X」与首站「下一站 X」是同一信息，首站 `next` 不再触发（也不会在百步正在说时替换掉排队中的欢迎语），欢迎语完整播完；到站预告、即将到站等更急的播报仍可正常让位。
- 欢迎语不再被预测精简：即使百步预测几秒后要开口，`welcome` 也保持完整形态（前句 + 站名 + 安全提醒尾段），撞上时由播放层暂挂让位、说完续播（实机 11:50 仍被 `nextIn` 压成 `welcome(核心)`）。

## 1.6.15 变化

- 百步地图协作补丁新增「真实公里数 HUD」：导航 HUD 的剩余距离与剩余时间改用真实公里数（与「客运报站」同一口径），不再显示游戏放大的模拟公里（例如 862 公里 / 11 小时22分钟 → 约 45 公里 / 40 分钟）；补丁同时支持 `--restore` 还原，百步升级后重跑补丁即可。

## 1.6.14 变化

- 修复双击安装器 exe 时会同时出现一个控制台/终端窗口和安装界面的问题：外层进程改为无窗口方式拉起图形界面后立即退出，桌面上只保留安装窗口；带命令行参数的调用与 `patch` 子命令行为不变。

## 1.6.13 变化

- 安装器界面大改：改用插件车机界面的设计语言——全深灰单栏窗口、草绿状态点缀与白底主按钮，不再沿用参考图的「深色路线左栏 + 白色右栏」双栏结构。
- 安装目标信息合并为一张卡片（WestPlay 目录与版本、欧洲卡车模拟 2 运行状态、百步地图状态，可点「更改」选择目录）；4 个安装步骤改为公交站点线路图 + 步骤列表，安装进度、完成与失败都在同一窗口内切换，失败可重试或返回。

## 1.6.11 变化

- 安装器 exe 双击改为图形化安装界面（随后在 1.6.13 整体重做为车机深色风格）；不带参数双击走图形界面，带参数时仍是原命令行流程，`patch` 子命令不变。

## 1.6.10 变化

- 到站播报 `finish` 即使百步确实在忙、或等「已到达」提示超时后也保持完整播报（不再压成 `core`）：到站类统一不让路、不精简，撞上百步时由播放层暂挂让位，它说完接着播。

## 1.6.9 变化

- 修复到站播报 `finish` 尾句被整段跳过：百步事实信号为「可播报 / clear」时不再按预测的 `nextIn` 压成 `core`，只有百步确实在忙（含等到达提示超时）才精简，否则完整播「前句 + 站名 + 尾句」。

## 1.6.8 变化

- 修复把导航途经点当成客运站的问题：`state.routeStops` 实机是导航途经点（含加油站与路线起点节点 0，不是站表），不再作为站表来源；同时忽略站表里的节点 0（路线起点）。此前中途拐进加油站会按途经点误报终点预告，重算路线后在加油站恢复行程会把节点 0 当到站（距 0 m 直接播 `arrive`）。

## 1.6.7 变化

- 修复中途停靠加油站（游戏重新规划路线）时同一站被当成新站再播一遍：去重键改用目标站身份（段号 + 段目标 + 剩余站数），同腿绕路重算保留已播记录，只有换段/换单才清空。

## 1.6.6 变化

- 事实信号（`wp-voice-busy` 的 `baibu-voice`）生效时，让路等待上限从 8 秒放宽到 15 秒：百步连播复合提示超过 8 秒时不再「超时起播、立刻被暂挂」，等它说完再播。
- 日志「让路开始」在事实信号下改为输出「它正在说 / 它有待播」，不再显示误导性的「它下一句 未知」。

## 1.6.5 变化

- 安装完成后在 Windows「设置 → 应用 → 安装的应用」登记「客运报站」，可直接从系统设置卸载；卸载时自动还原百步地图语音协作补丁、移除 `plugins.json` 登记、删除插件目录并清理卸载项与临时脚本。
- 卸载脚本写入 `%LOCALAPPDATA%\CoachAnnouncer\Uninstall.ps1`，重装/升级会自动更新。

## 1.6.4 变化

- 移除「仪表小条」HUD 及设置页对应开关：不再向宿主注册 `api.dashboard.overlay`，删除 `ui/hud.js` 与 HUD 样式；语音播报、主屏应用与其他设置照常。
- 自 1.6.4 起 Release 资产文件名带版本号：`CoachAnnouncer-Setup-v<版本号>.exe`（本地构建产物仍为 `CoachAnnouncer-Setup.exe`）。

## 1.6.3 变化

- Release 资产改为直接提供单个 `CoachAnnouncer-Setup.exe`（不再打包 zip）；安装步骤改为只下载并双击 exe。插件运行逻辑无变化。

## 1.6.2 变化

- 仅发布流程与文档：Release 页正文由 `CHANGELOG.md` + `tools/release-notes.mjs` 自动生成；插件运行逻辑无变化。

## 1.6.1 变化

- **真实米数不再依赖打开百步/地图页**：宿主有 `api.map` 但地图页未打开时先用默认比例 19 回退，行驶后切换实测比例，打开宿主地图页后再升级为精确折线里程。

## 1.6.0 变化

- **单文件安装器**：`CoachAnnouncer-Setup.exe`（Node SEA）内嵌插件运行时文件与安装/补丁逻辑，免 Node.js；替换成插件自己的图标（不再是 Node 的绿色六边形）；同一个 exe 支持 `CoachAnnouncer-Setup.exe patch --restore` 等补丁子命令。
- **真实米数切换**：主屏新增「距离：真实 / 游戏」按钮，设置页「显示」新增「真实米数」开关，持久化为 `realDistance`；关闭后界面、HUD、剩余时间、提前量和播报阈值改用游戏原始米数。
- **架构收口**（阶段一）：抽出 `config.js`（时长表/`reachOf`/设置默认值与范围）、`coop.js`（协作键名/协议/写端令牌）、`diag.js`（行程诊断）；站名兜底缓存并入 `places.js`；`main.js` 只留装配。
- **工程化**（阶段二）：`tsc --noEmit`（strict `checkJs`）接入 CI；版本号以 `plugin.json` 为唯一来源、`version.js` 由 `npm run version:sync` 生成；诊断字段默认只本次启动第一单打一次（`diag=true` 每单打印）；CI 增加 Windows 打包与 exe 冒烟。
- **诊断增强**：新增 `站表值` 一行，打印 `route.coachStops` / `coach.coachStops` / `route.activeEnd` / `coach.activeEnd` / `routeStops` 的实际值。
- **阶段三落地**：`npm test` 增加音频覆盖校验（坐标表 223 城全部有站名音频、文件名在白名单内）。中间站站名仍待实机多站数据确认后再做。

## 界面

实机是 1280×898（内容区 1093×866），单栏，从上到下五段（800×480 同样适配）：

```
下一站 · 第 1 站 / 共 3 站        ← eyebrow：这一步干什么；快到时变「即将到站」带绿点
法鲁                    5.6 km    ← 站名 / 剩余距离（同行，一次注视读完）
阿尔赫西拉斯 → 法鲁      约 4 分钟
●━━━━━◉────○──────◇     ← 路线轨：绿条按本腿剩余距离前进，白点是当前位置，中间站只画刻度
阿尔赫西拉斯   法鲁      终点
[当前速度][本段][语音协作]        ← 三格统计，永远贴底
[暂停播报][试听这一段][提示音][距离：真实]
```

- 配色是中性深灰 + 单一草绿（取自设计稿取色）：底 `#1f1f1f`、卡片 `#292929`、描边 `#5a5a5a`、字 `#ffffff`、次要 `#e0e0e0`、弱化 `#b8b8b8`、强调 `#9fd063`；全部集中在 `.ca-app` 的 `--ca-*` 变量里，换主题只改那一组
- 车机贴图可读性（1.8.18）：实机画面是低清贴图 + 倾斜视角，小字先糊。字号阶梯整体抬一档——基准 `clamp(20px, 3vmin, 34px)`（898 高约 27px，原 24px），分组标题 .68→.78em、行标签 / 数值 / 下拉 .78→.86em、说明 .70→.80em、eyebrow .78→.86em、leg / eta / 路线标签 .72–.74→.82em、统计标签 .78→.84em；字重 400→500 起步（Windows 下微软雅黑 500 仍落 Regular，真变粗靠标签 600、标题 / 分组 700）；次要字 `#c9c9c9→#e0e0e0`（对底约 12.6:1）、描边 `#454545→#5a5a5a`
- 主操作按钮是**白底深字**（不是绿底），绿色只用于状态、路线和滑块，不当大色块
- 进入提前播报距离后主屏切到「即将到站 / 即将到达终点」：eyebrow 变绿带呼吸圆点、距离数字转绿、「下一站」节点光环呼吸；游戏暂停时 eyebrow 转琥珀；待命时统计里的「—」降为弱色
- 「距离：真实 / 游戏」按钮用淡绿描边底标出当前档位；路线轨的绿色进度条按本腿剩余距离增长，白点标记当前位置，到站时落进「下一站」节点；中途绕路变远时进度小幅回退
- 距离 = 大字主体；剩余时间由 `metres / speed` 估算，速度低于 2 m/s 不显示
- 当前速度超过限速（同样按 m/s 换算成 km/h）时数字转琥珀色
- 语音协作状态分色：**可播报**绿、**让路中**琥珀、**不让路**白
- 视觉细节：统计卡与按钮配同风格内联 SVG 线条图标（无 SVG 能力时退回纯文字）；滑块自绘（走过的一段填绿、白芯绿环拇指），下拉框自绘暗色箭头；背景极轻纵向明暗过渡，卡片与白底主按钮带轻微渐变和投影
- 设置页：宽屏（≥1000px）两栏（左：声音 + 播报；右：显示 + 诊断），头部吸顶「完成」（实心底，不用半透明磨砂）；窄屏自动落回单栏。原「状态」6 行诊断收进默认折叠的 `<details>`「状态 · 排错用」，点开才显示（大字后两栏仍能一屏装下，排错截图时展开即可）；标签列宽 130px，「提前播报距离」改为「提前距离」，提示文案压到单行；开关、滑块随基准字号同比放大
- 不显示 slug、`baibu-turn`、音频文件名这类调试字段；让路状态只写「让路中 / 可播报 / 不让路」

## 装在哪

仓库根目录的 `install.cmd` 会调用 `tools/install.mjs` 自动完成下面两步（复制 + 登记，可选打百步补丁）；
Release 直接下载的 **`CoachAnnouncer-Setup-v1.8.18.exe`** 是单文件版（Node SEA，内嵌本目录运行时文件与安装/补丁逻辑），
双击弹出图形安装界面，确认输出目录后点「安装」即可完成同样流程，**不需要另装 Node.js**；也支持 `CoachAnnouncer-Setup-v1.8.18.exe patch --restore` 等补丁子命令。
安装后会在 Windows「设置 → 应用 → 安装的应用」登记「客运报站」，可直接从系统设置卸载。
源码目录开发时可 `npm install && npm run build:exe` 构建 `westplay-plugin/build/CoachAnnouncer-Setup.exe`（约 91 MB）；Release 上传时重命名为带版本号的 `CoachAnnouncer-Setup-v<版本号>.exe`。
也可以手工放置：

```
<WestPlay 安装目录>\ui\plugins\plugins.json      → ["baibu","coachannouncer"]
<WestPlay 安装目录>\ui\plugins\coachannouncer\    → 本目录
```

`plugins.json` 的元素是**目录名**，必须匹配 `/^[a-z0-9][a-z0-9_-]{0,63}$/`。
`plugin.json` 的 `id` 必须等于目录名，`api` 必须严格为 `1`，`version` 必须是字符串，缺一项整包不加载。

## 数据

游戏 `distances` 给的是按区域比例（欧陆 19、英国 15、城市 3）放大的“模拟公里”：

```
游戏米数 = distances[routeNext] − distances[下一站节点]
```

界面、剩余时间和到站提前量用的是**真实公里数**（1.5.11 起，与百步 2.1.8 同一口径）：
地图几何沿路线到下一站的实际米数，由 `realdistance.js` 计算，优先级如下：

1. **路线折线**：宿主地图 `routeShown`（与 `state.route` 同一条线）上，车当前位置 `locate(telemetry.x, telemetry.z)`
   到下一站节点 `alongOf(node.position)` 的差值——天然按区域，最准；
2. **行驶实测比例**：拿不到折线时，用导航剩余米数的减少量 ÷ 车实际移动的几何米数（≥40 m 采样，EMA）除回；只对当前路线有效，换路线时重置；
3. **地图清单 `data.scale`**：地图页开过、能读到清单时；
4. **区域记忆**：同一 10 km 区域格上次实测到的比例（宿主 storage 的 `realScale`，v2 结构，最多 64 格），
   冷启动直接沿用，英国 15 / 城市 3 这类非默认区域不用再等行驶约 40 m；本路线第一个新实测样本直接替换它；
   换路线（换段 / 重算 / 换单）时跳过区域记忆首帧，避免把城内实测的 3 倍比例用到下一段城际长路线；
5. **默认比例 19**：地图页还没开过但宿主持有 `api.map` 时先用（与百步同一口径），
   不再要求先打开百步/地图页才能看到真实米数；
6. **宿主完全没有地图**（连 `api.map` 都没有）：保留旧行为，不做猜测。

打开百步或宿主地图页后会从"默认/实测比例"升级为精确的路线折线里程（启动日志里 `真实公里 轨迹 …`）。

`readTrip` 返回的 `metres` 是真实米数，原始游戏米数留在 `gameMetres`，来源在 `metresSource`
（`track` / `scale` / `map` / `saved` / `default` / `game` / `passed`），行程日志写 `距=…m(来源)`。
主屏操作栏的「距离：真实 / 距离：游戏」按钮（或设置页「真实米数」开关）可即时切换：
关闭后 `readTrip` 不注入真实距离，界面、剩余时间、提前量和播报阈值都改用原始游戏米数；
切换立即生效并写入 `api.storage`，重启后保持。
不用站点坐标算距离；站节点坐标只用来在折线上找里程。

站表优先级：`route.coachStops` → `coach.coachStops` → `activeEnd` → 路线末端。
`state.routeStops` 是导航途经点（实机出现过加油站节点与路线起点节点 0），不是客运站，已排除；站表里的节点 0（路线起点）也会被忽略。
没有站表时退化为「只报终点站」，日志会写明 `fallback`，不会整趟静默。

站名只认 `schedule.stages[currentStage]`：

```
target     = bus_stop.city.olhao  → olhao（与 audio/stations/olhao.ogg 同名）
targetName = 奥良                  → 界面显示
```

拿不到就显示「第 N 站」，不猜。

## 与百步地图

1. **路线同源**：两边都读 `state.route` 的 `coachStops / routeNext / distances`，画的是同一条线、同一个下一站。
2. **语音让路（1.5.0：先看事实，再谈预测）**：
   打了协作补丁后，优先读 `localStorage['wp-voice-busy']`——那是百步 `player.busy`（`playing || queue.length`）
   的直出，**它说在说就在说，它说闭嘴就立刻能播**，不再靠秒数猜。信号超过 1500 ms 没更新
   （补丁没打 / 百步升级覆盖 / 百步已停）才退回下面的预测。协议与补丁见「语音协作」一节。
   预测路径的细节（仅在无信号时生效）：读 `localStorage['westplay.plugins.baibu.settings']` 的 `voice`。
   **读不到就按"开"处理**——百步只在用户改过设置时才落盘（`entry.js` 第 94 行），从没改过就没有这个键，
   而它的默认值是开着；当成关着会永远不让路（1.1.2 及之前实机日志里满屏 `让路=baibu-unknown` 就是这个坑）。
   开着时再用 `baibu-cluster` 的 `distance / speed / change` **算出它张嘴的那几秒**。
   百步的播报时机是秒数驱动的（`far 40 / near 14 / now 4` 秒），所以跨过这三个门槛就是它开始说话的那一刻，
   比"距路口 250 m 内就算占麦"准得多——后者在 50 km/h 是 18 秒、90 km/h 是 10 秒，窗口随车速飘。
   让路最多等 8 秒，期间一安静就播、不等满；打了协作补丁且事实信号表明百步真的在播时放宽到 15 秒，
   等它把复合提示说完再播（实机 11:52：`让路开始 · baibu-voice · 它正在说` 8 秒后超时起播又被暂挂）。
   **说多长不看等了多久，看还来不来得及**（见下）。
   **距离兜底也按边沿算**：车速缺失时退回 `distance < TURN_WINDOW_M` 判定，但只在"刚进入范围"那一下占麦。
   车停着时 distance 不变，每 tick 续 4 秒会变成永久让路（实机 18:38：`让路开始 · baibu-turn · 它下一句 未知`
   之后再没有`让路结束`，整段没播报）。
   **变道提示按边沿算**：cluster 的 `change` 是状态（要变道就一直挂着），只在它出现或变化时占麦 2.5 秒，
   否则每 250 ms 续一次就变成全程占麦——1.1.3 实机里"报站老被推迟"就是这个。
   **时长是实测的**：百步 xiaoxiao 包 far 2.1 s（带路段 3.9 s）、near 6.5 s、now 1.8 s；
   我们自己的 next 1.8 s、approaching 9.7 s、terminal_soon 8.9 s、finish 13.1 s。

   播报有三种长度，按"余量"选，不按"等了多久"选：

   | 形态 | 内容 | 时长 |
   |---|---|---|
   | `full` | 前句 + 站名 + 后句 | 6–13 s |
   | `core` | 前句 + 站名（去掉客套尾段） | 1.5–4.8 s |
   | `name` | 只站名 | 0.7 s |

   - 它马上要开口 → 选"能赶在它前面说完"的最长形态（`它 1.2s 后开口，approaching 只报站名`）；
     **例外（1.5.10）**：`approaching` 与 `arrive` 不再压成光站名——快到站时只剩一个地名听不出是"即将到站/到了"
     （实机 13:38：距站 467 m、百步 2 s 后要报环岛，结果只播了 0.7 s「比利亚雷阿尔」）。
     `approaching` 至少说 `core`（"各位旅客，车辆即将到达，[站名]"），`arrive` 永远 `full`；
     百步真开口时播放层会暂挂让位、它说完接回，不必提前砍。
   - 它一时不开口 → 看自己还剩多少路：余量 > 完整时长 + 3 s 就完整播，否则 `core` / `name`。
   - **旧规则"等超过 3 秒就压成只播站名"是错的**：实机 14:05 在距终点 499 m、还有三十多秒的地方，
     仅因等了 3.8 秒就把 `terminal_soon` 压成一声"拉科鲁尼亚"，既没说清什么事，也没换来任何好处。
3. **到站提示单独识别**：百步的 `turn.*.arrive`（前方 50/100/…/20 km 到达目的地）和 `arrived`
   是**按距离**报的，不在 40/14/4 秒窗口里，靠秒数永远预测不到。所以终点前 250 m 内一律认它占麦
   （远处也挂着 `arrive` 时不认，否则全程说不了话）。
4. **到站优先，但不跟"已到达"抢话**：`finish` / `arrive` 不让路、不精简，始终完整播「前句 + 站名 + 尾句」。
   百步正在报 `baibu-arrive`（"已到达目的地附近"）时先等它说完（≤4 s）；
   百步确实在忙时也完整播（1.6.10），撞上由播放层暂挂让位、它说完接着播。
   两条一起说"到了"是最刺耳的重叠——实机 14:05 的终点就是这样。
   尾段 `after`（10.4 s 客套）**要么整段说、要么整段跳过**，绝不中途切（1.1.3 切在 0.4 秒处，听着像卡带）。
5. **音量按用户设置**：百步是满音量，我们不再固定压到 0.85 ↔ 0.68；只有真的重叠时才降到 0.5。
6. **信息借用**：报站页的「当前路段」来自 `baibu-cluster.towards`，读不到就不显示。
7. **站名兜底（1.5.1：先坐标表，再地图反查）**：有的任务宿主不下发 `schedule.stages`
   （`schedule=null`、`job=null`、`routeStops=[]`），这时站名只能靠兜底。
   - **主路：坐标表**（`cities.js` + `cities-data.js`，223 个客运站）。用
     `route.nodes[stop].position` 查最近城市，直接得到音频 slug（`gijon`）。它和游戏坐标同源，
     **不看游戏语言**——之前地图反查只拿到"希洪"，`slugify` 成空串，对不上 `gijon.ogg`，
     播报只能哑着播"欢迎乘坐本班车"（实机 19:26 那一单）。超 5 km 阈值就放弃（换 ProMods 这类改坐标的地图时不会报错城市）。
     表由 `node tools/build-cities.mjs` 从 `station-map-ets2-1.62.tsv` 的 `line` 行生成。
   - **显示名：地图反查**（`api.map.current().data.places`，带 `at` 经纬度 + 中文 `city`）。
     只用来补"给人看的中文名"（希洪）；没拿到就只显示 slug。
   - `api.map.current()` 只有宿主地图页被打开过才有值，所以拉到的列表（6545 处）同时存进
     `api.storage` 的 `placeNames` 键：下次启动没开过地图页也能用；地图页再打开且 places 地址变了才刷新。
   - **欢迎语等站名**：站名没到时最多等 2 秒（schedule 晚下发），站名一到立刻播，等不到播无站名版。

不改百步的任何设置，也不复制它的车道图。宿主的 `audio.duck` 只有一个开关、百步也在用：
它还在说话时我们先不松开 duck，免得音乐在导航念到一半时被掀起来。

### 没有安装百步地图时

报站插件不依赖百步地图，独立可用：

- `plugins.json` 只需登记 `["coachannouncer"]`（`install.cmd` 会自动补上）；不需要运行 `patch-baibu.cmd`。
- 链接、站表、实时状态都来自宿主 `state.route` / `schedule`；地图折线 `routeShown`、`data.places` 是宿主内置地图的
  `api.map`（不是百步提供的），没装百步不影响；宿主地图页还没打开过时，真实公里数退回行驶实测比例，
  再不行退回原始游戏米数，站名退回 `schedule.stages` / 坐标表。
- 语音让路默认 `auto`：读不到百步的 `baibu-cluster` / `wp-voice-busy` 就按「不占麦」处理，照常播报。
- `voiceYield = always`（只在百步静音时播）在没装百步或百步没在跑时不再把自己判成让路
  （1.5.17 修复：之前会把缺省设置当成「百步语音开着」，每条播报白等 8 秒超时才播出）。
- 启动 5 秒后的自检日志会写 `未检测到百步地图，语音协作跳过（报站照常）`，不再提示去打补丁；
  误运行 `patch-baibu.cmd` 会明确提示「没有安装百步地图就不需要打这个补丁」。

## 语音协作（协议 v1）

两段语音互相打架的根因不是参数没调好，而是**两边都没有把"我正在说话"写成事实**。
宿主的 `audio.duck` 只压自己的播放器注册表，压不到百步自建的 WebAudio 图（空间音效那条路走
`AudioBufferSourceNode`），所以除了握手没有别的办法。

百步 `westplay-lane-voice.js` 的 `createVoicePlayer` 里本来就有

```js
get busy() { return playing || queue.length > 0; }
```

这正是"张嘴 / 闭嘴"，只是模块私有。补丁把它写到共享 localStorage，两边各看一个键：

| 键 | 写的人 | 值 | 读的人 |
| --- | --- | --- | --- |
| `wp-voice-busy` | 百步补丁 | `{v:1, at, playing, queued, busy}` | 本插件（`baibu.js` 的 `fact()`） |
| `wp-coach-until` | 本插件 | `{v:1, at, until, kind, form}` | 百步补丁 |

- **`playing` 是 v3 新增的**：`busy = playing || queue.length > 0` 里，"队列里有被我们礼貌推迟的提示"也会让 `busy` 为真，
  但它当时是静音的。所以"播报途中要不要给百步让位"只认 `playing`；旧补丁没有这个字段时不做动态让位（保持原行为）。
- **播报途中让位（1.5.3）**：转向指令按协议永不推后，而 24 秒的欢迎语必然撞上它（实机 11:20：
  `播报 welcome` 后 226 ms 百步就开口）。做法是 `audio.playSequence({shouldPause})` 每 120 ms 查一次
  `speakingNow()`：它一出声就 `pause()` 当前片段，连续安静满 500 ms 才 `play()` 续播——不切句子、不丢段落，导航优先；
  句间只停约 0.1 秒时不放开又立刻暂挂，避免碎片音。
  日志：`让位：百步开口，播报暂挂` / `让位结束，接着播`。

- 任一键 `v !== 1` 或 `at` 超过 1500 ms → 当作没有信号，退回预测。**新旧组合只降级、不误判。**
  键名、协议版本与写端配对单点在 `coop.js`（读端在 `baibu.js`），改协议两边一起看。
- 百步补丁**每秒心跳续写一次** `wp-voice-busy`。只在状态变化时写，两句之间信号会在 1.5 s 后过期，
  报站这边就会退回预测去猜（实机 19:36 日志里那句 `百步协作 信号中断 · 退回预测` 就是这个）。
- 反向礼貌延后：报站在说话时，百步只把 `priority >= 2` 的提示（lane / place / info / alert）
  推后 600 ms 重试，累计 ≤2 s；`priority 0/1`（route / turn / camera / speed）**永不推后**——
  宁可报站被盖住，也不让导航指令迟到。
- **百步升级后的提示**：启动 5 秒后自检，百步在跑（`detected()`）却读不到事实信号时状态为「未生效」——
  主屏出现琥珀色提示条、设置页「状态」卡片「百步协作」显示「未生效 · 百步可能已升级，请重跑补丁」；
  中途掉线则显示「信号中断 · 退回预测」。重新打补丁并重启 WestPlay 即恢复。
- **补丁随百步升级**：指纹文件记录 `baibuVersion`；百步版本变化而文件仍带旧标记时，补丁先从 `.ca-orig`
  校验备份后还原再重打（备份缺失或指纹不一致则拒绝，退出码 4）；百步升级整体覆盖补丁文件时按新原文重打并刷新备份。
  锚点快照版本见 `tools/patch-lib.mjs` 的 `TESTED_BAIBU_VERSIONS`（当前 `2.1.8`），其它版本照常尝试但在输出里提示「未经锚点快照测试」。

打补丁（幂等、可回滚、锚点不唯一就整份不写）：

```powershell
.\CoachAnnouncer-Setup-v1.8.18.exe patch          # 推荐：单文件 exe（Release 包内），不需要 Node.js
.\patch-baibu.cmd            # 打补丁（需要 Node.js；同目录有 CoachAnnouncer-Setup-v1.8.18.exe 时自动转交）
.\patch-baibu.cmd --dry      # 只看会不会命中
.\patch-baibu.cmd --restore  # 还原百步原始文件
```

exe 的补丁子命令与脚本参数一一对应：`CoachAnnouncer-Setup-v1.8.18.exe patch`、`CoachAnnouncer-Setup-v1.8.18.exe patch --dry`、`CoachAnnouncer-Setup-v1.8.18.exe patch --restore`、
`CoachAnnouncer-Setup-v1.8.18.exe patch --target <file>`。

改动只新增（`shareVoice` / `coachLeft` 两个函数 + 5 处调用），不改百步任何既有逻辑；补丁标记 `ca-voice-lock v6` 同时把语音提示里的距离改用真实几何米数（转向 / 到达 / 长路 / 沿途地点 / 收费站阈值），
原文件备份为 `westplay-lane-voice.js.ca-orig`，指纹记在 `baibu/.install/voice-bus-patch.json`。
真实公里数 HUD 补丁同样只新增（`ca-real-dist v6`，`entry.js` 顶部新增 `caRealTrip` / `caHudAlongNode` / `caHudRealScale` / `caHudRealAdvice` / `caHudRealKm` 等函数，把 `WpLaneHud` 的
`trip` 选择器改用真实米数与按比例换算的剩余时间，转向卡片、路口放大图与无障碍标签改用真实距离，服务区/收费站卡片、变道提示与油量告警续航改用真实米数/公里，
并让 `wpClusterFeed` 额外写出 `realLeft / realMinutes / realArrive / realDistance / realScale`，同时把真实 `realGps` 与真实剩余公里传给语音指南），
备份为 `entry.js.ca-orig`，指纹记在 `baibu/.install/hud-real-patch.json`；
液晶仪表页补丁（`ca-real-dist-cluster v5`）让 `baibu-cluster.js` 的 `tripText / tripParts`、转向卡片、变道提示、路口放大图、里程表与燃油续航优先按真实米数/公里显示与触发，
备份为 `baibu-cluster.js.ca-orig`，指纹记在 `baibu/.install/cluster-real-patch.json`；
车道视图补丁（`ca-real-dist-lanes v2`）让 `westplay-lane-planner.js` 的 `adviceFrom` 额外输出真实几何米数 `realDistance`，
备份为 `westplay-lane-planner.js.ca-orig`，指纹记在 `baibu/.install/lanes-real-patch.json`。
四个文件各自幂等、各自可回滚；`--restore` 会把每个文件与自己的指纹比对，
不一致（旧版本备份）或目标文件没有补丁标记时拒绝/跳过还原，避免把百步降级，还原成功后会清掉指纹。
打完要**彻底退出 `westplay.exe`** 再开。

**百步升级会覆盖补丁**。后果是降级不是损坏：读不到信号 → 自动退回预测，报站照常响，
只是又回到偶发重叠；HUD 退回游戏原始公里数。重跑一次 `patch-baibu.cmd` 即可（脚本会提示版本不符）。

### 升级后三步

1. 插件标题旁的构建号是不是最新的（`1.8.18`）；不是就说明还跑着旧包。
2. 日志里 `启动 · version=… compatible=…` 与 `宿主能力 {…}`——WestPlay 换 API 时这里先露馅。
3. 日志里 `百步协作 已启用（事实信号）`；若写的是 `未生效 · 退回预测`，就是补丁没打或被覆盖。
   没装百步地图时写的是 `未检测到百步地图，语音协作跳过（报站照常）`，属于正常。

## 播报

| 条件 | 播报 |
| --- | --- |
| 目标节点变了，非末站 | `next` |
| 目标节点变了，末站（且是**最后一段**） | `terminal_soon` |
| 非末站且距 ≤ 设定值（默认 600 m） | `approaching` |
| 中途站（非最后一段的终点，或站表中间站）≤ 80 m 停稳，或目标已被走过 | `arrive` |
| 末站（最后一段）≤ 80 m 停稳，或目标已被走过 | `finish` |
| 新单第一帧（可选，默认关） | `welcome` |

- **中途到站 `arrive`（克隆同嗓，同一个音色说新词）**：1.5.9 起前句与尾句由本地零样本音色克隆生成
  （CosyVoice2-0.5B，参考音频取 `welcome.after` / `finish.after` 原播音——豆包语音模型"小智"音色）：
  `arrive.before.ogg`（0.97 s）= "各位旅客。"；中间仍是原站名音频；`arrive.after.ogg`（3.85 s）=
  **"到了，请带好随身物品，从后门依次下车。"**。整条是"各位旅客，希洪到了，请带好随身物品，从后门依次下车。"
  （约 5.7 s），全程同一个嗓音、词句完整。
  形态：永远 `full`（5.75 s），不因百步要开口而精简（1.5.10 起；播放层暂挂让位兜底）。
  到站优先（与 `finish` 同一规则）：不让路；百步正在报"已到达目的地"时最多等 4 s 再播。
  备注：1.5.6 曾用 edge-tts 合成女声，因音色切换被否；1.5.7/1.5.8 改回裁剪原声；1.5.9 用零样本克隆
  让同一个嗓音说出完整新词。克隆只在制作时跑一次（`D:\tts-work`），插件运行时仍是不联网、不依赖模型的 ogg。
- **多段班次：中途站不报"终点站"**（1.5.4）。每一腿的站表常常只有 1 站（`route.end`/`route.coachStops` 兜底），
  `isLast` 恒为 true，于是把"本段终点"当成"整条线路终点"——实机 12-15 11:42 段=2/3 的 Burgos 就播了
  `terminal_soon` + `finish`（音频是"各位旅客终点站…本次行程到此结束"）。
  是否真终点看 `stageIndex` 是否最后一段（`stageCount <= 0` 或段号未知时退回旧行为）：
  中途站只走 `next` / `approaching` / `arrive`，不播 `terminal_soon` / `finish`。
- **终点预告看距离**：`next`（下一站是 X）是线路信息，换站就说；`terminal_soon` 是距离信息，
  要进提前量才说。宿主的站表若只有 `route.end`（`fallback` + 1 站），`metres` 是整段路线长度，
  179 km 外说"即将到达终点站"就是错的——实机 13:48 那条欢迎语和它只隔 0.3 秒，正是这个
- **换段竞态不提前报终点（1.5.12）**：宿主换段时先推进 `stage`（站名变成下一段终点），
  过几百毫秒才把 `route` 换成新路线；这期间读出来的是新段站名 + 上一段已到站的旧路线
  （旧站节点已 passed / 0 m / 停稳），会把上一段的中途站误当成终点播 `finish`。
  `trip.js` 增加路线指纹 `routeKeyOf`（节点数、首尾节点、距离表长度）；`announcer.js`
  记录"已到达的路线 + 站节点 + 所在段"，若段号后来推进了但路线指纹没变，暂缓判定，
  等新路线下发后再照常报 `terminal_soon` / `finish`；1.8.4 起这段等待覆盖所有距离类事件
  （不再把旧站旁的 460 m 当成新段终点报 `approaching`），进站快照改为进入 80 m 就记、
  不要求停稳，并在换段时用旧站快照补播上一段没播的 `arrive` / `finish`（换段瞬间暂停则恢复后补播）。
- **换段去重与兜底缓存修复（1.5.13）**：`tripKeyOf` 加入路线指纹，`routeId` 为空且两段站数/站号相同的
  情况下换段会清空 `announced`，不再整段静默；站名坐标兜底缓存键加入路线指纹，不跨段/跨单复用旧城市名；
  延迟释放 duck 的定时器在新播报开始或卸载时作废，卸载会松开 duck；百步升级后重打补丁会刷新备份，
  `--restore` 在备份与指纹不一致或目标未打补丁时拒绝/跳过还原
- **打断落定与手动播放记账（1.5.14）**：`audio.stop()` 会结算当前片段（暂停不再让 `playOne` 的 Promise
  永远挂起，`finally` 能正常清零协作牌子）；试听与提示音登记占麦时间并写 `wp-coach-until`，自动播报不会
  和它们叠在一起；行程结束后重置欢迎语状态（空 `routeId` 的下一单照常欢迎）；HUD 琥珀色阈值与
  `reachOf` 同一公式；设置里的非数值音量不再被夹成 0；界面补全让路原因文案；清理遗留代码
- **低风险加固（1.5.15）**：地图 `places` 地址只接受同源（跨源绝对地址、协议相对地址、危险协议一律丢弃且不发请求）；
  `tokenSlug` 与音频站名路径加白名单 `[a-z0-9_-]`，异常 token 不再能进入资源 URL
- **没装百步地图的兼容收尾（1.5.17）**：
  - `baibu.js` 新增 `active()`（有新鲜仪表/事实信号才算百步在跑）与 `detected()`（是否见过百步留下的键）
  - `voiceYield = always` 在没装百步或百步没在跑时不再永久判让路，避免每条播报白等 8 秒超时
  - 启动自检在完全没有百步痕迹时记录「未检测到百步地图，语音协作跳过」，不再误报「补丁未生效」
  - `patch-baibu.mjs` 找不到目标文件时提示「没装百步无需打补丁」
- **边缘问题收尾（1.5.16）**：
  - 对外 `audio.stop()`（暂停 / 关闭自动播报）释放 duck；新播报片段全部缺失时的提前返回也释放旧 duck；
    静音/暂停/行程结束清掉占麦状态（旧 `playingUntil` 不再挡新播报）
  - 播报改以真实 `speak` Promise 是否落定判断在播，长播报被百步暂挂超过名义时长时不会提前接播下一条
  - `places` 拉取失败（网络错误 / 非 2xx / 空数据）后按 5 s 间隔重试，不再整场会话放弃
  - 同一订单中途改道换了 `routeId` / 站数（段号未回退）欢迎语不重播；`thinWarned` 每单重置
  - 货运单即使带空对象 `coach:{}` 也不再被误判成客运直达单
  - HUD 组件内部自带 try/catch，异常返回 `null` 并只记一次日志
  - 百步补丁升到 `ca-voice-lock v4`：心跳定时器全页面单例（`globalThis` 槽位），播放器重建不累积；
    已装 v1–v3 的机器重跑 `patch-baibu.cmd` 会自动从备份还原后升级
- **真实公里数（1.5.11）**：游戏 `distances` 是区域比例放大的“模拟公里”，界面/HUD 的大数字、
  剩余时间、到站提前量统一换成地图几何的真实米数（折线优先，其次实测比例/地图 scale；
  宿主没有地图时保留原始米数）。原始游戏米数仍在 `trip.gameMetres`，日志写出来源便于核对
- **欢迎语报终点站**：用整条线路的最终目的地（`schedule.stages` 取最后一段终点；缺 `stages` 时按路线末端节点坐标兜底）而不是出发站、也不是当前这一腿的下一站（之前欢迎语说 vigo、到站说 a_coruna；1.8.5 起多段班次不再把首站当成终点报）；1.8.6 起还会顺带播报途经站「途经 A、B」：`schedule.stages` 取当前段到末段之前各段终点，缺 `stages` 时按 `route.coachStops` 中间站节点坐标兜底（`途经兜底 站=…`），无途经站时仍走原来的欢迎语片段顺序
- **欢迎语不许被重复信息切掉**：它 24 秒太长，允许被更急的顶掉，但要先让"本车开往…"那半句说完（4.8 s）；首站 `next`（"下一站 X"）与欢迎语第一句重复，不再触发也不许顶掉欢迎语；欢迎语本身也不按预测精简（1.7.0）
- **提前量按车速**：`reach = max(250, min(设置距离, 车速 × 25 s))`（米数均为真实米数）。
  固定 600 m 在 30 km/h 会提前 72 秒说话，在 90 km/h 只有 24 秒；没速度信息时退回设置距离
- **到站要停稳**：末站 80 m 内、`speed < 1 m/s` 才报 `finish`；真开过站由 `passed` 兜底
- **贴站接单不啰嗦**：接上任务时已在提前量内，直接报"即将到站"，跳过"下一站"
- 同一站同一类只播一次，换单清空；中途绕路（如进加油站）导致游戏重新规划路线时，去重键按目标站身份（段号 + 段目标 + 剩余站数）而不是站节点号，路线指纹变化不会把同一站再报一遍
- **输入节流**：宿主 store 每帧（30 fps）推送，按 250 ms 节流后再跑判定（界面也跟着只刷新 4 次/秒）；
  百步的两份 localStorage 按"原文串"缓存解析结果，内容没变不重复 `JSON.parse`
- **播报之间不互相腰斩**：`minGap` 只管"开始到开始"，真正的间隔按片段时长算（`playingUntil`）；
  上一条还在播时，只有更急的能插队（`finish` 可以插 `next`），同级或更低的等它播完
- **欢迎语整单一次**：按 routeId 记，换段不再寒暄第二遍（它一条 24 秒）
- 两条之间至少 1.5 s
- 游戏暂停（`telemetry.paused`，如公交站面板 / 菜单）：不发起新播报，正在播的片段照常播完不打断；不在游戏中（`gameShown=false`）/ 关闭自动播报：不播，并停掉当前片段
- 优先级 `finish > arrive > terminal_soon > next > approaching > welcome`；被更急的顶掉会记一行「播报替换」（旧站 → 新站）
- **有效期**：排队等太久、车已经过站就放弃，不补播过期内容（`播报放弃 … · 原因=已换站 / 已过站或已进站`）；被静音 / 关自动 / 行程结束丢弃时记 `播报丢弃 … 原因=…`
- **长度按余量分级**：`full` / `core` / `name` 三档，由剩余秒数与百步下一句的间隔决定；`finish` 永远 `full`

## 文件

| 文件 | 作用 |
| --- | --- |
| `main.js` | 装配：设置、订阅、注册应用、卸载（只做编排，协议/常量/诊断/兜底分别在下面几个模块） |
| `adapter.js` | **唯一允许出现 `api.*` 的文件**，含版本守卫与降级 |
| `config.js` | 共享常量与公式单点：时长表 `CLIP_MS`/`CORE_MS`/`BRIEF_MS`、`durationOf`、提前量 `reachOf`、设置默认值与范围 |
| `coop.js` | 百步协作协议 v1 单点：键名 `wp-voice-busy`/`wp-coach-until`、版本、新鲜度；写端 `createShare()`（`begin`/`end` 令牌配对、`clear`） |
| `diag.js` | 行程诊断日志：只随行程变化打一次字段/站表/地图兜底诊断，多站班次额外记录 `stages` / `coachStops` / `coachAnchors` 采样，不参与播报判定 |
| `trip.js` | 纯数据：`readTrip`、站表、站名、`tokenSlug` |
| `realdistance.js` | 真实公里数：路线折线 `routeShown` 轨迹、实测 / 地图比例 / 区域记忆（`realScale`）/ 默认比例回退 |
| `places.js` | 站名兜底：地图 `places` 中文显示名；`createStopFallback` 合并坐标表/地图查名的行程级缓存，写回 `trip.slug`/`trip.name` |
| `cities.js` / `cities-data.js` | 站名兜底（音频 slug）：基线坐标表 223 城，按游戏坐标最近邻 |
| `announcer.js` | 纯状态机：事件、去重、间隔、让路、有效期、长度分级、到站优先（时长表与 `reachOf` 引用 `config.js`） |
| `audio.js` | 片段探活（`custom/` 优先、缺文件回退内置）、顺序播放、duck、淡出打断 |
| `baibu.js` | 读百步设置与仪表数据；`fact()` 优先读协作信号，读不到才退回预测；键名常量来自 `coop.js` |
| `tools/patch-baibu.mjs` | 百步语音协作补丁 CLI（调用 `patch-lib.mjs`）：幂等、备份、`--restore`、锚点不唯一即拒写 |
| `tools/install.mjs` | 一键安装：自动定位 WestPlay、复制/更新插件、登记 `plugins.json`、检测到百步时自动打补丁，并写入 Windows「已安装的应用」卸载项；SEA exe 模式下从内嵌 assets 提取插件并支持 `patch` 子命令 |
| `tools/uninstall-script.mjs` | 生成 Windows「已安装的应用」调用的 `Uninstall.ps1`：按 `PATCH_FILES` 还原百步全部补丁文件并逐一校验指纹、移除登记、删除插件目录与卸载项 |
| `tools/locate.mjs` | 安装器、补丁与登记脚本共用的 WestPlay 定位：环境变量 `WESTPLAY_DIR` → 注册表 → 常见路径扫描 |
| `tools/patch-lib.mjs` | 百步语音协作补丁核心逻辑（`runPatch`，安装器与 CLI 共用，返回退出码不调用 `process.exit`；`PATCH_FILES` 导出被补丁改动文件的清单） |
| `tools/build-exe.mjs` | 打包单文件 `build/CoachAnnouncer-Setup.exe`：esbuild 打 CJS 包、生成 Node SEA blob（内嵌插件文件）、注入 node.exe 副本；发布工作流复制为 `CoachAnnouncer-Setup-v<版本号>.exe` 上传 |
| `tools/sea-inject.mjs` | 纯 Node 实现的 Windows PE 资源注入（postject 等价）：写入 `RCDATA/NODE_SEA_BLOB`、翻转 SEA fuse、重算校验和 |
| `tools/register.mjs` | 幂等登记：检查插件目录并把 id 补回 `plugins.json` |
| `test/patch.test.mjs` | 补丁脚本自测：幂等 / 还原 / 锚点冲突拒写 / 多文件写失败回滚 / 百步版本变化自动还原重打与指纹校验 |
| `test/install.test.mjs` | 卸载脚本覆盖全部四个补丁文件、定位脚本、安装与覆盖升级流程（含自定义语音片段保留，临时目录内运行） |
| `ui/app.js` | 主屏应用页（纯 DOM，绝对定位防黑屏；单栏版式，含路线轨与三格统计；滑块范围/默认值来自 `config.js`） |
| `styles.css` | 全部 `.ca-` 前缀；应用页满幅（`left:var(--content-left)` / `right:var(--edge)`），单栏 ≤1080×560 居中，小屏两档降级 |
| `types/westplay-plugin.d.ts` | 宿主接口声明（按实机原码） |
| `version.js` | 生成文件：导出版本号，唯一来源是 `plugin.json`（由 `tools/version.mjs` 生成） |
| `tools/version.mjs` | 版本同步/校验：`--write` 生成 `version.js` 并同步两份 README 里的版本号与安装器文件名、`--check` 校验一致性（CI/测试用） |
| `custom/README.txt` | 自定义语音包目录说明（用户把同名 `.ogg` 放到 `custom/audio/...` 即可覆盖内置片段，覆盖升级保留） |
| `test/*.mjs` | 纯逻辑用例 + 假宿主冒烟 + 版本/类型检查 |

`package.json` 只为 Node 跑检查与测试（`"type": "module"` + `typescript` devDependency），宿主不读它。

### 阶段二/三的工程约定

- 类型检查：`jsconfig.json` 开启 `strict` + `checkJs`，新增/改模块要补 JSDoc 类型；CI 会跑 `npm run typecheck`。
- 版本号：只改 `plugin.json` 的 `version`，再跑 `npm run version:sync` 更新生成的 `version.js`；
  不要手改 `version.js`，也不要在 `main.js` 里再写死构建号。
- 诊断日志：新加的日志若只在排查时有用，放进 `diag.js`（受 `verbose` 控制）；长期运行不应每 tick/每单刷屏。
- 音频覆盖：`test/model.test.mjs` 会校验坐标表里每个城市都有 `audio/stations/<slug>.ogg` 且文件名在白名单内；
  新增城市要同步补站点坐标（`tools/build-cities.mjs`）与音频文件。

### 架构与数据流（改代码前先看这里）

```
宿主 api ──adapter.js──> main.js（唯一装配点）
                              │
  api.state.live ──watchLive(250ms)──> trip.js readTrip(state, realDistance)
                              │            ├─ realdistance.js：真实米数（折线/实测/scale）
                              │            ├─ places.js createStopFallback：站名兜底（坐标表 + 地图）
                              │            └─ diag.js：行程诊断日志
                              ▼
                        announcer.js（纯状态机：事件/去重/让路/分级/到站优先）
                              │ speak(kind, name)
                              ▼
                     main.js speak：coop.js begin/end 占麦 + audio.js playSequence
                              │
                ui/app.js 只读 ctx.snapshot / subscribe，不反向驱动播报

百步协作：coop.js（键名/版本/新鲜度/写端） ⇄ baibu.js（读端 + 预测降级）
共享单点：config.js（时长表、reachOf、设置默认值与夹取范围）
```

改代码时的约定：
- 只有 `adapter.js` 碰 `api.*`；新宿主能力在 adapter 里包一层降级。
- 时长/提前量/设置范围改 `config.js`，不要在状态机或界面里再抄一份。
- 协作键名、协议版本、写端配对只改 `coop.js`；百步补丁脚本里的常量是另一侧契约，改协议要同步 `tools/patch-baibu.mjs` 与补丁版本标记。
- 状态机（`announcer.js`）保持纯逻辑、可注入 `now`/`speak`/`shouldYield`，优先用 `test/model.test.mjs` 覆盖边界；装配层行为由 `test/host.test.mjs` 假宿主冒烟兜底。

`audio/parts/arrive.before.ogg`（0.97 s，"各位旅客。"）与 `arrive.after.ogg`（3.85 s，"到了，请带好随身物品，从后门依次下车。"）
自 1.5.9 起是本地零样本克隆的成品（CosyVoice2-0.5B，参考 `welcome.after` / `finish.after` 原声；48 kHz mono Opus 48 kbps，响度对齐原片段）。
欢迎语途经站片段 `welcome.via.before.ogg`（"的长途客车，途经"）、`welcome.via.sep.ogg`（站间约 0.17 s 间隔）、`welcome.via.after.ogg`（"为了您和其他旅客的安全……一路平安，旅途愉快！"）同样由 CosyVoice2-0.5B 以 `welcome_after_full.wav` 为参考克隆，流程同上。
整条时长 = 前句 + 2×110 ms 间隔 + 站名（约 0.72 s）+ 尾句；换词重出后按 `CLIP_MS.arrive = 前句毫秒 + 720 + 220 + 尾句毫秒` 更新。
克隆脚本与中间产物在 `D:\tts-work`（`batch.py` / `process.py` / `sim.py`），换参考音频或新词句都在那边重跑，插件目录只收 ogg。

## 设置

覆盖式页面，内容按「声音 / 播报 / 显示 / 状态」四段分组，单列 ≤680px 居中：

| 分组 | 项 | 形态 |
| --- | --- | --- |
| 声音 | 音量 | 滑块，右侧实时显示 `80%`（`input` 事件即写设置） |
| 声音 | 与百步语音 | 下拉：自动（路口让路）/ 只在百步静音时播 / 不让路 |
| 播报 | 提前播报距离 | 滑块，右侧 `600 m` / `1.2 km`；说明在下 |
| 播报 | 下一站 / 即将到站 / 终点预告 / 中途到站 / 终点到达 | 五个独立开关（`kinds`），关掉哪类就不自动播哪类；手动试听不受限 |
| 显示 | 新单欢迎语 | 开关（`checkbox` 画成 46×26 开关，整行可点） |
| 显示 | 真实米数 | 开关（与主屏「距离：真实 / 游戏」按钮同一设置） |
| 状态 | 百步协作 / 百步状态 / 距离来源 / 当前比例 / 最近播报 / 让路原因 | 只读诊断卡片：协作是否生效、百步运行与语音、距离来源（含区域记忆）、最近一条播报（含形态）与让路原因；底部提示自定义语音包目录 |

存在宿主 `api.storage`（`westplay.plugins.coachannouncer.*`）：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `auto` | `true` | 自动播报 |
| `volume` | `0.8` | 本插件音量 |
| `approachMetres` | `600` | 提前播报距离 |
| `voiceYield` | `auto` | `auto / always / never` |
| `welcome` | `false` | 新单欢迎语 |
| `kinds` | 全开 | 各自动播报类型开关（`next` / `approaching` / `terminal_soon` / `arrive` / `finish`） |
| `realDistance` | `true` | 真实米数；`false` 时距离/剩余时间/提前量改用游戏原始米数 |
| `realScale` | — | 区域记忆：`{v:2, cells:{"<10 km 区域格>": 比例}}`，行驶实测比例自动写入，最多 64 格（旧 v1 不读取） |
| `diag` | `false` | 调试：为 `true` 时每单都打完整诊断字段（含多站班次采样）；默认只在本次启动第一单打一次（摘要每单都有） |

## 自定义语音包

插件目录下的 `custom/` 用来放用户自己的语音片段，按与内置 `audio/` 相同的相对路径存放即可覆盖：

```
custom/audio/parts/<类型>.before.ogg   前句（类型：welcome / next / approaching / terminal_soon / arrive / finish）
custom/audio/parts/<类型>.after.ogg    尾句
custom/audio/parts/welcome.via.before.ogg  欢迎语有途经站时的衔接语（“的长途客车，途经”）
custom/audio/parts/welcome.via.sep.ogg     途经站之间的间隔
custom/audio/parts/welcome.via.after.ogg   欢迎语有途经站时的安全提醒尾段
custom/audio/stations/<slug>.ogg       站名（slug 与 audio/stations/ 下的文件名相同）
custom/audio/chime.ogg                 提示音
```

- `audio.js` 播放前先对 `custom/<原路径>` 发 `HEAD` 探活，命中就用自定义片段并记一行日志 `自定义片段：custom/…`；
  没有或探测失败自动回退内置片段，不影响其他片段。
- 覆盖升级（安装器 / Release 安装包）是整目录替换，替换前会先把旧目录的 `custom/` 合并进新目录，放进去的 ogg 不会丢；
  首次安装会带上 `custom/README.txt` 说明。
- 格式：Ogg（Opus / Vorbis 均可，内置是 Opus），文件名全小写、只含字母数字下划线连字符；详见 `custom/README.txt`。
- 卸载插件会连同插件目录一起删除 `custom/`，需要保留请先另存。

## 验证

```bash
cd westplay-plugin
npm install          # 安装 TypeScript + esbuild（devDependency，仅检查/打包用）
npm run typecheck    # tsc -p jsconfig.json --noEmit（strict checkJs）
npm test             # 版本一致性检查 + model / host / patch 三套测试
npm run build:exe    # 构建单文件安装器 build/CoachAnnouncer-Setup.exe（免 Node 运行；发布时重命名为 CoachAnnouncer-Setup-v<版本号>.exe）
```

`npm test` 会先跑 `node tools/version.mjs --check`：版本号以 `plugin.json` 为唯一真值，
`version.js` 由 `npm run version:sync` 从它生成，`main.js` 的 `BUILD` 只从 `version.js` 引入。
发版时 CI 还会校验 git tag 必须等于 `v<plugin.json version>`。

实机看 `Documents\WestPlay\logs\app.log`（不是 plugin.log）。

日志分级：每个行程只打一行摘要（`行程 route=… 站=… 距=…`），完整的字段诊断
（`站表字段` / `站表值` / `名字字段` / `顶层字段` / `候选` / `地图诊断` / `cabin 字段`）
默认只在本次启动的第一单打一次，避免长时间跑车日志随行程数膨胀；
`站表值` 会打印 `route.coachStops` / `coach.coachStops` / `route.activeEnd` / `coach.activeEnd` / `routeStops` 的实际值（截断 420 字符）。
需要每单都排查时把宿主设置键 `diag` 设为 `true`（`westplay.plugins.coachannouncer.diag`）。

```
cabin: [plugin:coachannouncer] 启动 · version=1 compatible=true
cabin: [plugin:coachannouncer] 注册应用 成功 · launcher=12
cabin: [plugin:coachannouncer] 挂载 容器=DIV.screen app-window 800x480 根=800x480 display=flex position=absolute
cabin: [plugin:coachannouncer] 播报 next · 站=olhao(奥良) · 距=5600m · 第 1/3 站 · 等=0.0s · 让路=baibu-clear
```

与百步同开时该出现的另外三种行（说明让路真的在工作）：

```
让路开始 · baibu-turn · 它下一句 3.2s                    百步在报路口，我们先闭嘴（让路只打边沿一行）
让路结束 · 可以说话                                      百步安静了，恢复可播
余量 5.2s 不够完整（9.7s），approaching 改核心形态（3.5s）  余量只够核心句
播报 approaching(核心) · 站=olhao · 距=467m · 第 1/3 站 · 等=1.2s · 让路=超时(baibu-turn)  等超时了才播
播报 finish · 站=vigo(维戈) · 距=20m · 第 2/2 站 · 等=0.0s · 让路=否(finish-first)        到站优先，不让路
播报放弃 approaching · 原因=已换站 · 站=olhao(奥良)     过期不补播
播报丢弃 · 原因=静音（enabled=true shown=false） · 排队 next@olhao   静音丢掉了排队中的播报
播报替换 next → terminal_soon · 站=olhao → vigo          被更急的顶掉
```

黑屏时先看 `挂载` 与 `布局 300ms` 两行：容器 0 高、根 0 宽、还是都没打印，结论不同。

## 已知取舍

- **没有物理按键**：宿主没开 keybind 接口，只能用屏幕按钮。
- **中间站站名**：`schedule.stages` 只给本段终点名，三站以上的中间站暂时显示「第 N 站」。
- **不压百步**：`audio.duck` 只作用于宿主播放器注册表，压不到百步自己的语音图。
  1.5.0 起改用握手：它写 `wp-voice-busy`、我们写 `wp-coach-until`，谁说话另一边让开。
  没打补丁时退回旧策略（算窗口 + 压自己音量 + 按余量缩短内容），仍会偶发重叠。
- **不做液晶仪表卡片**：百步已经占了 `clusterCard`，再加一个只会让用户二选一。
- **中途到站尾句已可自由写词**：1.5.9 起 `arrive.before` / `arrive.after` 用本地 CosyVoice2-0.5B 零样本克隆重出，
  参考原播音（豆包语音模型"小智"音色）说完整句"到了，请带好随身物品，从后门依次下车。"。克隆只在制作时跑，
  运行时不加载模型、不联网；克隆声与原始录音的音色相似度（CAM++ 余弦）0.87，原始片段彼此为 0.91–0.95。
  再换词只需改 `D:\tts-work\jobs*.json` 重跑 `batch.py` + `process.py`，替换两个 ogg 并同步 `CLIP_MS.arrive`。

## 后续演进（阶段三已落地与待条件项）

已落地：
- **音频覆盖自动守护**：坐标表 223 个城市目前都有对应 `audio/stations/<slug>.ogg`（另有 175 个非基线站名音频），
  `npm test` 会在缺音频或文件名越出白名单时失败；以后跟进新地图/新城市时按上面的测试提示补音频即可。
- **工程化**：类型检查、版本号单一来源（含两份 README 的版本号联动校验）、诊断日志分级、CI/发布门禁已接入（见「验证」与「架构与数据流」）。
- **百步升级自愈**：运行时提示协作补丁未生效；补丁指纹记录百步版本、版本变化自动还原重打；锚点快照版本列表 `TESTED_BAIBU_VERSIONS`。
- **中间站站名前置采样**：多站班次的完整诊断已记录 `schedule.stages` / `route.coachStops` / `coach.coachStops` / `route.coachAnchors` 原始值（`diag=true` 每单都记）。

待条件成熟再做（不猜数据、不提前造抽象）：
- **中间站站名**：`schedule.stages` 只给本段终点名，三站以上线路的中间站目前仍按规则显示/播报或回落坐标兜底。
  要区分“本段中间站”需要用实机多站班次数据确认 `schedule.stages` 与 `route.coachStops` / `coachAnchors` 的对应关系
  （采样日志已就位，跑一趟多站班次即可对照），确认后再扩展 `trip.js` 的站名解析并补测试；
  在此之前不改站名判定，避免把终点名错报给中途站。
- **宿主正式插件间语音接口**：WestPlay 若开放正式的插件协作 API，优先在 `coop.js`（写端/键名）与 `baibu.js`（读端）迁移，
  localStorage 握手保留为降级兜底，不改动 `announcer.js` 与 `audio.js`。

## 卸载

安装后可直接在 Windows「设置 → 应用 → 安装的应用」找到「客运报站」并卸载。卸载脚本（`%LOCALAPPDATA%\CoachAnnouncer\Uninstall.ps1`）会自动：

1. 还原百步地图全部协作补丁（语音协作 + 真实公里数 HUD / 液晶仪表 / 车道视图，清单来自 `patch-lib.mjs` 的 `PATCH_FILES`；与 `patch-baibu.cmd --restore` 同一套逐文件备份指纹校验，指纹不一致或旧版本备份不会误还原）；
2. 从 `plugins.json` 移除 `coachannouncer` 登记；
3. 删除插件目录，并清理卸载注册表项与临时脚本。

手动卸载（例如卸载项已被清理）时，先还原百步（否则它会一直以为有个报站在跟它握手，无害但没必要）：

```powershell
.\patch-baibu.cmd --restore
```

再删插件与登记：

```powershell
Remove-Item -Recurse "D:\WestPlay\ui\plugins\coachannouncer"
'["baibu"]' | Set-Content "D:\WestPlay\ui\plugins\plugins.json"
```

并删除 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\CoachAnnouncer` 与 `%LOCALAPPDATA%\CoachAnnouncer`。

`plugins.json.bak-coach` 是安装前的原始备份。
