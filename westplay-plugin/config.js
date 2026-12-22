// @ts-check
/**
 * 共享常量与公式（单点定义）。
 *
 * 时长表、提前量公式、设置默认值与范围都只在这里写一份；
 * 状态机（announcer.js）、界面（ui/app.js）与装配层（main.js）共同引用，
 * 避免同一公式在多处各写一份后发生漂移。
 */

/** @typedef {'welcome'|'approaching'|'next'|'terminal_soon'|'arrive'|'finish'} ClipKind */

/** 设置默认值。 */
export const SETTING_DEFAULTS = {
  auto: true,
  volume: 0.8,
  approachMetres: 600,
  voiceYield: 'auto',
  welcome: false,
  realDistance: true,
};

/** 可单独开关的自动播报类型（欢迎语另有 welcome 设置）。 */
export const ANNOUNCE_KINDS = ['next', 'approaching', 'terminal_soon', 'arrive', 'finish'];

/**
 * 播报类型开关归一化：缺省、非对象或非法值一律按开启处理（保持旧版本全部播报的行为）。
 * @param {unknown} value
 * @returns {Record<string, boolean>}
 */
export function normalizeKinds(value) {
  const saved = value && typeof value === 'object' ? /** @type {Record<string, unknown>} */ (value) : {};
  /** @type {Record<string, boolean>} */
  const out = {};
  for (const kind of ANNOUNCE_KINDS) out[kind] = saved[kind] !== false;
  return out;
}

/** 提前播报距离（米）的夹取范围与步长。 */
export const APPROACH_MIN = 300;
export const APPROACH_MAX = 1500;
export const APPROACH_STEP = 50;
/** 本插件音量的夹取范围（0–1）。 */
export const VOLUME_MIN = 0;
export const VOLUME_MAX = 1;
/** 与百步语音协作的三种模式。 */
export const YIELD_MODES = ['auto', 'always', 'never'];

/**
 * 数值夹取；非有限数返回下限。
 * @param {number} value
 * @param {number} min
 * @param {number} max
 */
export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * 每条播报的实测时长（ms），来自 audio/parts/*.ogg 的 Opus granule。
 * 状态机靠它算"上一条还在播到什么时候"——默认 0 的话这层保护等于没有，
 * 所以内置一份，调用方要用别的时长表再覆盖。
 * arrive（中途到站）= arrive.before 0.97 s + 站名 0.72 s + arrive.after 3.85 s + 两段间隔 ≈ 5.75 s。
 * 1.5.9 起 arrive.before / arrive.after 均为本地零样本音色克隆产物（CosyVoice2-0.5B，
 * 参考 welcome.after / finish.after 原播音，豆包"小智"音色）："各位旅客，[站名]到了，
 * 请带好随身物品，从后门依次下车。"；站名仍用原站名音频。
 */
export const CLIP_MS = { welcome: 24900, next: 1800, approaching: 9700, terminal_soon: 8900, arrive: 5750, finish: 13100 };
/** 核心形态（前句 + 站名，去掉尾段）：welcome.before 4.1 + 站名 0.62 + gap。 */
export const CORE_MS = { welcome: 4800, next: 1500, approaching: 3200, terminal_soon: 4200, arrive: 1900, finish: 2600 };
/** 只播站名。 */
export const BRIEF_MS = 700;

/**
 * 某条播报按形态大概说多久（ms）。状态机与协作写端用同一张表。
 * @param {string} kind
 * @param {'full'|'core'|'name'} form
 */
export function durationOf(kind, form) {
  if (form === 'name') return BRIEF_MS;
  if (form === 'core') return CORE_MS[/** @type {ClipKind} */ (kind)] ?? 0;
  return CLIP_MS[/** @type {ClipKind} */ (kind)] ?? 0;
}

/**
 * 提前多远开始报"即将到站"。
 * 固定 600 m 在不同车速下差别太大：90 km/h 只有 24 秒，30 km/h 有 72 秒（太早）。
 * 有车速就按 25 秒算，再用用户设置封顶（远处不超过它，近处不早于 250 m）。
 * 状态机（announcer.js）统一使用这一份公式。
 * @param {number | null | undefined} speed 车速（m/s）
 * @param {number} approachMetres 用户设置的提前距离（米）
 */
export function reachOf(speed, approachMetres = SETTING_DEFAULTS.approachMetres) {
  const approach = Number.isFinite(approachMetres) ? approachMetres : SETTING_DEFAULTS.approachMetres;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 2) return approach;
  return Math.max(250, Math.min(approach, speed * 25));
}
