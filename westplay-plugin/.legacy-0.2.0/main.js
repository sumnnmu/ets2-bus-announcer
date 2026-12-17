// @ts-check
/**
 * 车机应用入口。
 *
 * 界面用纯 DOM，不用 React：宿主虽然提供 api.ui.React / ui.render，
 * 但那套一旦组件抛错就是一片黑，远端看不出问题出在哪。
 * 这里自己 append DOM 到容器，任何异常都把原文写进界面，一眼能看见。
 *
 * 播报引擎不依赖界面：activate 时就起 250 ms 定时器，
 * 所以开着车、车机停在别的页面，报站照样跑。
 *
 * 宿主约束：activate 必须在 5 秒内 resolve（内部有 Promise.race 超时，
 * 超时整体回滚），所以这里不做任何等待磁盘/网络的事。
 */

import { adapt, safeJson } from './adapter.js';
import { createPlayer } from './player.js';
import { createEngine } from './engine.js';

const APP_ID = 'coachannouncer';
const APP_NAME = '客运报站';
/** 播报音量，留点余量，免得和车内导航语音一样响。 */
const VOLUME = 0.85;

/** @param {number} metres */
function formatDistance(metres) {
  if (!Number.isFinite(metres)) return '—';
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10000 ? 1 : 0)} km`;
}

/** 静态骨架，没有插值，所以用 innerHTML 是安全的。 */
const TEMPLATE = `
  <header class="ca-head">
    <h1>${APP_NAME}</h1>
    <span class="ca-pill" data-k="pill"><i></i><b data-k="pillText">—</b></span>
  </header>
  <div class="ca-main">
    <div class="ca-distance" data-k="distance">—</div>
    <div class="ca-sub" data-k="sub"></div>
    <div class="ca-station" data-k="station"></div>
  </div>
  <div class="ca-actions">
    <button class="ca-btn" type="button" data-act="toggle">暂停自动播报</button>
    <button class="ca-btn ghost" type="button" data-act="test">试听这一段</button>
    <button class="ca-btn ghost" type="button" data-act="chime">响一声</button>
  </div>
  <footer class="ca-foot">
    <span data-k="last"></span>
    <span data-k="speakers"></span>
    <span data-k="src"></span>
  </footer>`;

/**
 * @param {unknown} raw
 */
export function activate(raw) {
  const api = adapt(raw);
  api.log(`启动 · version=${api.version} compatible=${api.compatible}`);
  api.log(`宿主能力 ${safeJson(api.probe())}`);

  const player = createPlayer(api);
  /** @type {Set<(view: any) => void>} */
  const listeners = new Set();

  const engine = createEngine(api, player, {
    enabled: api.storage.get('auto', true) !== false,
    onUpdate: (view) => {
      for (const listener of listeners) {
        try {
          listener({ ...view });
        } catch {
          /* 某个订阅者出错不影响其他人 */
        }
      }
    },
  });

  engine.start();

  /**
   * 容器由宿主给。这里直接 append 自己的 DOM，不经过 React。
   * @param {HTMLElement} container
   * @returns {() => void}
   */
  function mount(container) {
    const root = document.createElement('section');
    root.className = 'ca-app';
    try {
      root.innerHTML = TEMPLATE;
      if (!container || typeof container.appendChild !== 'function') {
        api.log('容器无效，界面无法挂载');
        return () => {};
      }
      container.appendChild(root);

      // 一次性的布局诊断：黑屏时靠这两行判断是"面板没画出来"还是"画出来但被压成零宽"。
      try {
        api.log(`容器 tag=${String(container.tagName ?? '?')} class=${String(container.className ?? '?')} 子节点=${container.childNodes?.length ?? '?'}`);
      } catch {
        /* 拿不到就算了 */
      }

      /** @param {string} key */
      const node = (key) => /** @type {HTMLElement | null} */ (root.querySelector(`[data-k="${key}"]`));

      const parts = {
        pill: node('pill'),
        pillText: node('pillText'),
        distance: node('distance'),
        sub: node('sub'),
        station: node('station'),
        last: node('last'),
        speakers: node('speakers'),
        src: node('src'),
      };

      let auto = engine.enabled;

      /** @param {any} view */
      const paint = (view) => {
        const active = view?.active === true;
        parts.pill?.classList.toggle('on', auto);
        if (parts.pillText) parts.pillText.textContent = auto ? '自动播报' : '已暂停';

        if (active) {
          if (parts.distance) parts.distance.textContent = formatDistance(view.metres);
          if (parts.sub) {
            const leg = view.leg ? ` · 班次第 ${view.leg} 段` : '';
            parts.sub.textContent = `下一站 · 第 ${(view.index ?? 0) + 1}/${view.total ?? 0} 站${leg}${view.isLast ? ' · 终点站' : ''}`;
          }
          if (parts.station) {
            const label = view.name || '(站名未知)';
            parts.station.textContent = view.slug && view.slug !== view.name ? `${label} · ${view.slug}` : label;
          }
        } else {
          if (parts.distance) parts.distance.textContent = '—';
          if (parts.sub) parts.sub.textContent = '未在客运任务中';
          if (parts.station) parts.station.textContent = '接到客运合同后这里显示下一站与剩余距离';
        }
        if (parts.last) parts.last.textContent = `最近播报：${view?.last || '—'}`;
        if (parts.src) parts.src.textContent = view?.slug ? `音源 audio/stations/${view.slug}.ogg` : '音源 —';
      };

      const toggleButton = /** @type {HTMLButtonElement | null} */ (root.querySelector('[data-act="toggle"]'));
      const testButton = /** @type {HTMLButtonElement | null} */ (root.querySelector('[data-act="test"]'));

      const onToggle = () => {
        auto = !auto;
        engine.setEnabled(auto);
        api.storage.set('auto', auto);
        if (toggleButton) toggleButton.textContent = auto ? '暂停自动播报' : '开启自动播报';
        api.log(`自动播报 ${auto ? '开' : '关'}`);
        paint(engine.view);
      };

      const onTest = () => {
        const view = engine.view;
        if (!view?.active) return;
        void engine.test(view.isLast ? 'terminal_soon' : 'next', view.slug ? [view.slug] : []);
      };

      const onChime = () => {
        void player.playSequence(['audio/chime.ogg'], { volume: VOLUME });
      };

      toggleButton?.addEventListener('click', onToggle);
      testButton?.addEventListener('click', onTest);
      root.querySelector('[data-act="chime"]')?.addEventListener('click', onChime);
      if (toggleButton) toggleButton.textContent = auto ? '暂停自动播报' : '开启自动播报';

      listeners.add(paint);
      paint({ ...engine.view });

      try {
        const box = container.getBoundingClientRect?.();
        const panel = root.getBoundingClientRect();
        api.log(`界面尺寸 容器=${box ? `${Math.round(box.width)}x${Math.round(box.height)}` : 'n/a'} 面板=${Math.round(panel.width)}x${Math.round(panel.height)}`);
      } catch {
        /* 拿不到就算了 */
      }

      // 车内喇叭数量，顺带证明 api.audio.cab 可用
      const showSpeakers = (cab) => {
        if (parts.speakers) parts.speakers.textContent = `车内喇叭：${cab?.speakers?.length ?? 0}`;
      };
      showSpeakers(api.cab());
      const stopCab = api.onCab(showSpeakers);

      return () => {
        listeners.delete(paint);
        stopCab();
        toggleButton?.removeEventListener('click', onToggle);
        testButton?.removeEventListener('click', onTest);
        root.remove();
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      api.log(`界面挂载失败：${message}`);
      root.className = 'ca-app';
      root.textContent = `界面出错：${message}（播报仍在运行）`;
      try {
        container?.appendChild?.(root);
      } catch {
        /* 什么都做不了 */
      }
      return () => root.remove();
    }
  }

  const registered = api.registerApp({
    id: APP_ID,
    name: APP_NAME,
    launcher: 12,
    icons: { light: api.asset('icon.svg'), dark: api.asset('icon.svg') },
    render: mount,
  });
  api.log(`注册主屏应用：${registered ? '成功' : '跳过'}`);

  return () => {
    api.log('卸载');
    engine.stop();
    listeners.clear();
  };
}

export default activate;
