// @ts-check
/**
 * 唯一的 api 访问层。全项目只有这个文件允许出现 `api.*`。
 *
 * 签名来自 WestPlay 3.1.0 实机包（ui/assets/cabin-*.js 的插件加载器与 api 对象字面量），
 * 不是猜的。规则：
 *   - activate(api) 必须在 5 秒内 resolve，所以这里不做任何等待
 *   - version !== 1 时不注册界面，只保留日志和音频，绝不白屏
 *   - 任何宿主能力缺失都降级，不抛错
 */

export const SUPPORTED_VERSION = 1;

/**
 * 安全序列化：循环引用、函数、BigInt 都不会抛。
 * @param {unknown} value
 */
export function safeJson(value) {
  const seen = new WeakSet();
  /**
   * @param {string} _key
   * @param {any} item
   */
  const replacer = (_key, item) => {
    if (typeof item === 'function') return `[fn ${item.name || 'anonymous'}]`;
    if (typeof item === 'bigint') return String(item);
    if (typeof item === 'object' && item !== null) {
      if (seen.has(item)) return '[circular]';
      seen.add(item);
    }
    return item;
  };
  try {
    return JSON.stringify(value, replacer) ?? String(value);
  } catch {
    return String(value);
  }
}

/** @param {unknown} value */
function keysOf(value) {
  if (typeof value !== 'object' || value === null) return `[${typeof value}]`;
  return Object.keys(/** @type {Record<string, unknown>} */ (value));
}

/**
 * @param {unknown} raw 宿主传给 activate 的对象
 */
