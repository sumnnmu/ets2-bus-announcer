// @ts-check
/**
 * 唯一的 api 访问层。全项目只有这个文件允许出现 `api.*`。
 *
 * 这里的签名不是猜的，是从 WestPlay 3.1.0 的加载器和车机包里读出来的：
 *   ui/plugins/<id>/plugin.json  →  { id, name, version, api: 1, entry, styles[] }
 *   activate(api) 必须在 5 秒内 resolve（宿主有超时，超时即整体回滚）。
 *
 * 降级规则：version 不是 1 时不注册界面，只保留日志与音频，绝不白屏。
 */

export const SUPPORTED_VERSION = 1;

/**
 * @typedef {object} CabSpeaker
 * @property {'left'|'right'|'both'} [channel]
 * @property {[number, number]} [band]
 * @property {number} [level]
 * @property {number} [delay]
 * @property {[number, number, number]} at
 *
 * @typedef {object} CabState
 * @property {CabSpeaker[]} speakers
 * @property {{x:number,y:number,z:number,heading:number,pitch:number}} head
 * @property {boolean} [outside]
 * @property {number} [distance]
 *
 * @typedef {object} LiveState
 * @property {any} telemetry
 * @property {any} job
 * @property {any} coach
 * @property {any} schedule
 * @property {any} route
 * @property {number} routeNext
 * @property {number[]} routeStops
 *
 * @typedef {object} CoachApi
 * @property {number} version
 * @property {boolean} compatible
 * @property {(message: unknown) => void} log
 * @property {(path: string) => string} asset
 * @property {(app: any) => boolean} registerApp
 * @property {() => LiveState | null} live
 * @property {((cb: (state: LiveState | null) => void) => () => void)} watchLive
 * @property {() => CabState | null} cab
 * @property {((cb: (cab: CabState) => void) => () => void)} onCab
 * @property {(on: boolean) => void} duck
 * @property {(x: number, z: number) => number[]} toLngLat
 * @property {(point: number[], radius: number) => any} nearby
 * @property {{get: (key: string, fallback: any) => any, set: (key: string, value: any) => void}} storage
 * @property {(cb: () => void) => () => void} interval
 * @property {(container: HTMLElement, vnode: any) => () => void} render
 * @property {any} React
 * @property {(tag: string, props?: any, ...children: any[]) => any} h
 * @property {() => Record<string, unknown>} probe
 */

/** 安全序列化：循环引用、函数、BigInt 都不会抛。 */
export function safeJson(value) {
  const seen = new WeakSet();
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'function') return `[fn ${item.name || 'anonymous'}]`;
      if (typeof item === 'bigint') return String(item);
      if (typeof item === 'object' && item !== null) {
        if (seen.has(item)) return '[circular]';
        seen.add(item);
      }
      return item;
    }) ?? String(value);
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
 * @returns {CoachApi}
 */
