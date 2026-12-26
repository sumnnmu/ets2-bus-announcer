// 预览公共逻辑：把假数据喂给真实 UI，按 window.SHOT 决定尺寸和状态。
// 实机是 800×480；1200×840 用来确认大屏不塌。
import { createAppPage } from '../ui/app.js';
import { VERSION } from '../version.js';

const shot = window.SHOT || {};
// URL 上的 ?w=&h=&empty=&paused=&last=&settings= 覆盖默认值，方便临时看别的状态。
const query = new URLSearchParams(location.search);
for (const [key, target] of [['w', 'w'], ['h', 'h']]) {
  if (query.has(key)) shot[target] = Number(query.get(key));
}
for (const flag of ['empty', 'paused', 'last', 'settings']) {
  if (query.has(flag)) shot[flag] = query.get(flag) !== '0';
}
// 长站名 / 大距离这类边界值也能临时看：?name=阿尔赫西拉斯港&metres=12400
if (query.has('name')) shot.name = query.get('name');
if (query.has('metres')) shot.metres = Number(query.get('metres'));
const host = document.getElementById('host');
const width = shot.w || 1200;
const height = shot.h || 840;
host.style.width = `${width}px`;
host.style.height = `${height}px`;
host.style.setProperty('--content-left', `${shot.left ?? 0}px`);
host.style.setProperty('--edge', `${shot.edge ?? 0}px`);

const targetMetres = shot.empty ? 0 : shot.metres ?? (shot.last ? 260 : 5600);
// 模拟「刚接单时离下一站更远」：先喂一个更早的剩余距离，再落到当前值，路线轨才会算出本腿进度。
const legStart = shot.empty ? 0 : shot.legStart ?? targetMetres * (shot.last ? 10 : 2);
const state = {
  active: shot.empty !== true,
  paused: shot.paused === true,
  shown: shot.empty !== true,
  metres: legStart,
  stopIndex: shot.last ? 2 : 0,
  stopCount: 3,
  isLast: shot.last === true,
  slug: 'faro',
  name: shot.empty ? '' : shot.name || (shot.last ? '奥良' : '法鲁'),
  sourceName: shot.empty ? '' : '阿尔赫西拉斯',
  nameSource: 'stage',
  stageIndex: 1,
  stageCount: 5,
  stopsSource: 'route.coachStops',
  fallback: false,
  last: 'next',
  yield: 'baibu-clear',
  speed: 22.8,
  speedLimit: 25,
  volume: 0.8,
  approachMetres: 600,
  voiceYield: 'auto',
  welcome: false,
  realDistance: true,
  auto: true,
};

const listeners = new Set();
const emit = () => { for (const fn of listeners) fn({ ...state }); };

const ctx = {
  snapshot: () => ({ ...state }),
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  toggleAuto() { state.auto = !state.auto; emit(); },
  setSetting(key, value) { state[key] = value; emit(); },
  toggleRealDistance() { state.realDistance = !state.realDistance; emit(); },
  preview() { console.log('preview'); },
  chime() {},
  baibuLabel: () => '默认开',
  baibuRoad: () => null,
  baibuRunning: () => false,
  build: VERSION,
};

const api = { log: (value) => console.log(value), asset: (path) => `../${path}` };
createAppPage(api, ctx)(host);
if (legStart !== targetMetres) {
  setTimeout(() => {
    state.metres = targetMetres;
    emit();
  }, 80);
}

const note = document.getElementById('note');
if (note) {
  note.textContent = shot.empty
    ? `${width}×${height} 空状态：未在客运任务中`
    : `${width}×${height} 假数据：法鲁 · 5.6 km · 第 1/3 站 · 班次第 2/5 段 · 82 km/h`;
}
// ?clean=1：去掉底部说明与页面留白，供 README 展示截图使用
if (query.has('clean')) {
  document.body.style.background = '#1f1f1f';
  host.style.margin = '0';
  host.style.borderRadius = '0';
  if (note) note.style.display = 'none';
}

if (shot.settings) {
  setTimeout(() => document.querySelector('.ca-gear')?.click(), 60);
}
