/**
 * WestPlay 3.1.0 车机插件 API 的类型声明。
 *
 * 来源：实机包 ui/assets/cabin-*.js 里加载器与 api 对象字面量的实际代码（反编译），
 * 加上官方插件 baibu 的 entry.js 真实用法。凡标「实测」的是从代码里读到的行为；
 * 标「未验证」的是字段存在、但语义只能运行时确认。
 *
 * 加载器契约（cabin-*.js）：
 *   fetch('/plugins/plugins.json')           JSON 字符串数组，≤64 项，
 *                                            每项匹配 /^[a-z0-9][a-z0-9_-]{0,63}$/
 *   fetch(`/plugins/<id>/plugin.json`)       清单，校验见 PluginManifest
 *   import(<entry>)，取 default ?? activate  必须是函数，返回值当卸载函数
 *   整段被 Promise.race 包着，超时 5 秒      → activate 必须快速 resolve
 */

export interface PluginManifest {
  /** 必须与 plugins.json 中的目录名完全一致（实测：不一致抛 'Invalid manifest/API'）。 */
  id: string;
  name: string;
  /** 必须是字符串，不能是 number。 */
  version: string;
  /** 必须严格等于 1，否则抛 'Invalid manifest/API'。 */
  api: 1;
  /** 相对插件目录的入口，不能以 / 开头，不能含 ? # % :。 */
  entry: string;
  /** 可选，同样受路径规则约束。 */
  styles?: string[];
  /** 可选；给了就要求 title / setting / page 都是字符串（实测）。 */
  clusterCard?: { title: string; setting: string; page: string };
  /** 可选；加载器不校验，由伴侣端读（百步用它做「已安装」卡片）。 */
  mapCard?: Record<string, unknown>;
}

/** activate 可以返回清理函数，插件卸载时被调用。 */
export type Uninstall = () => void;
export type Activate = (api: PluginApi) => void | Uninstall | Promise<void | Uninstall>;

export interface AppDefinition {
  /** /^[a-zA-Z0-9_-]{1,64}$/ 且不能与其他插件重复；重复会在 commit 时抛 'Duplicate plugin app'。 */
  id: string;
  /** 必填，空值会让 register 抛错。 */
  name: string;
  /** 必填，函数。宿主调用 render(container)，返回值当卸载函数。 */
  render: (container: HTMLElement) => (() => void) | void;
  /** 必填，两个都必须是字符串；相对路径由宿主按插件目录解析。 */
  icons: { light: string; dark: string };
  /** 可选，主屏排序位（宿主按 launcher 升序，缺省 999）。 */
  launcher?: number;
  [extra: string]: unknown;
}

export interface CabSpeaker {
  /** 'both' 时左右各取一半。 */
  channel?: 'left' | 'right' | 'both';
  /** [低频, 高频]，0 表示不切。 */
  band?: [number, number];
  /** dB。 */
  level?: number;
  /** 毫秒。 */
  delay?: number;
  at: [number, number, number];
}

export interface CabState {
  speakers: CabSpeaker[];
  head: { x: number; y: number; z: number; heading: number; pitch: number };
  outside?: boolean;
  distance?: number;
}

/** zustand 风格的 store；实测同时提供 getState / subscribe。 */
export interface LiveStore {
  getState(): LiveState;
  subscribe(listener: () => void): () => void;
}

export interface Telemetry {
  paused?: boolean;
  speed?: number;
  speedLimit?: number;
  /** 到导航终点的剩余距离，米。 */
  navigationDistance: number;
  /** 到导航终点的剩余时间，分钟。 */
  navigationTime: number;
  gameTime?: number;
  displayedGear?: number;
  [extra: string]: unknown;
}

export interface RouteDistance {
  id: string;
  nodes: Array<{ position: [number, number]; forward: [number, number] }>;
  /** distances[i] = 节点 i 到终点剩余距离（米，游戏刻度）。实测来源 nodes[i][4]。 */
  distances: number[];
  heights: number[];
  /** 3.1.0 的 route 对象里没有这两项，站表在 LiveState.routeStops。 */
  coachStops?: number[];
  activeEnd?: number;
}