export function adapt(raw) {
  const api = /** @type {Record<string, any>} */ (raw ?? {});
  const version = typeof api.version === 'number' ? api.version : -1;
  const compatible = version === SUPPORTED_VERSION;

  /** @type {(message: unknown) => void} */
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

  /** 插件目录内的相对路径 → 可取的 URL。 */
  const asset = (path) => {
    try {
      return typeof api.asset === 'function' ? String(api.asset(path)) : path;
    } catch {
      return path;
    }
  };

  /** 注册主屏应用。失败不会抛，只是不显示。 */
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

  /** 读一次实时状态。宿主用的是 zustand 风格的 store，getState() 是同步的。 */
  const live = () => {
    try {
      const store = api.state?.live;
      if (store && typeof store.getState === 'function') return /** @type {LiveState} */ (store.getState());
      if (store && typeof store === 'object') return /** @type {LiveState} */ (store);
    } catch (error) {
      log(`读实时状态失败：${String(error)}`);
    }
    return null;
  };

  /**
   * 订阅实时状态。优先用 store.subscribe（能拿到即时回调），
   * 没有就退回 4 Hz 轮询——对外表现一致。
   * @param {(state: LiveState | null) => void} cb
   */
  const watchLive = (cb) => {
    const store = api.state?.live;
    if (store && typeof store.subscribe === 'function') {
      try {
        const stop = store.subscribe(() => cb(live()));
        cb(live());
        return typeof stop === 'function' ? stop : () => {};
      } catch (error) {
        log(`订阅实时状态失败，退回轮询：${String(error)}`);
      }
    }
    cb(live());
    return interval(() => cb(live()), 250);
  };

  const cab = () => {
    try {
      if (typeof api.audio?.cab === 'function') {
        const value = api.audio.cab();
        return value && Array.isArray(value.speakers) && value.speakers.length > 0 ? /** @type {CabState} */ (value) : null;
      }
    } catch {
      /* 没有 cab 信息不是错误 */
    }
    return null;
  };

  /** @type {((cb: (cab: CabState) => void) => () => void)} */
  const onCab = (cb) => {
    try {
      if (typeof api.audio?.onCab === 'function') {
        const stop = api.audio.onCab((value) => {
          if (value && Array.isArray(value.speakers) && value.speakers.length > 0) cb(value);
        });
        return typeof stop === 'function' ? stop : () => {};
      }
    } catch (error) {
      log(`onCab 失败：${String(error)}`);
    }
    return () => {};
  };

  /**
   * 播报时压低别的音源。
   * 宿主实现（cabin-*.js 的 Pp）：duck(truthy) 把已注册的播放器降到 0.2，
   * duck(false) 恢复；按插件 id 计数，只有第一个请求真正触发。
   * 注意：只覆盖进宿主播放器注册表的音源，别的插件自建 WebAudio 图的管不到。
   */
  const duck = (on) => {
    try {
      if (typeof api.audio?.duck === 'function') api.audio.duck(on ? true : false);
    } catch {
      /* 不是关键路径，失败就算了 */
    }
  };

  /** 世界坐标 → 经纬度。宿主没有这套 API 时原样返回。 */
  const toLngLat = (x, z) => {
    try {
      const value = api.map?.toLngLat?.(x, z);
      if (Array.isArray(value) && value.length >= 2) return value;
    } catch {
      /* 退回原值 */
    }
    return [x, z];
  };

  /**
   * 附近地点。宿主没公开签名，按常见几种形态依次试，都失败就返回 null。
   * 这是"不依赖站表也能知道站名"的唯一入口，失败不算错误。
   */
  const nearby = (point, radius) => {
    const fn = api.places?.nearby;
    if (typeof fn !== 'function') return null;
    const attempts = [() => fn(point, radius), () => fn(point, { radius }), () => fn(point)];
    for (const attempt of attempts) {
      try {
        const value = attempt();
        if (value) return value;
      } catch {
        /* 试下一种形态 */
      }
    }
    return null;
  };

  /** 宿主把插件设置存在 localStorage 里，键名由宿主加前缀。 */
  const storage = {
    /** @param {string} key @param {any} fallback */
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
    /** @param {string} key @param {any} value */
    set(key, value) {
      try {
        api.storage?.set?.(key, value);
      } catch (error) {
        log(`写设置失败：${String(error)}`);
      }
    },
  };

  /**
   * 定时器。宿主会把它挂到插件生命周期上，插件卸载时自动清。
   * 宿主内部用 Math.max(ms, 16) 夹下限。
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

  /** 把 React 元素挂到宿主给的容器上。返回卸载函数。 */
  const render = (container, vnode) => {
    try {
      if (typeof api.ui?.render === 'function') {
        const stop = api.ui.render(container, vnode);
        return typeof stop === 'function' ? stop : () => {};
      }
    } catch (error) {
      log(`ui.render 失败：${String(error)}`);
    }
    return () => {};
  };

  const React = (() => {
    try {
      return api.ui?.React ?? null;
    } catch {
      return null;
    }
  })();

  /** createElement：有 React 就用 React 的，没有就手搓一个最小 vnode。 */
  const h = (tag, props, ...children) => {
    if (React && typeof React.createElement === 'function') return React.createElement(tag, props, ...children);
    return { tag, props: props ?? {}, children };
  };

  /** 诊断用：把宿主注入的形状吐出来。只在启动时打一次。 */
  const probe = () => ({
    version,
    compatible,
    apiKeys: keysOf(api),
    uiKeys: keysOf(api.ui),
    stateKeys: keysOf(api.state),
    mapKeys: keysOf(api.map),
    hasReact: !!React,
    hasUiRender: typeof api.ui?.render === 'function',
    hasStorage: typeof api.storage?.get === 'function',
    hasCab: typeof api.audio?.cab === 'function',
    hasOnCab: typeof api.audio?.onCab === 'function',
    hasOverlay: typeof api.dashboard?.overlay === 'function',
  });

  return {
    version,
    compatible,
    log,
    asset,
    registerApp,
    live,
    watchLive,
    cab,
    onCab,
    duck,
    toLngLat,
    nearby,
    storage,
    interval,
    render,
    React,
    h,
    probe,
  };
}
