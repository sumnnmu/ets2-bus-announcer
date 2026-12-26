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

// ---------- 最小 Audio / fetch ----------
class FakeAudio {
  static instances = [];
  /** true 时 play() 立即 ended；false 时保持播放（测"播报途中让位"要它别自己结束）。 */
  static autoEnd = true;
  constructor(src) {
    this.src = src;
    this.volume = 1;
    this.paused = false;
    this.ended = false;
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

assert.equal(api.overlay, undefined, '不应再注册仪表小条');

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

// 游戏暂停（公交站面板点「下车乘客」等）不打断正在播的片段，只拦新播报
{
  FakeAudio.autoEnd = false;
  const pauseState = makeState();
  pauseState.route = { ...makeState().route, id: 'route-3' };
  // 停在下一站（距 0 m）：到站播报比上一条「下一站」更急，会立即起播
  pauseState.routeNext = 2;
  const startAt = FakeAudio.instances.length;
  api.store.set({ ...pauseState });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const clip = FakeAudio.instances.slice(startAt).at(-1);
  assert.ok(clip && !clip.paused, '新路线应起播');
  const plays = clip.plays;
  api.store.set({
    ...pauseState,
    telemetry: { paused: true, navigationDistance: 5000, navigationTime: 20 },
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(clip.paused, false, '游戏暂停不应停掉正在播的片段');
  assert.equal(clip.plays, plays, '游戏暂停期间不应重播或打断');
  assert.ok(
    api.logs.some((line) => line.includes('游戏暂停')),
    '日志要写明暂停不发起新播报',
  );
  assert.ok(
    api.logs.some((line) => line.includes('播放失败') || line.includes('播放被拒')) === false,
    '不应触发播放错误',
  );
  // 放完这一条、再恢复可播
  FakeAudio.autoEnd = true;
  clip.onended?.();
  await new Promise((resolve) => setTimeout(resolve, 500));
  api.store.set({ ...pauseState });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(api.logs.some((line) => line.includes('恢复可播')), '恢复后应记恢复可播');
}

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
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(clip.paused, true, '句间短空隙（<500 ms）不立刻续播，避免碎片音');
  assert.equal(clip.plays, 1, '短空隙没有重新起播');
  otherSpeaking = true;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(clip.paused, true, '百步又开口，保持暂挂');
  otherSpeaking = false;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(clip.paused, true, '安静未满 500 ms 仍不续播');
  assert.equal(clip.plays, 1, '未满迟滞不重新起播');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(clip.paused, false, '连续安静满 500 ms 后 → 续播');
  assert.equal(clip.plays, 2, '只续播一次（不能每 120 ms 重复 play）');

  clip.onended?.();
  await playing;
  assert.ok(logs.some((line) => line.includes('让位：百步开口')), '暂挂要留日志');
  assert.ok(logs.some((line) => line.includes('让位结束')), '续播要留日志');
  assert.equal(logs.filter((line) => line.includes('让位结束')).length, 1, '迟滞期间只续播一次');
  FakeAudio.autoEnd = true;
}

// 片段已自然播完（onended 还没回调）时百步开口：不能再 pause 记一行「让位」，
// 否则下一片段开头又记一次，日志连着两行「让位」却没有「让位结束」（实机 12-23 12:23:42-43）
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = false;
  const logs = [];
  const audioEnded = createAudio(
    { asset: (p) => p, log: (line) => logs.push(line), duck: () => {} },
    { log: (line) => logs.push(line), duckMusic: false },
  );
  let otherSpeaking = false;
  const beforeCount = FakeAudio.instances.length;
  const playing = audioEnded.playSequence(['audio/parts/next.before.ogg'], {
    gap: 0,
    shouldPause: () => otherSpeaking,
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const clip = FakeAudio.instances[beforeCount];
  assert.ok(clip, '应创建音频元素');
  clip.ended = true; // 自然播完，onended 尚未回调
  otherSpeaking = true;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(!logs.some((line) => line.includes('让位：百步开口')), '已播完的片段不应再记让位');
  clip.onended?.();
  await playing;
  assert.ok(!logs.some((line) => line.includes('让位结束')), '没有暂挂就不该有让位结束');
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

// voiceYield=always + 百步在跑且语音开着：让路日志只打一行边沿，不重复打「让路：」
{
  storage.set('westplay.plugins.baibu.settings', JSON.stringify({ voice: true }));
  storage.delete('wp-voice-busy');
  storage.set(
    'baibu-cluster',
    JSON.stringify({
      at: Date.now(),
      towards: 'A1',
      distance: 500,
      speed: 50,
      route: true,
      turn: 'right',
      change: null,
      junction: { key: 'j1' },
    }),
  );
  const host4 = makeHost();
  host4.settings.set('voiceYield', 'always');
  const teardown = mod.activate(host4);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(
    host4.logs.filter((line) => line.includes('让路开始 · always')).length,
    1,
    'always 模式让路只打一行边沿日志',
  );
  assert.ok(!host4.logs.some((line) => line.includes('让路：')), '不再重复打「让路：原因」');
  teardown();
  storage.delete('baibu-cluster');
}

// 自定义语音包：插件目录 custom/ 下的同名片段优先播放，没有的片段回退内置
{
  const { createAudio } = await import('../audio.js');
  FakeAudio.autoEnd = true;
  const originalFetch = globalThis.fetch;
  const customUrl = 'http://host/plugins/coachannouncer/custom/audio/parts/next.before.ogg';
  globalThis.fetch = async (url) => ({
    ok: String(url) === customUrl || String(url).includes('audio/stations/olhao.ogg'),
  });
  const logs = [];
  const audioCustom = createAudio(
    { asset: (p) => `http://host/plugins/coachannouncer/${p}`, log: (line) => logs.push(line) },
    { log: (line) => logs.push(line), duckMusic: false },
  );
  const start = FakeAudio.instances.length;
  await audioCustom.playSequence(['audio/parts/next.before.ogg', 'audio/stations/olhao.ogg'], { gap: 0 });
  const played = FakeAudio.instances.slice(start).map((audio) => audio.src);
  assert.equal(played.length, 2, '两个片段都应播放');
  assert.ok(played[0].endsWith('custom/audio/parts/next.before.ogg'), 'custom/ 下有同名片段时优先用自定义');
  assert.ok(played[1].endsWith('audio/stations/olhao.ogg'), 'custom/ 没有的片段回退内置');
  assert.ok(
    logs.some((line) => line.includes('自定义片段：custom/audio/parts/next.before.ogg')),
    '用了自定义片段要留日志',
  );
  assert.ok(!logs.some((line) => line.includes('片段缺失')), '回退内置不算缺失');
  globalThis.fetch = originalFetch;
}

// 百步在跑但协作补丁没生效（如百步升级覆盖了补丁）：主屏提示 + 诊断卡片 + 分类播报开关
{
  storage.set('westplay.plugins.baibu.settings', JSON.stringify({ voice: true }));
  storage.delete('wp-voice-busy');
  storage.delete('baibu-cluster');
  const host3 = makeHost();
  const teardown = mod.activate(host3, { coopCheckMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  host3.store.set({ ...host3.store.state });
  // 状态推送按 250 ms 节流：首帧在激活时已跑过，这里等下一次 tick 做完协作自检。
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(
    host3.logs.some((line) => line.includes('百步协作 未生效') && line.includes('重打补丁')),
    '百步在跑但读不到事实信号应记录未生效',
  );
  assert.ok(host3.app, '应注册主屏应用');

  const container2 = doc.createElement('div');
  container2.className = 'screen app-window';
  const unmount2 = host3.app.render(container2);
  const root2 = container2.children[0];
  assert.equal(root2.className, 'ca-app');
  const notice = findNode(root2, (n) => n.className.includes('ca-notice'));
  assert.ok(notice, '主屏应有协作提示条');
  assert.equal(notice.hidden, false, '协作未生效时提示条应显示');
  assert.ok(notice.textContent.includes('补丁未生效'), '提示条要说明补丁未生效');
  assert.ok(notice.textContent.includes('重跑补丁'), '提示条要告诉用户怎么办');
  const coopRow = findNode(root2, (n) => n.className.includes('ca-row diag') && n.textContent.includes('百步协作'));
  assert.ok(coopRow && coopRow.textContent.includes('未生效'), '诊断卡片应显示百步协作未生效');
  const lastRow = findNode(root2, (n) => n.className.includes('ca-row diag') && n.textContent.includes('最近播报'));
  assert.ok(lastRow && lastRow.textContent.includes('下一站'), '诊断卡片应显示最近一条播报');
  const yieldRow = findNode(
    root2,
    (n) => n.className.includes('ca-row diag') && n.textContent.includes('让路原因'),
  );
  assert.ok(yieldRow && yieldRow.textContent.length > '让路原因'.length, '诊断卡片应显示让路原因');

  // 分类播报开关：取消「下一站」应写入 kinds.next=false 并持久化，其他类型不受影响
  const nextLabel = findNode(
    root2,
    (n) => n.tagName === 'LABEL' && n.className.includes('switch') && n.textContent.includes('目标站变化时播'),
  );
  assert.ok(nextLabel, '设置页应有「下一站」播报开关');
  const nextBox = findNode(nextLabel, (n) => n.tagName === 'INPUT');
  assert.ok(nextBox && nextBox.checked === true, '「下一站」默认开启');
  nextBox.checked = false;
  nextBox.dispatch('change');
  const kinds = host3.settings.get('kinds');
  assert.equal(kinds.next, false, '关掉下一站应持久化 kinds.next=false');
  assert.equal(kinds.approaching, true, '其他类型不受影响');
  nextBox.checked = true;
  nextBox.dispatch('change');
  assert.equal(host3.settings.get('kinds').next, true, '重新打开应恢复');

  unmount2();
  teardown();
  storage.delete('westplay.plugins.baibu.settings');
}

// 路线短暂清空宽限：重算路线时空 1~2 帧不能当成行程结束，不能重播欢迎语；超时才收口。
{
  FakeAudio.autoEnd = true;
  const hostGap = makeHost();
  hostGap.settings.set('welcome', true);
  const s0 = makeState();
  s0.route = { ...s0.route, id: '' };
  hostGap.store.state = s0;
  const teardown = mod.activate(hostGap, { tripGapMs: 600 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const welcomeCount = () => hostGap.logs.filter((line) => line.includes('播报 welcome')).length;
  assert.equal(welcomeCount(), 1, '开单欢迎语先播一次');

  // 宿主重算路线：route 短暂为 null（约 0.3 秒），随后回来的是同一单同一段的新几何。
  hostGap.store.set({ ...s0, route: null });
  await new Promise((resolve) => setTimeout(resolve, 320));
  hostGap.store.set({
    ...s0,
    route: {
      ...s0.route,
      nodes: [
        { position: [5, 0], forward: [1, 0] },
        { position: [100, 0], forward: [1, 0] },
        { position: [200, 0], forward: [1, 0] },
        { position: [300, 0], forward: [1, 0] },
      ],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.ok(!hostGap.logs.some((line) => line.includes('行程结束')), '短暂空档不记行程结束');
  assert.equal(welcomeCount(), 1, '同一单重算路线不重播欢迎语');

  // 路线真的没了：空档超过宽限后才收口「行程结束」。
  hostGap.store.set({ ...s0, route: null });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(hostGap.logs.some((line) => line.includes('行程结束')), '空档超时后仍要按行程结束收口');
  teardown();
}

// 段信息晚到（段=0/0 补全成 1/1）不是换单：不能记「行程结束」、不能重播欢迎语（实机 12-23 11:34:36）
{
  FakeAudio.autoEnd = true;
  storage.delete('wp-voice-busy');
  storage.delete('baibu-cluster');
  storage.delete('westplay.plugins.baibu.settings');
  const hostRefine = makeHost();
  hostRefine.settings.set('welcome', true);
  const base = makeState();
  const initial = {
    ...base,
    schedule: null,
    route: {
      ...base.route,
      // 实机客运单 route.id 常为空串，欢迎语按 站数|段数 认单
      id: '',
      // 站节点放在 olhao 坐标附近，schedule 缺失时走坐标表兜底也能立刻出站名
      nodes: [
        { position: [-88781, 62866], forward: [1, 0] },
        { position: [-88761, 62866], forward: [1, 0] },
        { position: [-88741, 62866], forward: [1, 0] },
        { position: [-88721, 62866], forward: [1, 0] },
      ],
    },
  };
  hostRefine.store.state = initial;
  const teardown = mod.activate(hostRefine, { tripGapMs: 600 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const welcomeCount = () => hostRefine.logs.filter((line) => line.includes('播报 welcome')).length;
  assert.equal(welcomeCount(), 1, '段信息未知时先播一次欢迎语');
  hostRefine.store.set({
    ...initial,
    coach: { currentStage: 0, stageCount: 1, coachStops: [2, 3] },
    schedule: {
      stages: [
        {
          source: 'bus_stop.city.faro',
          sourceName: '法鲁',
          target: 'bus_stop.city.olhao',
          targetName: '奥良',
        },
      ],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(!hostRefine.logs.some((line) => line.includes('行程结束')), '段信息补全不能当成行程结束');
  assert.equal(welcomeCount(), 1, '段信息补全不能重播欢迎语');
  assert.ok(
    hostRefine.logs.some((line) => line.includes('欢迎语 同单换路线不重播')),
    '段信息补全应按同一单处理',
  );
  teardown();
}

// 同一订单换段（1/2 → 2/2）不是新行程：不能记「行程结束」、不能重播欢迎语，
// 换段瞬间旧路线的 0 m 残影要挂起（实机 12-23 13:01:39）
{
  FakeAudio.autoEnd = true;
  storage.delete('wp-voice-busy');
  storage.delete('baibu-cluster');
  storage.delete('westplay.plugins.baibu.settings');
  const hostLeg = makeHost();
  hostLeg.settings.set('welcome', true);
  const base = makeState();
  const legState = (overrides = {}) => ({
    ...base,
    route: {
      ...base.route,
      // 实机客运单 route.id 常为空串，欢迎语按 站数|段数 认单
      id: '',
      coachStops: [2, 3],
    },
    coach: { currentStage: 0, stageCount: 2, coachStops: [2, 3] },
    schedule: {
      stages: [
        { source: 'bus_stop.city.algeciras', sourceName: '阿尔赫西拉斯', target: 'bus_stop.city.olhao', targetName: '奥良' },
        { source: 'bus_stop.city.olhao', sourceName: '奥良', target: 'bus_stop.city.algeciras', targetName: '阿尔赫西拉斯' },
      ],
    },
    ...overrides,
  });
  const first = legState();
  hostLeg.store.state = first;
  const teardown = mod.activate(hostLeg, { tripGapMs: 600 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const welcomeCount = () => hostLeg.logs.filter((line) => line.includes('播报 welcome')).length;
  assert.equal(welcomeCount(), 1, '第一段开单欢迎语先播一次');

  // 到站换段：宿主先推进段号到 2/2，route 还是上一段旧路线且已走到末节点（0 m 残影）
  hostLeg.store.set(legState({ coach: { currentStage: 1, stageCount: 2, coachStops: [2, 3] }, routeNext: 3 }));
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(
    hostLeg.logs.some((line) => line.includes('换段等新路线') && line.includes('段=2/2')),
    '换段瞬间旧路线 0 m 残影要挂起等新路线',
  );
  assert.ok(!hostLeg.logs.some((line) => line.includes('行程结束')), '同一单换段不能记行程结束');
  assert.ok(!hostLeg.logs.some((line) => line.includes('播报 finish') || line.includes('播报 arrive')), '旧路线 0 m 残影不能误播到站');

  // 新路线下发：仍按同一单处理，不重播欢迎语
  hostLeg.store.set(
    legState({
      coach: { currentStage: 1, stageCount: 2, coachStops: [2, 3] },
      route: {
        ...first.route,
        nodes: [
          { position: [1000, 0], forward: [1, 0] },
          { position: [1100, 0], forward: [1, 0] },
          { position: [1200, 0], forward: [1, 0] },
          { position: [1300, 0], forward: [1, 0] },
        ],
        distances: [20000, 15000, 8000, 0],
      },
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.ok(hostLeg.logs.some((line) => line.includes('换段新路线已到')), '新路线到了要恢复判定');
  assert.ok(!hostLeg.logs.some((line) => line.includes('行程结束')), '换段后也不能记行程结束');
  assert.equal(welcomeCount(), 1, '欢迎语整单只播一次，换段不重播');
  teardown();
}

// 百步协作掉线：信号一直缺失期间只记一行「信号中断」，不能每 250 ms 刷屏（实机 12-23 11:31:57）
{
  storage.delete('baibu-cluster');
  storage.set('westplay.plugins.baibu.settings', JSON.stringify({ voice: false }));
  const freshBusy = () => JSON.stringify({ v: 1, at: Date.now(), busy: false, playing: false, queued: 0 });
  storage.set('wp-voice-busy', freshBusy());
  const hostLost = makeHost();
  const teardown = mod.activate(hostLost, { coopCheckMs: 0 });
  const tickNow = async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    hostLost.store.set({ ...hostLost.store.state });
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  assert.ok(hostLost.logs.some((line) => line.includes('百步协作 已启用（事实信号）')), '初始应判为已启用');
  storage.delete('wp-voice-busy');
  await tickNow();
  await tickNow();
  await tickNow();
  assert.equal(
    hostLost.logs.filter((line) => line.includes('百步协作 信号中断 · 退回预测')).length,
    1,
    '掉线期间状态没变只记一行，不按 tick 重复',
  );
  storage.set('wp-voice-busy', freshBusy());
  await tickNow();
  assert.equal(
    hostLost.logs.filter((line) => line.includes('百步协作 已启用（事实信号）')).length,
    2,
    '信号恢复再记一行已启用',
  );
  teardown();
  storage.delete('wp-voice-busy');
  storage.delete('westplay.plugins.baibu.settings');
}

// 多段班次换段时 route.coachStops 递减（4→3→2→1）：不能当成新单记「行程结束」、重播欢迎语
// （实机 12-24 12:16 / 12:29 / 12:43：先前按 站数相等 判同单，每换一段都误收口）
{
  FakeAudio.autoEnd = true;
  storage.delete('wp-voice-busy');
  storage.delete('baibu-cluster');
  storage.delete('westplay.plugins.baibu.settings');
  const hostShrink = makeHost();
  hostShrink.settings.set('welcome', true);
  const stage = (slug, name) => ({
    source: 'bus_stop.city.prev',
    sourceName: '上一站',
    target: `bus_stop.city.${slug}`,
    targetName: name,
  });
  const stages = [
    stage('tallinn', '塔林'),
    stage('parnu', '派尔努'),
    stage('valmiera', '瓦尔米耶拉'),
    stage('panevezys', '帕涅韦日斯'),
    stage('kaunas', '考纳斯'),
  ];
  const mkRoute = (stopCount, shift) => ({
    id: '',
    nodes: Array.from({ length: stopCount + 1 }, (_, i) => ({ position: [shift + i * 100, 0], forward: [1, 0] })),
    distances: Array.from({ length: stopCount + 1 }, (_, i) => (stopCount - i) * 10000),
    coachStops: Array.from({ length: stopCount }, (_, i) => i + 1),
  });
  const legState = (route, stageIndex) => ({
    telemetry: { paused: false, speed: 12, x: 0, z: 0 },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage: stageIndex, stageCount: 5, coachStops: route.coachStops },
    schedule: { stages },
  });
  const leg1Route = mkRoute(4, 0);
  const route2 = mkRoute(3, 6000);
  const route3 = mkRoute(2, 12000);
  const route4 = mkRoute(1, 18000);
  hostShrink.store.state = legState(leg1Route, 0);
  const teardown = mod.activate(hostShrink, { tripGapMs: 600 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const welcomeCount = () => hostShrink.logs.filter((line) => line.includes('播报 welcome')).length;
  assert.equal(welcomeCount(), 1, '第 1/5 段欢迎语先播一次');

  // 换段竞态：宿主先推进段号到 2/5，route 还是上一段旧路线
  hostShrink.store.set(legState(leg1Route, 1));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(
    hostShrink.logs.some((line) => line.includes('换段等新路线') && line.includes('段=2/5')),
    '换段旧路线残影要挂起等新路线',
  );
  assert.ok(!hostShrink.logs.some((line) => line.includes('行程结束')), '旧路线残影帧不能记行程结束');

  // 新路线下发：站数由 4 递减到 3
  hostShrink.store.set(legState(route2, 1));
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(hostShrink.logs.some((line) => line.includes('换段新路线已到')), '新路线到了恢复判定');
  assert.ok(!hostShrink.logs.some((line) => line.includes('行程结束')), '站数 4→3 换段不能记行程结束');
  assert.equal(welcomeCount(), 1, '站数 4→3 换段不能重播欢迎语');

  // 继续换段：站数 3→2、2→1
  hostShrink.store.set(legState(route3, 2));
  await new Promise((resolve) => setTimeout(resolve, 350));
  hostShrink.store.set(legState(route4, 3));
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(!hostShrink.logs.some((line) => line.includes('行程结束')), '站数递减换段都不能记行程结束');
  assert.equal(welcomeCount(), 1, '欢迎语整单只播一次，递减换段不重播');
  teardown();
}

console.log('host.test.mjs 全部通过');
