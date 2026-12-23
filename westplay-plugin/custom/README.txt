客运报站 · 自定义语音包
======================

把想替换的语音片段按「与内置片段相同的相对路径」放到本目录下的 audio/ 里，
插件播放时会优先用这里的文件，没有的片段继续用内置音频。
覆盖升级（安装器 / Release 安装包）会保留本目录，放进去的文件不会被覆盖或删除。

目录结构（与插件内置 audio/ 一致）：

  custom/audio/parts/<类型>.before.ogg   前句
  custom/audio/parts/<类型>.after.ogg    尾句
  custom/audio/parts/welcome.via.before.ogg  欢迎语有途经站时的衔接语（“的长途客车，途经”）
  custom/audio/parts/welcome.via.sep.ogg     途经站之间的间隔
  custom/audio/parts/welcome.via.after.ogg   欢迎语有途经站时的安全提醒尾段
  custom/audio/stations/<城市 slug>.ogg  站名
  custom/audio/chime.ogg                 提示音

<类型> 可选：welcome、next、approaching、terminal_soon、arrive、finish
城市 slug 与内置 audio/stations/ 下的文件名相同（例如 olhao、a_coruna）。

格式要求：.ogg 文件（Ogg 封装的 Opus 或 Vorbis 均可，内置片段是 Opus），文件名必须全小写，
只含字母、数字、下划线、连字符；片长时间与内置相近即可（建议 1–15 秒）。

示例：想换掉「下一站」的尾句，就放一份 custom/audio/parts/next.after.ogg；
想换掉奥良的站名读音，就放 custom/audio/stations/olhao.ogg。

说明：
- 自定义片段只在能正常 HEAD 命中（文件存在）时才会启用，缺文件自动回退内置片段。
- 运行日志（文档\WestPlay\logs\app.log）里出现「自定义片段：custom/...」即说明已经生效。
- 卸载插件会连同插件目录一起删除本目录；如需保留请先另存。
