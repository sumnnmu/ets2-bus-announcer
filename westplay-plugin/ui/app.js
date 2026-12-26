// @ts-check
/**
 * 主屏应用页。纯 DOM，不用 React：
 * 宿主的 ui.render 外面虽然有错误边界，但组件一抛错就整块变黑，远端看不出问题。
 * 这里任何异常都把原文写进页面，最差也能看见"界面出错：..."。
 *
 * 版式单栏（实机 800×480，左右分栏会把主数字挤没）：
 *   eyebrow（下一站 · 第几站）→ 站名 / 距离（同一行）→ 路线轨 → 三格统计 → 操作
 * 统计条用 margin-top:auto 压在底部，窗口变高时留白落在中间，不会上下各空一块。
 *
 * 挂载后打容器/根元素 rect 日志，黑屏时能立刻区分"容器 0 高"和"内容没画"。
 */

import {
  APPROACH_MIN,
  APPROACH_MAX,
  APPROACH_STEP,
  VOLUME_MIN,
  VOLUME_MAX,
  YIELD_MODES,
  SETTING_DEFAULTS,
} from '../config.js';

/** @param {Document} doc @param {string} tag @param {string} [className] @param {string} [text] */
function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 站名按字数分档字号：短名放到最大，长名自动收一档，避免折成两行孤字。
 * <5 字满号，5–6 字收一档，7–9 字再收，10 字以上最小档。
 * @param {string} name
 */
function stationClass(name) {
  const length = [...String(name || '')].length;
  if (length >= 10) return 'ca-station tiny';
  if (length >= 7) return 'ca-station tight';
  if (length >= 5) return 'ca-station mid';
  return 'ca-station';
}

/**
 * 标题前的小客车图标。宿主与假 DOM 都可能没有 createElementNS——
 * 拿不到就返回 null，标题退回纯文字，绝不因为一个装饰性图标把整页带崩。
 * @param {Document} doc
 */
function makeBusMark(doc) {
  if (typeof doc.createElementNS !== 'function') return null;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ca-logo');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [
    'M3 3.2h10a1.3 1.3 0 0 1 1.3 1.3v6a1.3 1.3 0 0 1-1.3 1.3H3a1.3 1.3 0 0 1-1.3-1.3v-6A1.3 1.3 0 0 1 3 3.2Z',
    'M1.7 7.2h12.6',
    'M4.6 11.8v1.6M11.4 11.8v1.6',
  ]) {
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.3');
    path.setAttribute('stroke-linecap', 'round');
    svg.appendChild(path);
  }
  return svg;
}

/**
 * 通用线条图标（16×16 网格，描边 currentColor）。和 makeBusMark 一样对假 DOM 友好：
 * 拿不到 createElementNS 就返回 null，界面退回纯文字，绝不为装饰图标把整页带崩。
 * @param {Document} doc
 * @param {string} className
 * @param {string[]} paths
 */
function makeIcon(doc, className, paths) {
  if (typeof doc.createElementNS !== 'function') return null;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', `ca-ico ${className}`);
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  }
  return svg;
}

/** 图标路径表。 */
/** @type {Record<string, string[]>} */
const ICON = {
  speed: ['M2.8 12a5.6 5.6 0 1 1 10.4 0', 'M8 11.4l2.7-4'],
  route: ['M4 13.6V3M4 3.4h7.4l-1.7 2.5 1.7 2.5H4'],
  voice: ['M2.8 6.4h2.4L8.2 4v8L5.2 9.6H2.8z', 'M10.6 6.1a3 3 0 0 1 0 3.8', 'M12.7 4.2a5.6 5.6 0 0 1 0 7.6'],
  pause: ['M5.6 4v8M10.4 4v8'],
  play: ['M5.6 3.9l6 4.1-6 4.1z'],
  speaker: ['M2.8 6.4h2.4L8.2 4v8L5.2 9.6H2.8z', 'M10.6 6.1a3 3 0 0 1 0 3.8'],
  bell: ['M3.6 11.2h8.8l-1.1-1.6V7.2a3.3 3.3 0 0 0-6.6 0v2.4z', 'M6.7 13a1.4 1.4 0 0 0 2.6 0'],
  swap: ['M3 5h10M10.6 2.6L13 5l-2.4 2.4M13 11H3M5.4 8.6L3 11l2.4 2.4'],
  sliders: ['M3 5h10M3 11h10', 'M6 3.4v3.2M10 9.4v3.2'],
};

