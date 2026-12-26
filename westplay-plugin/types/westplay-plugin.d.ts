/**
 * WestPlay 3.1.0 车机插件接口声明（3.1.2 复核未变）。
 *
 * 来源：实机 ui/assets/cabin-*.js 的加载器与 api 对象字面量（反编译），
 * 以及官方插件 baibu 的 entry.js 实际用法。标注「实测」的是从原码读到的行为；
 * 标注「未验证」的是字段存在、语义只能运行时确认。
 */

export interface PluginManifest {
  /** 必须与 plugins.json 中的目录名完全一致，否则抛 'Invalid manifest/API'。 */
  id: string;
  name: string;
  /** 必须是字符串，不能是 number。 */
  version: string;
  /** 必须严格等于 1。 */
  api: 1;
  /** 相对插件目录，不能以 / 开头，不能含 ? # % :。 */
  entry: string;
  styles?: string[];
  /** 给了就必须 title / setting / page 三个字符串。 */
  clusterCard?: { title: string; setting: string; page: string };
  mapCard?: Record<string, unknown>;
}

export interface AppDefinition {
  /** /^[a-zA-Z0-9_-]{1,64}$/，不能与其他插件重复。 */
  id: string;
  name: string;
  /** 宿主调用 render(container, api)，返回值当卸载函数；container 是 div.screen.app-window。 */
  render: (container: HTMLElement, api?: PluginApi) => (() => void) | void;
  /** 相对路径由宿主按插件目录解析。 */
  icons: { light: string; dark: string };
  /** 主屏排序位，宿主按升序，缺省 999。 */
  launcher?: number;
  /** 百步的 laneNav 用它让地图在应用切换后保留。 */
  occupiesMap?: boolean;
  sidebar?: number;
  [extra: string]: unknown;
}

export interface CabSpeaker {
  channel?: 'left' | 'right' | 'both';
  band?: [number, number];
  level?: number;
  delay?: number;
  at: [number, number, number];
}

export interface CabState {
  speakers: CabSpeaker[];
  head: { x: number; y: number; z: number; heading: number; pitch: number };
  outside?: boolean;
  distance?: number;
}

export interface Telemetry {
  paused?: boolean;
  speed?: number;
  speedLimit?: number;
  /** 到导航终点的剩余距离，米。 */
  navigationDistance?: number;
  /** 到导航终点的剩余时间，分钟。 */
  navigationTime?: number;
  gameTime?: number;
  [extra: string]: unknown;
}

export interface RouteDistance {
  id: string;
  nodes: Array<{ position: [number, number]; forward?: [number, number] }>;
  /** distances[i] = 节点 i 到终点剩余距离（米，游戏刻度）。 */
  distances: number[];
  heights?: number[];
  coachStops?: number[];
  activeEnd?: number;
  /** 客运站在路线上的锚点：[节点序号, { position, span }]。 */
  coachAnchors?: Array<[number, { position: number[]; span: number | null }]>;
}

export interface Stage {
  source?: string;
  sourceName?: string;
  target?: string;
  targetName?: string;
  distance?: number;
  travelled?: number;
  due?: number;
  stageTime?: number;
  stops?: Array<{ name?: string }>;
}

export interface LiveState {
  telemetry: Telemetry | null;
  job: { destinationCity?: string; [extra: string]: unknown } | null;
  coach?: { currentStage?: number; stageArrival?: number; stageCount?: number; coachStops?: number[]; activeEnd?: number };
  schedule?: { stages?: Stage[] };
  route: RouteDistance | null;
  routeNext: number;
  routeStops: number[];
  gameShown?: boolean;
  menuGone?: boolean;
  [extra: string]: unknown;
}

export interface LiveStore {
  getState(): LiveState;
  subscribe(listener: () => void): () => void;
}

export interface PluginApi {
  version: 1;
  id: string;
  asset: (path: string) => string;
  /** 写进 app.log，宿主加前缀 `cabin: [plugin:<id>]`。 */
  log: (message: unknown) => void;
  report?: (error: unknown) => void;

  apps: {
    register(app: AppDefinition): void;
    open(id: string): void;
  };

  state: {
    live: LiveStore;
    cabin?: LiveStore;
    useText?: (...args: any[]) => any;
    useClockStyle?: (...args: any[]) => any;
  };

  map: {
    current: () => unknown;
    onFrame(cb: (...args: any[]) => void): () => void;
    routeProgress: () => { spans: unknown[]; progress: number } | null;
    toLngLat: (x: number, z: number) => [number, number];
    fromLngLat: (lng: number, lat: number) => [number, number];
    bearingOf: (...args: any[]) => number;
    recentre: () => void;
    measure: (text: string, font?: string) => number;
    [extra: string]: unknown;
  };

  navigation: Record<string, (...args: any[]) => unknown>;

  places: {
    usePlaces: (...args: any[]) => any[];
    useTruckAt: (...args: any[]) => unknown;
    along: (...args: any[]) => unknown;
    /** 实测签名：(places, kind, from, limit?)；插件拿不到 places 目录，不要用。 */
    nearby: (places: any[], kind: string, from: unknown, limit?: number) => any[];
  };

  audio: {
    onCab: (cb: (cab: CabState) => void) => () => void;
    cab: () => CabState | null;
    /** 只压宿主播放器注册表；百步自建 WebAudio 不受影响。 */
    duck: (n: number | boolean) => void;
  };

  storage: {
    get: (key: string, fallback?: unknown) => unknown;
    set: (key: string, value: unknown) => void;
  };

  lifecycle: {
    add: (dispose: () => void) => () => void;
    interval: (cb: () => void, ms: number) => () => void;
  };

  dashboard: {
    /** 在仪表板上叠一个 React 组件；position 默认 'hud'。没有返回卸载函数。 */
    overlay: (appId: string, component: unknown, position?: 'hud' | string) => void;
  };

  ui: {
    React: any;
    jsx: { jsx: Function; jsxs: Function };
    render: (container: HTMLElement, vnode: unknown) => () => void;
    useShallow: <T>(selector: (state: any) => T) => (state: any) => T;
    MapView: unknown;
    PlaceCard: unknown;
    PlaceList: unknown;
    ManeuverGlyph: unknown;
    format: Record<string, (...args: any[]) => string>;
  };
}