export interface LiveState {
  /** 实测 getState().telemetry 可取；是快照对象。 */
  telemetry: Telemetry | null;
  /** 货物/客运任务；客运终点城市在 destinationCity（显示名，不是 token）。 */
  job: { id?: string; destinationCity?: string; destinationCompany?: string; [extra: string]: unknown } | null;
  /** 未验证：3.1.0 的 store 初始化里没有这个字段，可能在接客运单后才出现。 */
  coach?: { currentStage?: number; coachStops?: number[]; activeEnd?: number; stops?: Array<{ name?: string }> };
  /** 未验证：同上，stages[i].distance / travelled 是分段里程。 */
  schedule?: { stages?: Array<{ distance?: number; travelled?: number; stageTime?: number; stops?: Array<{ name?: string }> }> };
  route: RouteDistance | null;
  /** 当前节点序号。 */
  routeNext: number;
  /** 客运站在路线上的节点序号。 */
  routeStops: number[];
  gameShown?: boolean;
  menuGone?: boolean;
  [extra: string]: unknown;
}

export interface PluginApi {
  /** 目前恒为 1。 */
  version: 1;
  id: string;
  /** 把相对插件目录的路径解析成可 fetch 的 URL（带配对令牌）。 */
  asset: (path: string) => string;
  /** 写进 app.log，宿主加前缀 `cabin: [plugin:<id>]`。 */
  log: (message: unknown) => void;
  report?: (error: unknown) => void;

  apps: {
    /** 非法或不唯一时抛 Error('Invalid/duplicate plugin app')，不说明哪一项错。 */
    register(app: AppDefinition): void;
    open(id: string): void;
  };

  state: {
    live: LiveStore;
    cabin?: unknown;
    /** 宿主侧 hook，可在插件组件里调用（用宿主给的 React，不要自带一份）。 */
    useText?: (...args: any[]) => any;
    useClockStyle?: (...args: any[]) => any;
  };

  map: {
    current: () => unknown;
    onFrame(cb: (...args: any[]) => void): () => void;
    /** 地图上已画出的路线进度（spans + progress），不是「下一站距离」。 */
    routeProgress: () => { spans: unknown[]; progress: number } | null;
    toLngLat: (x: number, z: number) => [number, number];
    fromLngLat: (lng: number, lat: number) => [number, number];
    bearingOf: (...args: any[]) => number;
    recentre: () => void;
    measure: (text: string, font?: string) => number;
    [extra: string]: unknown;
  };

  navigation: Record<string, (...args: any[]) => unknown>;
  places: Record<string, (...args: any[]) => unknown>;

  audio: {
    /** 订阅驾驶室音响；speakers 为空（空间音效关闭 / 车型未知）时不回调。返回取消订阅函数。 */
    onCab: (cb: (cab: CabState) => void) => () => void;
    /** 当前车内喇叭；取不到返回 null。 */
    cab: () => CabState | null;
    /** n 是音量系数（0–1）；实测传 false 可恢复。只作用于本插件自己的音源。 */
    duck: (n: number | boolean) => void;
  };

  storage: {
    /** 宿主存在 localStorage 的 `westplay.plugins.<id>.<key>` 下。 */
    get: (key: string, fallback?: unknown) => unknown;
    set: (key: string, value: unknown) => void;
  };

  lifecycle: {
    add: (dispose: () => void) => () => void;
    /** 宿主会把 ms 夹到 ≥16；返回的清理函数已挂在生命周期上。 */
    interval: (cb: () => void, ms: number) => () => void;
  };

  dashboard: {
    /** 在仪表盘上叠一个组件，position 默认 'hud'。 */
    overlay: (appId: string, component: unknown, position?: 'hud' | string) => void;
  };

  ui: {
    /** React 命名空间本体（含 useState / useEffect / createElement）。 */
    React: any;
    /** jsx 运行时：{ jsx, jsxs }。 */
    jsx: { jsx: Function; jsxs: Function };
    /** React 18 createRoot；返回卸载函数。vnode 会被包进宿主的错误边界。 */
    render: (container: HTMLElement, vnode: unknown) => () => void;
    useShallow: <T>(selector: (state: any) => T) => (state: any) => T;
    MapView: unknown;
    PlaceCard: unknown;
    PlaceList: unknown;
    ManeuverGlyph: unknown;
    format: Record<string, (...args: any[]) => string>;
  };

  /** 未验证：manifest 没声明 clusterCard 时这里为空。 */
  clusterCard?: unknown;
}