/**
 * 带图标 + 文案的按钮：图标在左、文字在右（图标拿不到时就是纯文字按钮）。
 * 文案单独放 span 里，paint 改字时不会把图标一起清掉。
 * @param {Document} doc
 * @param {string} className
 * @param {string} label
 * @param {string[]} iconNames
 */
function iconButton(doc, className, label, iconNames) {
  const btn = /** @type {HTMLButtonElement} */ (el(doc, 'button', className));
  btn.setAttribute('type', 'button');
  for (const name of iconNames) {
    const icon = makeIcon(doc, `ca-ico-${name}`, ICON[name] || []);
    if (icon) btn.appendChild(icon);
  }
  btn.appendChild(el(doc, 'span', 'ca-btn-label', label));
  return btn;
}

/** 让路原因 → 司机看得懂的三个状态，不显示 baibu-turn 这类内部词。 */
/** @type {Record<string, string>} */
const YIELD_LABEL = {
  'baibu-turn': '让路中',
  'baibu-change': '让路中',
  'baibu-arrive': '让路中',
  'baibu-voice': '让路中',
  'baibu-clear': '可播报',
  always: '让路中',
  timeout: '让路中',
  'finish-first': '可播报',
  'arrive-first': '可播报',
  off: '不让路',
  never: '不让路',
};

/** @param {any} snap */
function yieldLabel(snap) {
  if (snap.voiceYield === 'never') return '不让路';
  return YIELD_LABEL[snap.yield] || '可播报';
}

/** 设置页「播报」分组里可单独开关的自动播报类型。文案要短：车机贴图放大字号后一行放不下 19 个字。 */
const KIND_OPTIONS = [
  { key: 'next', label: '下一站', hint: '目标站变化时播「下一站 X」' },
  { key: 'approaching', label: '即将到站', hint: '进入提前距离时播「即将到站」' },
  { key: 'terminal_soon', label: '终点预告', hint: '最后一段播「即将到达终点站」' },
  { key: 'arrive', label: '中途到站', hint: '中途站停稳后播「到了」' },
  { key: 'finish', label: '终点到达', hint: '终点站停稳后播「终点站到了」' },
];

/** 诊断卡片：协作状态 / 距离来源 / 播报类型 / 形态 / 让路原因的显示文案。 */
/** @type {Record<string, string>} */
const COOP_LABELS = {
  pending: '检测中…',
  enabled: '已启用（事实信号）',
  stale: '未生效 · 百步可能已升级，请重跑补丁',
  none: '未检测到百步',
  lost: '信号中断 · 退回预测',
};
/** @type {Record<string, string>} */
const SOURCE_LABELS = {
  track: '路线折线',
  scale: '行驶实测比例',
  map: '地图比例',
  saved: '区域记忆比例',
  default: '默认 19',
  game: '游戏米数',
  passed: '已过站',
};
/** @type {Record<string, string>} */
const KIND_LABELS = {
  welcome: '欢迎语',
  next: '下一站',
  approaching: '即将到站',
  terminal_soon: '终点预告',
  arrive: '中途到站',
  finish: '终点到达',
};
/** @type {Record<string, string>} */
const FORM_LABELS = { full: '', core: '（核心）', name: '（仅站名）' };
/** @type {Record<string, string>} */
const YIELD_REASON_LABELS = {
  'baibu-voice': '百步正在说',
  'baibu-turn': '百步路口预告',
  'baibu-change': '百步变道提示',
  'baibu-arrive': '百步到达提示',
  'baibu-clear': '可播报',
  'baibu-no-feed': '百步无数据',
  'baibu-voice-off': '百步语音已关',
  'baibu-absent': '未检测到百步',
  always: '等百步静音',
  timeout: '等让路超时',
  'finish-first': '到站优先',
  'arrive-first': '到站优先',
  off: '不让路',
  never: '不让路',
  clear: '可播报',
};

/** 诊断卡片里百步状态的文案。 @param {any} snap */
function baibuDiagLabel(snap) {
  if (snap.coop === 'pending') return '检测中…';
  if (snap.coop === 'none') return '未检测到百步';
  const running = snap.baibuRunning ? '运行中' : '未运行';
  return `${running} · 语音${snap.baibuVoice || '-'}`;
}

/** 拆成数值和单位两段，单位在界面里降一级字号。 */
/** @param {number | null | undefined} metres */
function formatDistance(metres) {
  if (metres === null || metres === undefined || !Number.isFinite(metres)) {
    return { value: '—', unit: '' };
  }
  if (metres < 1000) return { value: String(Math.round(metres)), unit: 'm' };
  const km = metres / 1000;
  return { value: km < 10 ? km.toFixed(1) : String(Math.round(km)), unit: 'km' };
}

