# 更新日志

## 1.6.6

- 事实信号（`wp-voice-busy` 的 `baibu-voice`）生效时，让路等待上限从 8 秒放宽到 15 秒：百步连播复合提示超过 8 秒时不再「超时起播、立刻被暂挂」，等它说完再播。
- 日志「让路开始」在事实信号下改为输出「它正在说 / 它有待播」，不再显示误导性的「它下一句 未知」。

## 1.6.5

- 安装完成后会在 Windows「设置 → 应用 → 安装的应用」登记「客运报站」卸载项，可直接从系统设置卸载。
- 卸载时自动还原百步地图语音协作补丁（带指纹校验）、从 `plugins.json` 移除登记、删除插件目录并清理卸载项与临时脚本。
- 卸载脚本生成在 `%LOCALAPPDATA%\CoachAnnouncer\Uninstall.ps1`，升级安装会随之更新。

## 1.6.4

- 移除「仪表小条」HUD 及设置页对应开关：不再向宿主注册 `api.dashboard.overlay`，删除 `ui/hud.js` 与 HUD 样式；语音播报、主屏应用与其他设置照常。
- 清理 HUD 预览文件与测试。
- Release 资产文件名带版本号：`CoachAnnouncer-Setup-v1.6.4.exe`（本地构建产物仍为 `CoachAnnouncer-Setup.exe`）。

## 1.6.3

- Release 资产只直接提供单文件 `CoachAnnouncer-Setup.exe`（不再发布 zip 压缩包）；用户下载一个 exe 双击即可安装。
- 安装说明与发布页正文改为只下载并双击 exe，无需解压、无需 Node.js。
- 插件运行逻辑无变化。

## 1.6.2

- 发布流程自动生成 Release 正文（安装步骤、本版更新、协作说明与卸载指引），补充 `CHANGELOG.md` 与 `tools/release-notes.mjs`。
- 插件运行逻辑无变化。

## 1.6.1

- 真实米数不再要求先打开百步或宿主地图页：宿主提供 `api.map` 但地图页尚未打开过时，先按默认比例 19 回退显示真实米数；行驶约 40 m 后切到实测比例，打开宿主地图页后升级为精确折线里程。
- 修复没有打开百步地图时距离一直停留在原始游戏米数的问题。

## 1.6.0

- 主屏操作栏新增「距离：真实 / 距离：游戏」切换按钮，设置页「显示」新增「真实米数」开关，持久化为 `realDistance`。
- 新增单文件安装器 `CoachAnnouncer-Setup.exe`（Node SEA）：内嵌插件运行时文件与安装/补丁逻辑，免 Node.js；替换为插件自己的图标；同一 exe 支持 `patch` / `patch --restore`。
- 架构收口（阶段一）：抽出 `config.js`、`coop.js`、`diag.js`，站名兜底缓存并入 `places.js`，`main.js` 只留装配。
- 工程化（阶段二）：接入 TypeScript `checkJs` 类型检查；版本号单一来源（`plugin.json` → `version.js`）；诊断字段默认只在本次启动第一单打印一次（`diag=true` 每单打印）。
- 诊断新增「站表值」行，输出 `coachStops` / `activeEnd` 等字段的实际值。
- 测试增加音频覆盖校验（坐标表 223 城全部有站名音频）以及按钮/诊断相关断言。
- 修复 `.cmd` 脚本在中文 Windows 下的编码解析问题（改为纯 ASCII + CRLF）。
