// 假宿主冒烟：activate → 注册应用 → 挂载 → 播报 → 卸载。不启动 WestPlay。
import assert from 'node:assert/strict';

// ---------- 最小 DOM ----------
class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    for (const name of names) this.set.add(name);
    this.sync();
  }
  remove(...names) {
    for (const name of names) this.set.delete(name);
    this.sync();
  }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : !!force;
    if (on) this.set.add(name);
    else this.set.delete(name);
    this.sync();
    return on;
  }
  contains(name) {
    return this.set.has(name);
  }
  sync() {
    this.el._className = [...this.set].join(' ');
  }
}

class FakeEl {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._text = '';
    this._className = '';
    this._listeners = new Map();
    this.classList = new FakeClassList(this);
    this.hidden = false;
  }
  set className(value) {
    this._className = String(value ?? '');
    this.classList.set = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  get className() {
    return this._className;
  }
  set textContent(value) {
    this._text = String(value ?? '');
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  setAttribute(name, value) {
    this[`attr:${name}`] = String(value);
  }
  getAttribute(name) {
    return this[`attr:${name}`] ?? null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }
  dispatch(type) {
    for (const fn of this._listeners.get(type) ?? []) fn({ type, target: this });
  }
  getBoundingClientRect() {
    return { width: 800, height: 480, left: 0, top: 0, right: 800, bottom: 480 };
  }
}

const doc = {
  createElement(tag) {
    return new FakeEl(doc, tag);
  },
  defaultView: {
    getComputedStyle() {
      return { display: 'flex', position: 'absolute' };
    },
  },
};

// ---------- 最小 Audio / fetch ----------
class FakeAudio {
  static instances = [];
  /** true 时 play() 立即 ended；false 时保持播放（测"播报途中让位"要它别自己结束）。 */
  static autoEnd = true;
  constructor(src) {
    this.src = src;
    this.volume = 1;
    this.paused = false;
    FakeAudio.instances.push(this);
  }
  play() {
    this.paused = false;
    this.plays = (this.plays ?? 0) + 1;
    if (FakeAudio.autoEnd) queueMicrotask(() => this.onended?.());
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

globalThis.Audio = FakeAudio;
globalThis.fetch = async () => ({ ok: true });

// ---------- 最小 localStorage（协作协议的牌子写在这里） ----------
const storage = new Map();
const writes = [];
const removed = [];
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(key, value);
    writes.push({ key, value });
  },
  removeItem: (key) => {
    storage.delete(key);
    removed.push(key);
  },
};

// ---------- 假宿主 ----------
function makeState() {
  const distances = [5000, 3000, 1200, 0];
  return {
    telemetry: { paused: false, navigationDistance: 5000, navigationTime: 20 },
    gameShown: true,
    route: {
      id: 'route-1',
      nodes: distances.map((_, index) => ({ position: [index * 100, 0], forward: [1, 0] })),
      distances,
      heights: [0, 0, 0, 0],
      coachStops: [2, 3],
    },
    routeNext: 0,
    routeStops: [],
    coach: { currentStage: 0, stageCount: 1, coachStops: [2, 3] },
    schedule: {
      stages: [
        {
          source: 'bus_stop.city.algeciras',
          sourceName: '阿尔赫西拉斯',
          target: 'bus_stop.city.olhao',
          targetName: '奥良',
        },
      ],
    },
    job: null,
  };
}

function makeHost() {
  const logs = [];
  const listeners = [];
  const settings = new Map();
  const store = {
    state: makeState(),
    getState() {
      return this.state;
    },
    subscribe(fn) {
      listeners.push(fn);
      return () => {
        const index = listeners.indexOf(fn);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    set(next) {
      this.state = next;
      for (const fn of listeners) fn();
    },
  };

  const api = {
    version: 1,
    id: 'coachannouncer',
    logs,
    ducks: [],
    intervals: [],
    asset: (path) => `http://host/plugins/coachannouncer/${path}`,
    log: (message) => logs.push(String(message)),
    apps: {
      register(app) {
        api.app = app;
      },
      open() {},
    },
    state: { live: store },
    audio: {
      cab: () => null,
      onCab: () => () => {},
      duck: (value) => api.ducks.push(value),
    },
    storage: {
      get: (key, fallback) => (settings.has(key) ? settings.get(key) : fallback),
      set: (key, value) => settings.set(key, value),
    },
    lifecycle: {
      interval(cb, ms) {
        api.intervals.push({ cb, ms });
        return () => {};
      },
      add: () => () => {},
    },
    dashboard: {
      overlay(id, component, position) {
        api.overlay = { id, component, position };
      },
    },
    ui: {
      React: {
        createElement: () => ({}),
        useState: () => [null, () => {}],
        useEffect: () => {},
      },
    },
  };
  api.store = store;
  api.settings = settings;
  return api;
}

const api = makeHost();
const mod = await import('../main.js');
const uninstall = mod.activate(api);

assert.ok(api.app, '应注册主屏应用');
assert.equal(api.app.id, 'coachannouncer');
assert.equal(api.app.name, '客运报站');
assert.equal(api.app.launcher, 12);
assert.match(api.app.icons.light, /icon\.svg$/);
assert.equal(typeof api.app.render, 'function');

assert.ok(api.overlay, '应注册仪表 HUD');
assert.equal(api.overlay.id, 'coachannouncer');
assert.equal(api.overlay.position, 'hud');
assert.equal(typeof api.overlay.component, 'function');

// 挂载应用页
const container = doc.createElement('div');
container.className = 'screen app-window';
const unmount = api.app.render(container);
assert.equal(container.children.length, 1, '应挂上一个根节点');
const root = container.children[0];
assert.equal(root.className, 'ca-app');
assert.ok(root.textContent.length > 0, '界面应有内容');
assert.ok(root.getBoundingClientRect().width > 0);
assert.ok(
  api.logs.some((line) => line.includes('挂载 容器=DIV.screen app-window 800x480 根=800x480')),
  '应打印尺寸诊断',
);
assert.ok(api.logs.some((line) => line.includes('注册应用 成功')), '应记录注册成功');

// 真实米数切换按钮：点击切到游戏米数并持久化，再点切回
{
  /** @param {any} node @param {(n: any) => boolean} predicate @returns {any} */
  const findNode = (node, predicate) => {
    if (!node) return null;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
    return null;
  };
  const distBtn = findNode(root, (n) => n.tagName === 'BUTTON' && n.textContent === '距离：真实');
  assert.ok(distBtn, '主屏应有真实米数切换按钮');
  distBtn.dispatch('click');
  assert.equal(api.settings.get('realDistance'), false, '点击后应持久化 realDistance=false');
  assert.equal(distBtn.textContent, '距离：游戏', '按钮文案切到游戏米数');
  distBtn.dispatch('click');
  assert.equal(api.settings.get('realDistance'), true, '再点切回真实米数');
  assert.equal(distBtn.textContent, '距离：真实');
}

// 等播报（HEAD + 三段时间隙）
await new Promise((resolve) => setTimeout(resolve, 400));
const sources = FakeAudio.instances.map((audio) => audio.src);
assert.ok(sources.some((src) => src.endsWith('audio/parts/next.before.ogg')), '应播 before');
assert.ok(sources.some((src) => src.endsWith('audio/stations/olhao.ogg')), '应播站名');
assert.ok(sources.some((src) => src.endsWith('audio/parts/next.after.ogg')), '应播 after');
assert.ok(api.ducks.includes(true) && api.ducks.includes(false), 'duck 应成对出现');

// 协作协议的牌子：起播时写"说到什么时候"，播完清零（供百步补丁礼貌推后）
const untilWrites = writes
  .filter((item) => item.key === 'wp-coach-until')
  .map((item) => JSON.parse(item.value));
assert.ok(untilWrites.length >= 2, '播报应写入协作牌子（起播 + 收口）');
assert.ok(
  untilWrites.some((value) => value.v === 1 && value.until > value.at),
  '起播时写的是未来时刻，补丁才等得住',
);
assert.equal(untilWrites.at(-1).until, 0, '播完必须清零，否则百步会白等 2 秒');
assert.ok(
  untilWrites.some((value) => ['full', 'core', 'name'].includes(value.form)),
  '牌子上要带形态，便于日志核对',
);

// 暂停状态：不应再产生新的播报
const before = FakeAudio.instances.length;
api.store.set({ ...makeState(), telemetry: { paused: true } });
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(FakeAudio.instances.length, before, '暂停时不应播报');

// 宿主不给站名表（schedule=null）时，坐标表兜底要能在端到端跑通：
// 地图 places 只给中文名（希洪）→ slugify 成空串，只能靠 cities-data 的坐标查 gijon。
const gijonAt = [-70415.109, 0, 29052.777];
const bare = makeState();
bare.schedule = null;
bare.coach = { currentStage: 0, stageCount: 0, coachStops: [2, 3, 5] };
bare.route = {
  ...bare.route,
  id: 'route-2',
  coachStops: [2, 3, 5],
  distances: [9000, 6000, 3000, 1500, 500, 0],
  heights: [0, 0, 0, 0, 0, 0],
  nodes: Array.from({ length: 6 }, () => ({ position: gijonAt, forward: [1, 0] })),
};
api.store.set(bare);
// 上一条 next 的占位（CLIP_MS 1.8 s）还没到期，头几次 flush 会被"等它说完"挡回来。
// 假宿主只在 set 时推状态，所以这里每 500 ms 推一次，直到越过占位（真机是每帧都在推）。
for (let i = 0; i < 4; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  api.store.set({ ...bare });
}
assert.ok(
  api.logs.some((line) => line.includes('站名兜底 城市=gijon')),
  '应打印坐标表兜底结果（希洪 → gijon）',
);
assert.ok(
  FakeAudio.instances.some((audio) => audio.src.endsWith('audio/stations/gijon.ogg')),
  '兜底成功后应播 gijon 的站名，而不是哑着播',
);

// 卸载
unmount();
assert.equal(container.children.length, 0, '卸载应移除根节点');

uninstall();
assert.ok(api.logs.some((line) => line.includes('卸载')), '应记录卸载');
assert.ok(removed.includes('wp-coach-until'), '卸载要撤掉"我们在说话"的牌子，否则百步白等');

// 播报途中让位：百步一开口，audio 被 pause；一停就续播；不切句子、不丢段落。
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = false;
  const logs = [];
  const audio2 = createAudio(
    { asset: (p) => p, log: (line) => logs.push(line), duck: () => {} },
    { log: (line) => logs.push(line), duckMusic: false },
  );
  let otherSpeaking = false;
  const beforeCount = FakeAudio.instances.length;
  const playing = audio2.playSequence(['audio/parts/next.before.ogg'], {
    gap: 0,
    shouldPause: () => otherSpeaking,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const clip = FakeAudio.instances[beforeCount];
  assert.ok(clip, '应创建音频元素');
  assert.equal(clip.paused, false, '开始时在播');

  otherSpeaking = true;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(clip.paused, true, '百步出声 → 播报暂挂');
  assert.equal(clip.plays, 1, '暂挂期间不重复起播');

  otherSpeaking = false;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(clip.paused, false, '百步收口 → 续播');
  assert.equal(clip.plays, 2, '只续播一次（不能每 120 ms 重复 play）');

  clip.onended?.();
  await playing;
  assert.ok(logs.some((line) => line.includes('让位：百步开口')), '暂挂要留日志');
  assert.ok(logs.some((line) => line.includes('让位结束')), '续播要留日志');
  FakeAudio.autoEnd = true;
}

// 延迟释放 duck：上一条播完进入 600 ms 等待期间，新播报开始后不能被旧定时器提前松开；
// dispose（插件卸载）时必须立即松开 duck，不能把音乐一直压在底下。
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = true;
  const duckLog = [];
  let baibuSpeaking = true;
  const audio3 = createAudio(
    { asset: (p) => p, log: () => {}, duck: (on) => duckLog.push(on) },
    { log: () => {}, duckMusic: true, shouldDeferRelease: () => baibuSpeaking },
  );

  await audio3.playSequence(['audio/parts/next.before.ogg'], { gap: 0 });
  assert.deepEqual(duckLog, [true], '播完时百步还在说话：duck 先压着，进入延迟释放');

  baibuSpeaking = false;
  FakeAudio.autoEnd = false;
  const beforeCount = FakeAudio.instances.length;
  const second = audio3.playSequence(['audio/parts/next.after.ogg'], { gap: 0 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const clip = FakeAudio.instances[beforeCount];
  assert.ok(clip && !clip.paused, '第二条应该正在播');
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.deepEqual(duckLog, [true], '新播报期间，上一条的延迟释放定时器必须失效（不能中途 duck(false)）');
  clip.onended?.();
  await second;
  assert.deepEqual(duckLog, [true, false], '第二条播完才松开 duck');

  FakeAudio.autoEnd = true;
  baibuSpeaking = true;
  await audio3.playSequence(['audio/parts/next.after.ogg'], { gap: 0 });
  assert.equal(duckLog.at(-1), true, '百步又在说话：播完后 duck 仍压着等延迟释放');
  audio3.dispose();
  assert.equal(duckLog.at(-1), false, 'dispose 必须松开 duck');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(duckLog.at(-1), false, 'dispose 后旧延迟定时器不能再触发');
}

// 打断落定：stop() 必须让进行中的 playSequence 以 false 收尾（Promise 不再挂起）
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = false;
  const audio4 = createAudio({ asset: (p) => p, log: () => {} }, { log: () => {}, duckMusic: false });
  const running = audio4.playSequence(['audio/parts/next.before.ogg'], { gap: 0 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  let settled = null;
  running.then((value) => {
    settled = value;
  });
  audio4.stop(0);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(settled, false, 'stop 后 playSequence 必须落定为 false，不能永远挂起');
  FakeAudio.autoEnd = true;
}

// 1.5.16：对外 stop（暂停/关闭自动播报）必须释放 duck
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = false;
  const duckLog = [];
  const audio5 = createAudio(
    { asset: (p) => p, log: () => {}, duck: (on) => duckLog.push(on) },
    { log: () => {}, duckMusic: true },
  );
  const beforeCount = FakeAudio.instances.length;
  const playing = audio5.playSequence(['audio/parts/next.before.ogg'], { gap: 0 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(
    FakeAudio.instances[beforeCount] && !FakeAudio.instances[beforeCount].paused,
    '应正在播放',
  );
  assert.deepEqual(duckLog, [true], '播放中压着 duck');
  audio5.stop(0);
  await playing;
  assert.deepEqual(duckLog, [true, false], '对外 stop 后必须松开 duck');
  FakeAudio.autoEnd = true;
}

// 1.5.16：新播报的片段全部缺失时，也要释放上一段留下的 duck
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: !String(url).includes('missing') });
  const duckLog = [];
  const audio6 = createAudio(
    { asset: (p) => p, log: () => {}, duck: (on) => duckLog.push(on) },
    { log: () => {}, duckMusic: true },
  );
  const firstRun = audio6.playSequence(['audio/parts/next.before.ogg'], { gap: 0 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(duckLog, [true], '第一段播放中压着 duck');
  const secondRun = await audio6.playSequence(['audio/missing.ogg'], { gap: 0 });
  assert.equal(secondRun, false, '无可用片段应返回 false');
  await firstRun;
  assert.deepEqual(duckLog, [true, false], '提前返回路径也必须释放旧 duck');
  globalThis.fetch = originalFetch;
  FakeAudio.autoEnd = true;
}

// 1.5.16：HUD 渲染异常时返回 null 而不是抛出
{
  const { createHud } = await import('../ui/hud.js');
  const logs = [];
  const fakeReact = {
    useState: (init) => [init(), () => {}],
    useEffect: (fn) => {
      fn();
    },
    createElement: () => {
      throw new Error('boom');
    },
  };
  const Hud = createHud(
    { React: fakeReact, log: (line) => logs.push(String(line)) },
    {
      snapshot: () => ({
        active: true,
        auto: true,
        hud: true,
        paused: false,
        shown: true,
        stopIndex: 0,
        stopCount: 1,
        name: 'X',
        metres: 100,
        approachMetres: 600,
        speed: 10,
      }),
      subscribe: () => () => {},
    },
  );
  assert.equal(Hud(), null, 'HUD 渲染异常应返回 null');
  assert.ok(logs.some((line) => line.includes('HUD 渲染失败')), '应记录一次 HUD 渲染失败日志');
  assert.equal(Hud(), null, '再次渲染仍返回 null');
  assert.equal(logs.filter((line) => line.includes('HUD 渲染失败')).length, 1, '错误日志不要刷屏');
}

// 没装百步地图 + voiceYield=always：不能把自己永久判成让路（否则每条播报等 8 秒超时）
{
  for (const key of ['westplay.plugins.baibu.settings', 'baibu-cluster', 'wp-voice-busy']) storage.delete(key);
  const host2 = makeHost();
  host2.settings.set('voiceYield', 'always');
  const startAt = FakeAudio.instances.length;
  const teardown = mod.activate(host2);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const played = FakeAudio.instances.slice(startAt).map((audio) => audio.src);
  assert.ok(played.some((src) => src.endsWith('audio/parts/next.before.ogg')), '没装百步时 always 模式应立即播报');
  assert.ok(!host2.logs.some((line) => line.includes('让路开始')), '没装百步时不应判让路');
  teardown();
}

console.log('host.test.mjs 全部通过');