export function adapt(raw) {
  const api = /** @type {Record<string, any>} */ (raw ?? {});
  const version = typeof api.version === 'number' ? api.version : -1;
  const compatible = version === SUPPORTED_VERSION;

  /** @param {unknown} message */
  const log = (message) => {
    const text = typeof message === 'string' ? message : safeJson(message);
    try {
      if (typeof api.log === 'function') {
        api.log(`[coach] ${text}`);
        return;
      }
    } catch {
      /* 宿主日志坏了就退回 console */
    }
    console.log('[coach]', text);
  };

  /**
   * 插件目录内的相对路径 → 可 fetch 的 URL（宿主带配对令牌）。
   * @param {string} path
   */
  const asset = (path) => {
    try {
      return typeof api.asset === 'function' ? String(api.asset(path)) : path;
    } catch {
      return path;
    }
  };

  /**
   * 定时器。宿主会把它挂到插件生命周期上，卸载时自动清；内部夹到 ≥16 ms。
   * @param {() => void} cb
   * @param {number} ms
   */
  const interval = (cb, ms) => {
    try {
      if (typeof api.lifecycle?.interval === 'function') {
        const stop = api.lifecycle.interval(cb, ms);
        return typeof stop === 'function' ? stop : () => {};
      }
    } catch (error) {
      log(`lifecycle.interval 失败：${String(error)}`);
    }
    const timer = setInterval(cb, Math.max(16, ms));
    return () => clearInterval(timer);
  };

  /**
   * 注册主屏应用。失败不抛，只是不显示。
   * @param {any} app
   */
  const registerApp = (app) => {
    if (!compatible || typeof api.apps?.register !== 'function') {
      log(`registerApp 跳过（version=${version}）：只播报，不显示界面`);
      return false;
    }
    try {
      api.apps.register(app);
      return true;
    } catch (error) {
      log(`registerApp 失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  /**
   * 仪表 HUD。宿主把组件渲染进仪表板，外面有错误边界；没有返回值（卸载由宿主按 owner 清）。
   * @param {string} appId
   * @param {unknown} component
   * @param {'hud'|string} [position]
   */
  const overlay = (appId, component, position = 'hud') => {
    if (!compatible || typeof api.dashboard?.overlay !== 'function') {
      log('dashboard.overlay 不可用，跳过 HUD');
      return false;
    }
    try {
      api.dashboard.overlay(appId, component, position);
      return true;
    } catch (error) {
      log(`dashboard.overlay 失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  /** 宿主地图状态（routeShown / data.scale）；地图页没开过时宿主返回 null。 */
  const mapCurrent = () => {
    try {
      if (typeof api.map?.current === 'function') return api.map.current() ?? null;
    } catch (error) {
      log(`读地图状态失败：${String(error)}`);
    }
    return null;
  };

  /** 宿主另一个 store（cabin）——仅诊断用；没有或读取失败都返回 undefined。 */
  const cabinStore = () => {
    try {
      return api.state?.cabin;
    } catch {
      return undefined;
    }
  };

  /** 同步读一次实时状态（zustand 风格 store）。 */
  const live = () => {
    try {
      const store = api.state?.live;
      if (store && typeof store.getState === 'function') return store.getState();
      if (store && typeof store === 'object') return store;
    } catch (error) {
      log(`读实时状态失败：${String(error)}`);
    }
    return null;
  };

  /**
   * 宿主 store 每帧（30 fps）都可能推一次，报站逻辑 4 次/秒就够。
   * 不节流的话每帧都要解析百步的两份 localStorage、重算行程、刷界面。
   * @param {() => void} fn
   * @param {number} ms
   */
  const throttle = (fn, ms) => {
    let last = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    const run = () => {
      last = Date.now();
      timer = null;
      fn();
    };
    /** @type {(() => void) & {cancel?: () => void}} */
    const wrapped = () => {
      const wait = ms - (Date.now() - last);
      if (wait <= 0) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        run();
        return;
      }
      if (!timer) timer = setTimeout(run, wait);
    };
    wrapped.cancel = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return wrapped;
  };

  /**
   * 订阅实时状态。优先用 store.subscribe；没有就退回 250 ms 轮询。
   * 推送按 250 ms 节流：够快（播报判定本来就按 250 ms 走），又不会每帧烧 CPU。
   * @param {(state: any) => void} cb
   */
  const watchLive = (cb) => {
    const tick = throttle(() => cb(live()), 250);
    const store = api.state?.live;
    if (store && typeof store.subscribe === 'function') {
      try {
        const stop = store.subscribe(tick);
        tick();
        return () => {
          tick.cancel?.();
          if (typeof stop === 'function') stop();
        };
      } catch (error) {
        log(`订阅实时状态失败，退回轮询：${String(error)}`);
      }
    }
    cb(live());
    return interval(() => cb(live()), 250);
  };

  /**
   * 播报时压低宿主注册表里的音源（音乐等）。
   * 百步的语音是自建 WebAudio 图，不在这个注册表里，压不到——它靠 baibu.js 错开时间。
   * @param {boolean} on
   */
  const duck = (on) => {
    try {
      if (typeof api.audio?.duck === 'function') api.audio.duck(on ? true : false);
    } catch {
      /* 不是关键路径 */
    }
  };

  const storage = {
    /**
     * @param {string} key
     * @param {any} fallback
     */
    get(key, fallback) {
      try {
        if (typeof api.storage?.get === 'function') {
          const value = api.storage.get(key, fallback);
          return value === null || value === undefined ? fallback : value;
        }
      } catch (error) {
        log(`读设置失败：${String(error)}`);
      }
      return fallback;
    },
    /**
     * @param {string} key
     * @param {any} value
     */
    set(key, value) {
      try {
        api.storage?.set?.(key, value);
      } catch (error) {
        log(`写设置失败：${String(error)}`);
      }
    },
  };

  const React = (() => {
    try {
      return api.ui?.React ?? null;
    } catch {
      return null;
    }
  })();

  /** 启动时打一次，确认宿主到底给了什么。 */
  const probe = () => ({
    version,
    compatible,
    apiKeys: keysOf(api),
    uiKeys: keysOf(api.ui),
    stateKeys: keysOf(api.state),
    hasReact: !!React,
    hasStorage: typeof api.storage?.get === 'function',
    hasInterval: typeof api.lifecycle?.interval === 'function',
    hasCab: typeof api.audio?.cab === 'function',
    hasOverlay: typeof api.dashboard?.overlay === 'function',
    hasPlaces: typeof api.places?.nearby === 'function',
  });

  return {
    version,
    compatible,
    log,
    asset,
    interval,
    registerApp,
    overlay,
    mapCurrent,
    cabinStore,
    live,
    watchLive,
    duck,
    storage,
    // 地图数据（places 列表、fromLngLat）：站名兜底要用。宿主没给就 undefined，调用方都做了保护。
    map: api.map,
    React,
    probe,
  };
}