/** 设置里的小距离：小于 1 km 用米，超过就换成公里。 */
/** @param {number | null | undefined} metres */
function formatMetres(metres) {
  const value = Number(metres);
  if (!Number.isFinite(value)) return '—';
  return value < 1000 ? `${Math.round(value)} m` : `${(value / 1000).toFixed(1)} km`;
}

/** 剩余时间。速度来自游戏 telemetry（m/s），低于 2 m/s 不估算，免得停车时显示几小时。 */
/** @param {number} metres @param {number} speed */
function formatEta(metres, speed) {
  if (!Number.isFinite(metres) || !Number.isFinite(speed) || speed < 2) return '';
  const seconds = metres / speed;
  if (seconds < 60) return '不到 1 分钟';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `约 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `约 ${hours} 小时 ${rest} 分` : `约 ${hours} 小时`;
}

/**
 * @param {ReturnType<import('../adapter.js').adapt>} api
 * @param {{
 *   snapshot: () => any,
 *   subscribe: (fn: (snapshot: any) => void) => () => void,
 *   toggleAuto: () => void,
 *   setSetting: (key: string, value: any) => void,
 *   preview: () => void,
 *   chime: () => void,
 *   toggleRealDistance: () => void,
 *   baibuLabel: () => string,
 *   baibuRoad: () => string | null,
 *   baibuRunning: () => boolean,
 *   build?: string,
 * }} ctx
 */
export function createAppPage(api, ctx) {
  /**
   * @param {HTMLElement} container
   * @returns {() => void}
   */
  return function mount(container) {
    const doc = container?.ownerDocument ?? document;
    const root = el(doc, 'section', 'ca-app');
    root.setAttribute('aria-label', '客运报站');

    let unsubscribe = () => {};
    let disposed = false;

    try {
      // ---- 头部 ----
      const head = el(doc, 'header', 'ca-head');
      const title = el(doc, 'h1', 'ca-title');
      const mark = makeBusMark(doc);
      if (mark) title.appendChild(mark);
      title.appendChild(el(doc, 'span', 'ca-title-text', '客运报站'));
      title.appendChild(el(doc, 'small', 'ca-build', ctx.build ?? ''));
      head.appendChild(title);

      const headRight = el(doc, 'div', 'ca-head-right');
      const pill = el(doc, 'span', 'ca-pill');
      const dot = el(doc, 'i');
      const pillText = el(doc, 'b', '', '—');
      pill.append(dot, pillText);

      const gear = iconButton(doc, 'ca-gear', '设置', ['sliders']);
      gear.setAttribute('aria-expanded', 'false');
      headRight.append(pill, gear);
      head.appendChild(headRight);
      root.appendChild(head);

      // ---- 主体 ----
      const body = el(doc, 'div', 'ca-body');
      const hero = el(doc, 'div', 'ca-hero');

      const eyebrow = el(doc, 'div', 'ca-eyebrow', '');
      const mainRow = el(doc, 'div', 'ca-row-main');

      const namebox = el(doc, 'div', 'ca-namebox');
      const station = el(doc, 'div', 'ca-station', '—');
      const leg = el(doc, 'div', 'ca-leg', '');
      namebox.append(station, leg);

      const distbox = el(doc, 'div', 'ca-distbox');
      const dist = el(doc, 'div', 'ca-dist');
      const distNum = el(doc, 'span', 'ca-num', '—');
      const distUnit = el(doc, 'span', 'ca-unit', '');
      dist.append(distNum, distUnit);
      const eta = el(doc, 'div', 'ca-eta', '');
      distbox.append(dist, eta);

      mainRow.append(namebox, distbox);

      const track = el(doc, 'div', 'ca-track');
      const trackLine = el(doc, 'div', 'ca-track-line');
      // 这两个元素跨帧复用：路线没换时不重建，只改宽度/位置，CSS 过渡才能连贯地走。
      const trackFill = el(doc, 'i', 'ca-track-fill');
      const trackPos = el(doc, 'i', 'ca-track-pos');
      trackPos.hidden = true;
      track.hidden = true;

      // 协作补丁未生效（多半是百步升级覆盖了补丁）：主屏直接提示，不用翻日志。
      const notice = el(doc, 'div', 'ca-notice', '');
      notice.hidden = true;

      hero.append(eyebrow, mainRow, track, notice);

      // ---- 三格统计 ----
      const stats = el(doc, 'div', 'ca-stats');
      /** @param {string} label */
      /** @param {string} label @param {string} iconName */
      const stat = (label, iconName) => {
        const box = el(doc, 'div', 'ca-stat');
        const caption = el(doc, 'span', 'ca-stat-label');
        const mark = makeIcon(doc, 'ca-stat-ico', ICON[iconName] || []);
        if (mark) caption.appendChild(mark);
        caption.appendChild(el(doc, 'span', '', label));
        box.appendChild(caption);
        const value = el(doc, 'b', 'ca-stat-value', '—');
        box.appendChild(value);
        stats.appendChild(box);
        return value;
      };
      const speedValue = stat('当前速度', 'speed');
      const legValue = stat('本段', 'route');
      const voiceValue = stat('语音协作', 'voice');

      // ---- 操作 ----
      const actions = el(doc, 'div', 'ca-actions');
      const toggle = iconButton(doc, 'ca-btn primary', '暂停播报', ['pause', 'play']);
      toggle.setAttribute('title', '暂停或开启自动播报');
      const test = iconButton(doc, 'ca-btn ghost', '试听这一段', ['speaker']);
      const chime = iconButton(doc, 'ca-btn ghost', '提示音', ['bell']);
      const distMode = iconButton(doc, 'ca-btn ghost', '距离：真实', ['swap']);
      distMode.setAttribute('aria-pressed', 'true');
      const toggleLabel = /** @type {HTMLElement} */ (toggle.children[toggle.children.length - 1]);
      const distLabel = /** @type {HTMLElement} */ (distMode.children[distMode.children.length - 1]);
      actions.append(toggle, test, chime, distMode);

      body.append(hero, stats, actions);
      root.appendChild(body);

      // ---- 设置 ----
      const settings = el(doc, 'div', 'ca-settings');
      settings.hidden = true;
      const settingsInner = el(doc, 'div', 'ca-settings-inner');
      settings.appendChild(settingsInner);

      // 设置是覆盖式页面，必须自带出口；不能靠再点一次被顶出视野的齿轮。
      const settingsHead = el(doc, 'div', 'ca-settings-head');
      settingsHead.appendChild(el(doc, 'h2', 'ca-settings-title', '设置'));
      const done = el(doc, 'button', 'ca-btn primary', '完成');
      done.setAttribute('type', 'button');
      done.addEventListener('click', () => showSettings());
      settingsHead.appendChild(done);
      settingsInner.appendChild(settingsHead);

      // 宽屏时设置分两栏（左：声音 + 播报；右：显示 + 状态），800×480 自动落回单栏。
      const columns = el(doc, 'div', 'ca-settings-cols');
      const soundCol = el(doc, 'div', 'ca-settings-col');
      const stateCol = el(doc, 'div', 'ca-settings-col');
      columns.append(soundCol, stateCol);
      settingsInner.appendChild(columns);
      let currentCol = soundCol;

      /** 分组标题：声音 / 播报 / 显示。同组的项挨在一起，不再被 auto-fit 拆到两列。 */
      /** @param {string} title */
      const group = (title) => {
        currentCol.appendChild(el(doc, 'h3', 'ca-group-title', title));
      };

      /**
       * 标签 + 控件（+ 右侧实时数值）一行。
       * 返回数值节点，供 paint 回写；没有数值时返回 undefined。
       * @param {string} label
       * @param {HTMLElement} control
       * @param {{value?: string, hint?: string}} [options]
       */
      const controlRow = (label, control, options = {}) => {
        const wrap = el(doc, 'div', 'ca-row');
        const main = el(doc, 'div', 'ca-row-main');
        main.append(el(doc, 'span', 'ca-row-label', label), control);
        const value = options.value === undefined ? undefined : el(doc, 'span', 'ca-row-value', options.value);
        if (value) main.appendChild(value);
        wrap.appendChild(main);
        if (options.hint) wrap.appendChild(el(doc, 'small', 'ca-row-hint', options.hint));
        currentCol.appendChild(wrap);
        return value;
      };

      /**
       * 开关行：说明在左，开关贴右；整行是 label，点文字也能切。
       * @param {string} label
       * @param {HTMLInputElement} control
       * @param {string} [hint]
       */
      const switchRow = (label, control, hint) => {
        const wrap = el(doc, 'label', 'ca-row switch');
        const text = el(doc, 'div', 'ca-row-text');
        text.appendChild(el(doc, 'span', 'ca-row-label', label));
        if (hint) text.appendChild(el(doc, 'small', 'ca-row-hint', hint));
        wrap.append(text, control);
        currentCol.appendChild(wrap);
      };

      group('声音');

      const volume = /** @type {HTMLInputElement} */ (el(doc, 'input', 'ca-range'));
      volume.type = 'range';
      volume.min = String(VOLUME_MIN * 100);
      volume.max = String(VOLUME_MAX * 100);
      volume.step = '5';
      const volumeValue = /** @type {HTMLElement} */ (controlRow('音量', volume, { value: '80%' }));

      /** @type {Record<string, string>} */
      const YIELD_LABELS = {
        auto: '自动（路口让路）',
        always: '只在百步静音时播',
        never: '不让路',
      };
      const yieldMode = /** @type {HTMLSelectElement} */ (el(doc, 'select', 'ca-select'));
      for (const value of YIELD_MODES) {
        const option = /** @type {HTMLOptionElement} */ (el(doc, 'option', '', YIELD_LABELS[value] ?? value));
        option.value = value;
        yieldMode.appendChild(option);
      }
      controlRow('与百步语音', yieldMode);

      group('播报');

      const approach = /** @type {HTMLInputElement} */ (el(doc, 'input', 'ca-range'));
      approach.type = 'range';
      approach.min = String(APPROACH_MIN);
      approach.max = String(APPROACH_MAX);
      approach.step = String(APPROACH_STEP);
      const approachValue = /** @type {HTMLElement} */ (controlRow('提前距离', approach, {
        value: '600 m',
        hint: '进入该距离时播「即将到站」',
      }));

      /** 分类播报开关：关掉哪类就不自动播哪类（手动试听不受限）。 @type {Record<string, HTMLInputElement>} */
      const kindInputs = {};
      for (const item of KIND_OPTIONS) {
        const box = /** @type {HTMLInputElement} */ (el(doc, 'input', 'ca-check'));
        box.type = 'checkbox';
        switchRow(item.label, box, item.hint);
        box.addEventListener('change', () => {
          const current = ctx.snapshot().kinds || {};
          ctx.setSetting('kinds', { ...current, [item.key]: box.checked });
        });
        kindInputs[item.key] = box;
      }

      currentCol = stateCol;
      group('显示');

      const welcome = /** @type {HTMLInputElement} */ (el(doc, 'input', 'ca-check'));
      welcome.type = 'checkbox';
      switchRow('新单欢迎语', welcome, '接单后先播欢迎语，默认关闭');

      const realDistance = /** @type {HTMLInputElement} */ (el(doc, 'input', 'ca-check'));
      realDistance.type = 'checkbox';
      switchRow('真实米数', realDistance, '关闭后距离与提前量用游戏原始米数');

      // 「状态」6 行是排错卡片，默认折叠：字号放大后右列装不下，需要时点开、截图即可。
      const diagBox = el(doc, 'details', 'ca-diag');
      diagBox.appendChild(el(doc, 'summary', '', '状态 · 排错用'));
      currentCol.appendChild(diagBox);

      /** 只读诊断行：排错时截这一张卡片即可。 @param {string} label */
      const diagRow = (label) => {
        const wrap = el(doc, 'div', 'ca-row diag');
        const main = el(doc, 'div', 'ca-row-main');
        main.appendChild(el(doc, 'span', 'ca-row-label', label));
        const value = el(doc, 'span', 'ca-row-value wide', '—');
        main.appendChild(value);
        wrap.appendChild(main);
        diagBox.appendChild(wrap);
        return value;
      };
      const diagCoop = diagRow('百步协作');
      const diagBaibu = diagRow('百步状态');
      const diagSource = diagRow('距离来源');
      const diagScale = diagRow('当前比例');
      const diagLast = diagRow('最近播报');
      const diagYield = diagRow('让路原因');
      diagBox.appendChild(
        el(
          doc,
          'small',
          'ca-row-hint ca-diag-hint',
          '自定义语音：同名 ogg 放 custom/audio/（如 parts/next.after.ogg），升级时保留。',
        ),
      );

      root.appendChild(settings);

      let trackKey = '';
      let lastStationKind = 'ca-station';
      let open = false;
      /** 这一腿的进度基准：目标站第一次出现时的剩余距离当作起点，之后按剩余距离算走了多少。 */
      let legPeak = { key: '', metres: 0 };

      /**
       * 路线轨：起点 → 下一站 → 终点，中间站只画刻度。
       * 只在站数、站序、站名变化时重建，其余帧不动 DOM；
       * 绿色进度条与白色位置点跨帧复用，由 paint 每帧改宽度/位置，过渡才连贯。
       * @param {any} snap
       */
      const paintTrack = (snap) => {
        const count = Math.max(0, Number(snap.stopCount) || 0);
        const index = Math.max(0, Number(snap.stopIndex) || 0);
        const last = index >= count - 1;
        const key = `${snap.active ? 1 : 0}|${count}|${index}|${last}|${snap.name || ''}|${snap.sourceName || ''}`;
        if (key === trackKey) return;
        trackKey = key;

        track.textContent = '';
        if (!snap.active || count <= 1) {
          track.hidden = true;
          trackPos.hidden = true;
          return;
        }
        track.hidden = false;
        track.appendChild(trackLine);
        track.appendChild(trackFill);
        trackFill.setAttribute('style', 'width:0%');

        /** @type {Array<[number, string]>} */
        const nodes = last ? [[0, 'past'], [100, 'now']] : [[0, 'past'], [50, 'now'], [100, 'end']];
        for (const [pct, kind] of nodes) {
          const node = el(doc, 'i', `ca-node ${kind}`);
          node.setAttribute('style', `left:${pct}%`);
          track.appendChild(node);
        }

        // 下一站和终点之间还剩几站，就画几个小刻度：不标名，只表示"还有几站"。
        if (!last) {
          const remaining = count - 1 - index;
          for (let i = 1; i < remaining; i += 1) {
            const tick = el(doc, 'i', 'ca-tick');
            tick.setAttribute('style', `left:${50 + (i / remaining) * 50}%`);
            track.appendChild(tick);
          }
        }

        track.appendChild(trackPos);

        track.appendChild(el(doc, 'span', 'ca-track-label left', snap.sourceName || '起点'));
        if (last) {
          track.appendChild(el(doc, 'span', 'ca-track-label right now', `${snap.name || '终点'} · 终点`));
        } else {
          track.appendChild(el(doc, 'span', 'ca-track-label mid now', snap.name || `第 ${index + 1} 站`));
          track.appendChild(el(doc, 'span', 'ca-track-label right', '终点'));
        }
      };

      /** @param {any} snap */
      const paint = (snap) => {
        if (!snap) return;
        const auto = snap.auto !== false;
        pill.classList.toggle('on', auto);
        pillText.textContent = auto ? '自动播报' : '已暂停';
        toggleLabel.textContent = auto ? '暂停播报' : '开启播报';
        // 暂停时主按钮换成三角播放图标；主操作永远白底实心，更要点得着。
        toggle.classList.toggle('off', !auto);
        toggle.classList.remove('ghost');
        test.disabled = !snap.active;
        chime.disabled = !snap.active;
        const real = snap.realDistance !== false;
        distLabel.textContent = real ? '距离：真实' : '距离：游戏';
        distMode.setAttribute('aria-pressed', real ? 'true' : 'false');

        const count = Math.max(1, Number(snap.stopCount) || 1);
        const index = Math.max(0, Number(snap.stopIndex) || 0);
        const last = index >= count - 1;
        const metres = Number(snap.metres);
        const approachLimit = Number(snap.approachMetres ?? SETTING_DEFAULTS.approachMetres);
        // 进入提前播报距离：主屏跟着进入"即将到站"状态，不用盯小字也能一眼看到。
        const approaching =
          !!snap.active && !snap.paused && snap.shown !== false && Number.isFinite(metres) && metres <= approachLimit;
        const active = !!snap.active;
        root.classList.toggle('ca-standby', !active);
        root.classList.toggle('ca-paused', active && !!snap.paused);
        root.classList.toggle('ca-approaching', approaching);

        /** 当前这一腿走了多少（0~1）。拿不到距离就停在起点不画。 */
        let progress = 0;

        if (active) {
          const stateText = last ? (approaching ? '即将到达终点' : '下一站') : approaching ? '即将到站' : '下一站';
          eyebrow.textContent = snap.paused
            ? '游戏已暂停'
            : snap.shown === false
              ? '未在游戏中'
              : `${stateText} · 第 ${index + 1} 站 / 共 ${count} 站`;

          const stationText = snap.name || `第 ${index + 1} 站`;
          station.textContent = stationText;
          // 只在字数分档变化时改 className，别每帧都触发重算样式。
          const stationKind = stationClass(stationText);
          if (stationKind !== lastStationKind) {
            lastStationKind = stationKind;
            station.className = stationKind;
          }
          const legText = snap.sourceName && snap.name ? `${snap.sourceName} → ${snap.name}` : '';
          leg.textContent = legText;
          leg.hidden = !legText;

          const distance = formatDistance(snap.metres);
          distNum.textContent = distance.value;
          distUnit.textContent = distance.unit;
          eta.textContent = formatEta(snap.metres, snap.speed);
          distbox.hidden = false;

          // 进度：同一站里剩余距离第一次见到最大，之后每近一点绿色就往前长一点；
          // 中途绕路距离变远时把基准抬高，进度往回退一点而不是卡死。
          if (Number.isFinite(metres) && metres >= 0) {
            const legKey = `${snap.slug || ''}|${snap.name || ''}|${index}|${count}`;
            if (legPeak.key !== legKey) legPeak = { key: legKey, metres };
            else if (metres > legPeak.metres) legPeak.metres = metres;
            if (legPeak.metres > 0) progress = Math.min(1, Math.max(0, 1 - metres / legPeak.metres));
          } else {
            legPeak = { key: '', metres: 0 };
          }

          const kmh = Number.isFinite(snap.speed) ? Math.round(snap.speed * 3.6) : null;
          // telemetry 里 speedLimit 也是 m/s，换算后再比，否则一直误报超速。
          const limit = Number.isFinite(snap.speedLimit) ? Math.round(snap.speedLimit * 3.6) : null;
          speedValue.textContent = kmh === null ? '—' : `${kmh} km/h`;
          speedValue.classList.toggle('ca-warn', kmh !== null && limit !== null && kmh > limit + 2);

          if (snap.stageCount > 0 && snap.stageIndex >= 0) {
            legValue.textContent = `第 ${snap.stageIndex + 1} / ${snap.stageCount} 段`;
          } else if (count > 1) {
            legValue.textContent = `还剩 ${count - 1 - index} 站`;
          } else {
            legValue.textContent = '—';
          }

          const voiceText = yieldLabel(snap);
          voiceValue.textContent = voiceText;
          // 绿 = 可播报，琥珀 = 正在让路，白 = 不让路。
          voiceValue.classList.toggle('ca-ok', voiceText === '可播报');
          voiceValue.classList.toggle('ca-warn', voiceText === '让路中');
        } else {
          root.classList.remove('ca-paused', 'ca-approaching');
          legPeak = { key: '', metres: 0 };
          eyebrow.textContent = '未在客运任务中';
          station.textContent = '待命';
          if (lastStationKind !== 'ca-station') {
            lastStationKind = 'ca-station';
            station.className = 'ca-station';
          }
          leg.textContent = '接到客运合同后自动开始报站';
          leg.hidden = false;
          distNum.textContent = '—';
          distUnit.textContent = '';
          eta.textContent = '';
          // 没接单时距离位留空：一个巨大的「—」像个破折号，比空着难看。
          distbox.hidden = true;
          speedValue.textContent = '—';
          speedValue.classList.remove('ca-warn');
          legValue.textContent = '—';
          voiceValue.textContent = '—';
          voiceValue.classList.remove('ca-ok', 'ca-warn');
        }

        paintTrack(snap);
        const fillPct = progress * (last ? 100 : 50);
        trackFill.setAttribute('style', `width:${fillPct.toFixed(1)}%`);
        trackPos.setAttribute('style', `left:${fillPct.toFixed(1)}%`);
        trackPos.hidden = track.hidden || fillPct < 1.5;

        // 滑块已走过的那段填强调绿（CSS 用 --ca-fill 画轨道）。
        const volumePct = Math.min(100, Math.max(0, ((snap.volume ?? SETTING_DEFAULTS.volume) - VOLUME_MIN) / (VOLUME_MAX - VOLUME_MIN) * 100));
        volume.value = String(Math.round((snap.volume ?? SETTING_DEFAULTS.volume) * 100));
        volumeValue.textContent = `${Math.round((snap.volume ?? SETTING_DEFAULTS.volume) * 100)}%`;
        volume.setAttribute('style', `--ca-fill:${volumePct.toFixed(1)}%`);
        const approachMetres = Number(snap.approachMetres ?? SETTING_DEFAULTS.approachMetres);
        const approachPct = Math.min(100, Math.max(0, ((approachMetres - APPROACH_MIN) / (APPROACH_MAX - APPROACH_MIN)) * 100));
        approach.value = String(approachMetres);
        approachValue.textContent = formatMetres(approachMetres);
        approach.setAttribute('style', `--ca-fill:${approachPct.toFixed(1)}%`);
        yieldMode.value = snap.voiceYield ?? SETTING_DEFAULTS.voiceYield;
        welcome.checked = snap.welcome === true;
        realDistance.checked = real;
        for (const item of KIND_OPTIONS) {
          kindInputs[item.key].checked = snap.kinds ? snap.kinds[item.key] !== false : true;
        }

        // 协作补丁未生效（多半是百步升级覆盖了补丁）：主屏提示，不用翻日志。
        const coopStale = snap.coop === 'stale' || snap.coop === 'lost';
        notice.hidden = !coopStale;
        notice.textContent = coopStale ? '百步语音协作补丁未生效（百步可能已升级）· 重跑补丁后重启 WestPlay' : '';
        diagCoop.textContent = COOP_LABELS[snap.coop] || '—';
        diagCoop.classList.toggle('warn', coopStale);
        diagBaibu.textContent = baibuDiagLabel(snap);
        diagSource.textContent = snap.metresSource ? SOURCE_LABELS[snap.metresSource] || snap.metresSource : '—';
        diagScale.textContent = Number.isFinite(snap.scaleValue) ? Number(snap.scaleValue).toFixed(1) : '—';
        diagLast.textContent = snap.last
          ? `${KIND_LABELS[snap.last] || snap.last}${FORM_LABELS[snap.form] ?? ''}`
          : '—';
        const yieldStatus = yieldLabel(snap);
        const yieldReason = snap.yield && YIELD_REASON_LABELS[snap.yield] ? YIELD_REASON_LABELS[snap.yield] : '';
        // 原因文案和状态同名时（如两边都是「可播报」）不重复写两遍。
        diagYield.textContent =
          !snap.active && !snap.yield
            ? '—'
            : yieldReason && yieldReason !== yieldStatus
              ? `${yieldStatus} · ${yieldReason}`
              : yieldStatus;
      };

      /** 设置面板展示。 */
      const showSettings = () => {
        open = !open;
        settings.hidden = !open;
        gear.setAttribute('aria-expanded', open ? 'true' : 'false');
        gear.classList.toggle('active', open);
      };

      gear.addEventListener('click', showSettings);
      toggle.addEventListener('click', () => ctx.toggleAuto());
      test.addEventListener('click', () => ctx.preview());
      chime.addEventListener('click', () => ctx.chime());
      distMode.addEventListener('click', () => ctx.toggleRealDistance());
      volume.addEventListener('input', () => ctx.setSetting('volume', Number(volume.value) / 100));
      // 用 input 不用 change：拖动过程中数值和播报阈值就跟着走，松手不用再确认。
      approach.addEventListener('input', () => ctx.setSetting('approachMetres', Number(approach.value)));
      yieldMode.addEventListener('change', () => ctx.setSetting('voiceYield', yieldMode.value));
      welcome.addEventListener('change', () => ctx.setSetting('welcome', welcome.checked));
      realDistance.addEventListener('change', () => ctx.setSetting('realDistance', realDistance.checked));

      container.appendChild(root);
      paint(ctx.snapshot());
      unsubscribe = ctx.subscribe(paint);

      // ---- 一次性的尺寸诊断 ----
      try {
        const box = container.getBoundingClientRect?.();
        const rect = root.getBoundingClientRect?.();
        const view = doc.defaultView;
        const style = view?.getComputedStyle?.(root);
        /** @param {{left?: number, top?: number} | undefined} value */
        const at = (value) => `${Math.round(value?.left ?? 0)},${Math.round(value?.top ?? 0)}`;
        api.log(
          `挂载 容器=${container.tagName ?? '?'}.${container.className || '-'} ${Math.round(box?.width ?? 0)}x${Math.round(
            box?.height ?? 0,
          )} 根=${Math.round(rect?.width ?? 0)}x${Math.round(rect?.height ?? 0)}@${at(rect)} display=${style?.display ?? '?'} position=${
            style?.position ?? '?'
          }`,
        );
      } catch {
        /* 拿不到就算了 */
      }
      // 第二帧再确认一次：首帧 0 宽、下一帧才撑开的情况在黑屏里很常见。
      const check = setTimeout(() => {
        if (disposed) return;
        try {
          const rect = root.getBoundingClientRect?.();
          api.log(`布局 300ms 根=${Math.round(rect?.width ?? 0)}x${Math.round(rect?.height ?? 0)}`);
        } catch {
          /* 拿不到就算了 */
        }
      }, 300);

      return () => {
        disposed = true;
        clearTimeout(check);
        unsubscribe();
        try {
          root.remove();
        } catch {
          /* 已经移除 */
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      api.log(`界面挂载失败：${message}`);
      root.textContent = `界面出错：${message}（播报仍在运行）`;
      try {
        container?.appendChild?.(root);
      } catch {
        /* 什么都做不了 */
      }
      return () => {
        try {
          root.remove();
        } catch {
          /* 已经移除 */
        }
      };
    }
  };
}
