// 纯逻辑用例：数据层 / 状态机 / 百步协作 / 片段编排。不依赖 DOM，也不依赖宿主。
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTrip, tokenSlug, slugify, stageOf } from '../trip.js';
import { createRealDistance, createTrack, sameRoute } from '../realdistance.js';
import { createAnnouncer } from '../announcer.js';
import { createBaibu } from '../baibu.js';
import { createCities } from '../cities.js';
import { sequenceFor } from '../audio.js';
import { createPlaceNames, createStopFallback, safePlacesUrl } from '../places.js';
import { reachOf, durationOf, CLIP_MS, CORE_MS, BRIEF_MS, SETTING_DEFAULTS } from '../config.js';
import { createShare, UNTIL_KEY, COOP_PROTO } from '../coop.js';
import { createTripDiag } from '../diag.js';
import { CITIES } from '../cities-data.js';

const SETTINGS = 'westplay.plugins.baibu.settings';
const FEED = 'baibu-cluster';

function makeState(overrides = {}) {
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
          distance: 373,
          travelled: 0,
        },
      ],
    },
    job: null,
    ...overrides,
  };
}

// ---------- 数据层 ----------

assert.equal(tokenSlug('bus_stop.city.olhao'), 'olhao');
assert.equal(tokenSlug('bus_stop.city.a_coruna'), 'a_coruna');
assert.equal(tokenSlug(''), '');
// 白名单：异常 token 带路径/查询/协议字符时拒绝，不能进入音频资源 URL
assert.equal(tokenSlug('bus_stop.city.olhao/../../secret'), '');
assert.equal(tokenSlug('bus_stop.city.a?x=1'), '');
assert.equal(tokenSlug('bus_stop.city.a#b'), '');
assert.equal(tokenSlug('bus_stop.city.olhao'), 'olhao');
assert.equal(slugify('A Coruña'), 'a_coruna');

const trip = readTrip(makeState());
assert.ok(trip, '正常客运单应读出 trip');
assert.equal(trip.metres, 3800, '5000 − 1200');
assert.equal(trip.metresSource, 'game', '关闭真实米数（无 real 注入）时退回游戏原始米数');
assert.equal(readTrip(makeState(), null)?.metres, 3800, '切换按钮关闭真实米数时同样走 game 米数');
assert.equal(trip.stopNode, 2);
assert.equal(trip.stopIndex, 0);
assert.equal(trip.stopCount, 2);
assert.equal(trip.isLast, false);
assert.equal(trip.slug, 'olhao');
assert.equal(trip.name, '奥良');
assert.equal(trip.stopsSource, 'route.coachStops');
assert.equal(trip.stageIndex, 0);
assert.equal(trip.stageCount, 1);

// 目标已被走过：末站到站
const passedState = makeState({ routeNext: 3 });
passedState.route.coachStops = [2];
passedState.coach.coachStops = [2];
const passed = readTrip(passedState);
assert.ok(passed);
assert.equal(passed.passed, true);
assert.equal(passed.metres, 0);
assert.equal(passed.isLast, true);
assert.equal(passed.stopIndex, 0);

// 没有站表：退化为路线末端，只报终点
const noStops = makeState();
noStops.route.coachStops = undefined;
noStops.coach = { currentStage: 0, stageCount: 1 };
assert.ok(readTrip(noStops)?.fallback, '没有站表应标记 fallback');
assert.equal(readTrip(noStops)?.stopNode, 3);
assert.equal(readTrip(noStops)?.metres, 5000);

// 货运：没有任何客运标记 → 不播
const freight = makeState();
freight.coach = undefined;
freight.schedule = undefined;
freight.route.coachStops = undefined;
assert.equal(readTrip(freight), null);

// 1.5.16：货运单若带空对象 coach:{}，也不能被误识别成直达客运单
const emptyCoach = makeState();
emptyCoach.coach = {};
emptyCoach.schedule = undefined;
emptyCoach.route.coachStops = undefined;
assert.equal(readTrip(emptyCoach), null, '空对象 coach:{} 不算客运标记');

// 暂停仍然是 trip，让界面能区分"暂停"和"没接单"
const paused = readTrip(makeState({ telemetry: { paused: true } }));
assert.ok(paused);
assert.equal(paused.paused, true);

// 没有路线数据 → null
assert.equal(readTrip(makeState({ route: null })), null);
assert.equal(stageOf(makeState())?.targetName, '奥良');

// ---------- 片段编排 ----------

assert.deepEqual(sequenceFor('approaching', 'olhao'), [
  'audio/parts/approaching.before.ogg',
  'audio/stations/olhao.ogg',
  'audio/parts/approaching.after.ogg',
]);
assert.deepEqual(sequenceFor('approaching', 'olhao', { brief: true }), ['audio/stations/olhao.ogg'], '精简版只播站名');
assert.deepEqual(sequenceFor('next', '', { brief: true }), ['audio/parts/next.after.ogg'], '没有站名时精简版留给尾句');
assert.deepEqual(
  sequenceFor('next', '../evil'),
  ['audio/parts/next.before.ogg', 'audio/parts/next.after.ogg'],
  '异常 slug 不得进入站名音频路径',
);

// ---------- 状态机 ----------

let now = 10_000;
const spoken = [];
let verdict = { yield: false, reason: 'clear' };
const announcer = createAnnouncer({
  speak: (kind, name) => {
    spoken.push({ kind, ...name });
  },
  shouldYield: () => verdict,
  now: () => now,
  minGapMs: 1500,
  approachMetres: 600,
});

announcer.tick(trip);
assert.equal(spoken.length, 1, '第一帧应报 next');
assert.equal(spoken[0].kind, 'next');
assert.equal(spoken[0].slug, 'olhao');

announcer.tick(trip);
assert.equal(spoken.length, 1, '同一站同一类不重复');

now += 2000;
announcer.tick({ ...trip, metres: 500 });
assert.equal(spoken.length, 2, '进入 600 m 应报 approaching');
assert.equal(spoken[1].kind, 'approaching');

now += 2000;
announcer.tick({ ...trip, metres: 20, stopNode: 3, stopIndex: 1, isLast: true });
assert.equal(spoken.length, 3);
assert.equal(spoken[2].kind, 'finish');

// 换单：同一站号也要重新播
const other = { ...trip, routeId: 'route-2' };
now += 2000;
const announcer2 = createAnnouncer({
  speak: (kind) => spoken.push({ kind }),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
announcer2.tick(other);
announcer2.tick(readTrip(makeState({ route: { ...makeState().route, id: 'route-3' } })));
assert.equal(spoken.at(-1).kind, 'next');

// ---------- 没有中间站时别编"即将到达"（实机 13:48） ----------

// 宿主只给 route.end：stopCount=1、fallback、距 179793 m，`metres` 是到终点的距离。
// 旧代码换站那一刻不看距离就报"即将到达终点站"——179 km 外说这话是错的，
// 而且它和欢迎语前后脚撞在一起（13:48:02.040 welcome → 02.375 terminal_soon）。
now = 8000;
const thinPlayed = [];
const thinLogs = [];
const thinAnnouncer = createAnnouncer({
  speak: (kind) => thinPlayed.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  log: (line) => thinLogs.push(line),
  welcome: true,
});
const thin = {
  ...trip,
  fallback: true,
  stopsSource: 'route.end',
  stopCount: 1,
  stopIndex: 0,
  isLast: true,
  metres: 179793,
};
thinAnnouncer.tick(thin);
assert.deepEqual(thinPlayed, ['welcome'], '179 km 外只寒暄，不说"即将到达终点站"');
assert.ok(
  thinLogs.some((line) => line.includes('直达单')),
  '缺站表要留一行说明，便于复盘',
);

// 进入提前量才报"即将到达终点站"（36 km/h → 提前量 250 m）
now += 6000;
thinAnnouncer.tick({ ...thin, metres: 500, speed: 10 });
assert.ok(!thinPlayed.includes('terminal_soon'), '500 m 还早（36 km/h 下提前量 250 m）');
thinAnnouncer.tick({ ...thin, metres: 200, speed: 10 });
assert.ok(thinPlayed.includes('terminal_soon'), '进 250 m 才报');
assert.equal(thinPlayed.filter((k) => k === 'terminal_soon').length, 1, '只报一次');

// 停稳了报到站
now += 3000;
thinAnnouncer.tick({ ...thin, metres: 20, speed: 0 });
assert.ok(thinPlayed.includes('finish'), '停稳报到站');

// 多站单：换站时还在远处，同样不该马上报"下一站"
now = 30_000;
const farOrder = [];
const farAnnouncer = createAnnouncer({
  speak: (kind) => farOrder.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
farAnnouncer.tick({ ...trip, metres: 40_000, stopCount: 6, stopIndex: 0 });
assert.deepEqual(farOrder, ['next'], '下一站是线路信息，多远都要说');
now += 2500;
farAnnouncer.tick({ ...trip, metres: 400, stopCount: 6, stopIndex: 0 });
assert.deepEqual(farOrder, ['next', 'approaching'], '进入提前量再补一句"即将到站"');

// 欢迎语不能被切在半句上：实机 13:48:02.040 welcome，02.375 就被 terminal_soon 顶掉
now = 9000;
const welcomeOrder = [];
const welcomeAnnouncer = createAnnouncer({
  speak: (kind) => welcomeOrder.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  welcome: true,
});
welcomeAnnouncer.tick({ ...trip, metres: 5000, stopCount: 6 });
assert.deepEqual(welcomeOrder, ['welcome']);
now += 300;
welcomeAnnouncer.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 400, stopCount: 6 });
assert.deepEqual(welcomeOrder, ['welcome'], '刚开口 0.3 秒，谁来都不许插队');
now += 4000;
welcomeAnnouncer.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 400, stopCount: 6 });
assert.deepEqual(welcomeOrder, ['welcome'], '4.3 秒还没说完"开往 X"，继续等');
now += 1000;
welcomeAnnouncer.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 400, stopCount: 6 });
assert.deepEqual(welcomeOrder, ['welcome', 'terminal_soon'], '5.3 秒说完整句才让位');

// 欢迎语不能被首站 next 顶掉（实机 11:45：welcome 播到 4.8 s 被 next 切掉，尾段安全提醒整段没播）
now = 25_000;
const welcomeNext = [];
const welcomeNextAnnouncer = createAnnouncer({
  speak: (kind) => welcomeNext.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  welcome: true,
});
welcomeNextAnnouncer.tick({ ...trip, metres: 5000, stopCount: 6 });
assert.deepEqual(welcomeNext, ['welcome']);
now += 2500;
welcomeNextAnnouncer.tick({ ...trip, metres: 4800, stopCount: 6 });
now += 3000;
welcomeNextAnnouncer.tick({ ...trip, metres: 4500, stopCount: 6 });
assert.deepEqual(welcomeNext, ['welcome'], '首站 next 是「开往 X」的重复信息，不能切 24 秒欢迎语');
now += 20_000;
welcomeNextAnnouncer.tick({ ...trip, metres: 4000, stopCount: 6 });
assert.deepEqual(welcomeNext, ['welcome'], '欢迎语说完后不再补播重复的下一站');
now += 2500;
welcomeNextAnnouncer.tick({ ...trip, metres: 400, speed: 25, stopCount: 6 });
assert.deepEqual(welcomeNext, ['welcome', 'approaching'], '首站进入提前量照常报即将到站');

// 百步正在说时欢迎语先排队：下一 tick 的首站 next 不能在排队阶段把 welcome 替换掉
now = 60_000;
const welcomeYield = [];
const welcomeYieldLogs = [];
let busy = true;
const welcomeYieldAnnouncer = createAnnouncer({
  speak: (kind) => welcomeYield.push(kind),
  shouldYield: () => (busy ? { yield: true, reason: 'baibu-turn', nextIn: 1000 } : { yield: false, reason: 'clear' }),
  now: () => now,
  log: (line) => welcomeYieldLogs.push(line),
  welcome: true,
});
welcomeYieldAnnouncer.tick({ ...trip, metres: 5000, stopCount: 6 });
assert.deepEqual(welcomeYield, [], '百步在说，欢迎语先排队');
now += 500;
welcomeYieldAnnouncer.tick({ ...trip, metres: 4800, stopCount: 6 });
assert.ok(
  !welcomeYieldLogs.some((line) => line.includes('播报替换')),
  '首站 next 不能替换排队中的欢迎语',
);
busy = false;
now += 500;
welcomeYieldAnnouncer.tick({ ...trip, metres: 4500, stopCount: 6 });
assert.deepEqual(welcomeYield, ['welcome'], '百步说完照常播完整欢迎语');

// 欢迎语不按预测的 nextIn 精简（实机 11:50：它 7.5s 后开口 → welcome 改核心形态，安全提醒整段没播）
now = 70_000;
const welcomeForm = [];
const welcomeFormAnnouncer = createAnnouncer({
  speak: (kind, name) => welcomeForm.push({ kind, form: name.form }),
  shouldYield: () => ({ yield: false, reason: 'baibu-clear', nextIn: 7500 }),
  now: () => now,
  welcome: true,
});
welcomeFormAnnouncer.tick({ ...trip, metres: 5000, stopCount: 6 });
assert.deepEqual(welcomeForm, [{ kind: 'welcome', form: 'full' }], '预测的 nextIn 不能把欢迎语压成核心形态');
now += 1000;
welcomeFormAnnouncer.tick({ ...trip, metres: 4800, stopCount: 6 });
assert.equal(welcomeForm.length, 1, '欢迎语播放期间不会被重复触发');

// 欢迎语报的是终点站，不是出发站（实机里 welcome 说 vigo、到站说 a_coruna）
now = 20_000;
const welcomeNamed = [];
const nameAnnouncer = createAnnouncer({
  speak: (kind, name) => welcomeNamed.push({ kind, slug: name.slug, name: name.name }),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  welcome: true,
});
nameAnnouncer.tick({ ...trip, metres: 5000, stopCount: 6 });
assert.equal(welcomeNamed[0].slug, 'olhao', '欢迎语报终点站 olhao，不是出发站 algeciras');
assert.equal(welcomeNamed[0].name, '奥良');

// ---------- 播报时机：按车速算提前量、到站要停稳 ----------

// 提前量：有车速就按 25 秒算，再用设置封顶（30 km/h 时 600 m 太早，会提前 72 秒说话）
now = 5000;
const bySpeed = [];
const speeder = createAnnouncer({
  speak: (kind) => bySpeed.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  approachMetres: 600,
});
speeder.tick({ ...trip, metres: 3000, speed: 25 });
assert.deepEqual(bySpeed, ['next']);
now += 5000;
speeder.tick({ ...trip, metres: 400, speed: 8 });
assert.deepEqual(bySpeed, ['next'], '30 km/h 时 400 m 还太早（约 50 秒）');
now += 5000;
speeder.tick({ ...trip, metres: 240, speed: 8 });
assert.deepEqual(bySpeed, ['next', 'approaching'], '进入 250 m（约 30 秒）才报');

// 到站要停稳：40 m 处还开 20 km/h，不喊"到站"
now = 6000;
const atStop = [];
const stopper = createAnnouncer({
  speak: (kind) => atStop.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
stopper.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 300, speed: 6 });
// 21.6 km/h 下 300 m 还有 50 秒，不进 250 m 的提前量，所以先不吭声
assert.deepEqual(atStop, [], '离终点 50 秒时不预报');
now += 3000;
stopper.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 40, speed: 6 });
assert.ok(!atStop.includes('finish'), '还在跑，不报到站');
now += 3000;
stopper.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 40, speed: 0.3 });
assert.ok(atStop.includes('finish'), '停稳才报到站');

// 接上任务时已经贴站了：直接报"即将到站"，不先报一遍"下一站"再报一遍
now = 7000;
const lateJoin = [];
const lateAnnouncer = createAnnouncer({
  speak: (kind) => lateJoin.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
lateAnnouncer.tick({ ...trip, metres: 300 });
assert.deepEqual(lateJoin, ['approaching'], '省掉重复的"下一站"');

// ---------- 让路：等它说完，但有上限；压不压缩看余量 ----------

// 上限 8 秒，期间每 250 ms 重试，满了才照播
now = 10_000;
verdict = { yield: true, reason: 'baibu-turn' };
const waited = [];
const waiter = createAnnouncer({
  speak: (kind, name) => waited.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
waiter.tick(trip);
assert.equal(waited.length, 0, '让路期间不播');
now += 5000;
waiter.tick(trip);
assert.equal(waited.length, 0, '5 秒时还得等——旧版 3 秒就照播，必然撞车');
now += 3000;
waiter.tick(trip);
assert.equal(waited.length, 1, '超过 8 秒照播');
assert.equal(waiter.view.yield, 'timeout');
assert.equal(waited[0].form, 'full', '没有速度信息就完整播，不因为"等久了"砍内容');

// 事实信号（baibu-voice）证明百步真的还在播：8 秒不抢话，放宽到 15 秒上限再照播。
// 实机 11:52：复合提示连播超过 8 秒，8 秒一到起播立刻被暂挂，等于白等。
now = 67_000;
const factWaited = [];
verdict = { yield: true, reason: 'baibu-voice', playing: true, nextIn: null };
const factWaiter = createAnnouncer({
  speak: (kind, name) => factWaited.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
factWaiter.tick(trip);
now += 8000;
factWaiter.tick(trip);
assert.equal(factWaited.length, 0, '事实信号:百步还在播时 8 秒不抢话');
now += 7000;
factWaiter.tick(trip);
assert.equal(factWaited.length, 1, '等满 15 秒上限照播');
assert.equal(factWaiter.view.yield, 'timeout');

// 它一安静就立刻播，不等满
now = 20_000;
const quick = [];
verdict = { yield: true, reason: 'baibu-turn' };
const waiter2 = createAnnouncer({
  speak: (kind, name) => quick.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
waiter2.tick(trip);
now += 1000;
verdict = { yield: false, reason: 'baibu-clear' };
waiter2.tick(trip);
assert.deepEqual(quick, [{ kind: 'next', form: 'full' }], '一安静就播，不补满 8 秒');

// 排队 3.5 秒不再自动缩水。
// 实机 14:05 就是这样：距终点 499 m、还有三十多秒，只因等了 3.8 秒就被压成一声站名。
now = 30_000;
const briefs = [];
verdict = { yield: true, reason: 'baibu-turn' };
const waiter3 = createAnnouncer({
  speak: (kind, name) => briefs.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
waiter3.tick(trip);
now += 3500;
verdict = { yield: false, reason: 'baibu-clear' };
waiter3.tick(trip);
assert.equal(briefs.length, 1);
assert.equal(briefs[0].form, 'full', '等 3.5 秒不该自己砍内容——压缩要看还来不来得及');

// 余量够：距终点 320 m、车速 14 m/s（约 23 秒）→ 完整播（14:05 那单本该如此）
now = 40_000;
const roomyStop = [];
const waiterR = createAnnouncer({
  speak: (kind, name) => roomyStop.push({ kind, form: name.form }),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
waiterR.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 320, speed: 14 });
assert.deepEqual(roomyStop, [{ kind: 'terminal_soon', form: 'full' }], '23 秒余量，完整说');

// 余量紧：距站 200 m、车速 25 m/s（8 秒）→ 核心形态
now = 50_000;
const tight = [];
const waiterT = createAnnouncer({
  speak: (kind, name) => tight.push({ kind, form: name.form }),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
});
waiterT.tick({ ...trip, metres: 200, speed: 25 });
assert.deepEqual(
  tight,
  [{ kind: 'approaching', form: 'core' }],
  '8 秒余量：去掉尾段，保住"即将到站 + 站名"',
);

// 前进预判：它 2 秒后开口、approaching 完整要 9.7 秒 → 不再压成光站名，改核心句（撞上就暂挂让位）
now = 35_000;
const foreseen = [];
verdict = { yield: false, reason: 'baibu-clear', nextIn: 2000 };
const waiterF = createAnnouncer({
  speak: (kind, name) => foreseen.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
waiterF.tick(trip);
now += 2000;
waiterF.tick({ ...trip, metres: 500 });
assert.deepEqual(
  foreseen,
  [
    { kind: 'next', form: 'full' },
    { kind: 'approaching', form: 'core' },
  ],
  '它快开口时 approaching 至少说"各位旅客，车辆即将到达 + 站名"，不只报站名',
);

// 反过来：它 12 秒后才开口，9.7 秒说得完 → 完整播
now = 36_000;
const roomy = [];
verdict = { yield: false, reason: 'baibu-clear', nextIn: 12000 };
const waiterG = createAnnouncer({
  speak: (kind, name) => roomy.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
waiterG.tick(trip);
now += 2000;
waiterG.tick({ ...trip, metres: 500 });
assert.equal(roomy.at(-1).kind, 'approaching');
assert.equal(roomy.at(-1).form, 'full', '来得及说完就完整播');

// approaching 过期：目标站已经换了就不再播
now = 40_000;
const stale = [];
const staleLogs = [];
verdict = { yield: false, reason: 'clear' };
const waiter4 = createAnnouncer({
  speak: (kind) => stale.push(kind),
  shouldYield: () => verdict,
  now: () => now,
  log: (message) => staleLogs.push(message),
});
waiter4.tick(trip);
now += 2000;
verdict = { yield: true, reason: 'baibu-turn' };
waiter4.tick({ ...trip, metres: 500 });
now += 1000;
verdict = { yield: false, reason: 'baibu-clear' };
waiter4.tick({ ...trip, metres: 400, stopNode: 3, stopIndex: 1, isLast: true });
assert.ok(!stale.includes('approaching'), '过期就不再报"即将到站"');
assert.ok(
  staleLogs.some((line) => line.includes('替换') && line.includes('approaching')),
  '被更急的播报顶掉要留日志，便于复盘',
);

// （旧的「finish 排队过期」用例已删：A 之下到站不排队、不等待，这个场景不存在了）

// 到站优先：百步在报"已到达目的地"时先等它说完（≤4 秒），之后照播完整句。
// 两条一起说"到了"是最刺耳的重叠；但也不像转向那样等满 8 秒。
now = 60_000;
const arrive = [];
const arriveLogs = [];
verdict = { yield: true, reason: 'baibu-arrive', nextIn: 300 };
const waiter6 = createAnnouncer({
  speak: (kind, name) => arrive.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
  log: (message) => arriveLogs.push(message),
});
waiter6.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 20 });
assert.deepEqual(arrive, [], '它在报到达，先等它说完');
assert.equal(waiter6.view.yield, 'baibu-arrive', '状态显示在等到达提示');
now += 4500;
waiter6.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 20 });
assert.deepEqual(arrive, [{ kind: 'finish', form: 'full' }], '4.5 秒照播完整句，百步在忙也不砍尾段');
assert.ok(
  arriveLogs.some((line) => line.includes('播报 finish') && line.includes('让路=否(finish-first)')),
  '日志要能看出这一条没有被转向等满 8 秒',
);

// 到站过后再 tick 也不会重复播
now += 1000;
waiter6.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 20 });
assert.equal(arrive.length, 1, '同一站到站只播一次');

// 游戏暂停（Esc 菜单、公交站面板点「下车乘客」时游戏会短暂暂停）：不发起新播报，
// 但正在播的那条必须照常播完，不能被拦腰切断（到站播报正好撞上这个时机）。
let silenced = 0;
const pausedLogs = [];
const silentQueue = [];
const silent = createAnnouncer({
  speak: (kind) => {
    silentQueue.push(kind);
  },
  onSilence: () => {
    silenced += 1;
  },
  now: () => now,
  log: (message) => pausedLogs.push(message),
});
silent.tick(trip);
assert.deepEqual(silentQueue, ['next'], '正常起播');
now += 200;
silent.tick({ ...trip, paused: true });
assert.equal(silenced, 0, '游戏暂停不打断正在播的片段');
assert.ok(
  pausedLogs.some((line) => line.includes('游戏暂停')),
  '日志要写明暂停不发起新播报',
);
assert.ok(
  !pausedLogs.some((line) => line.includes('静音 ·')),
  '游戏暂停不是硬静音',
);
// 暂停期间不发新播报
now += 1500;
silent.tick({ ...trip, metres: 500, paused: true });
assert.deepEqual(silentQueue, ['next'], '暂停期间不发起新播报');
// 恢复后照常按余量播报
now += 3000;
silent.tick({ ...trip, metres: 500 });
assert.deepEqual(silentQueue, ['next', 'approaching'], '恢复后照常播报');
// 游戏画面不在前台（shown=false）：仍然立刻静音并停声
silent.tick({ ...trip, metres: 500, shown: false });
assert.equal(silenced, 1, '不在游戏中仍应停掉当前声音');

// ---------- 到站尾段：整段说或整段跳过（不中途切） ----------

assert.deepEqual(sequenceFor('finish', 'vigo'), [
  'audio/parts/finish.before.ogg',
  'audio/stations/vigo.ogg',
  'audio/parts/finish.after.ogg',
]);
assert.deepEqual(
  sequenceFor('finish', 'vigo', { tail: false }),
  ['audio/parts/finish.before.ogg', 'audio/stations/vigo.ogg'],
  '尾段跳过时只播提示和站名，不留半句',
);

// ---------- 播报之间不互相腰斩 ----------

// 上一条还在播，下一条等它播完再开口（而不是 1.5 秒就切）
now = 70_000;
const queue = [];
verdict = { yield: false, reason: 'clear' };
const waiterH = createAnnouncer({
  speak: (kind) => queue.push(kind),
  shouldYield: () => verdict,
  now: () => now,
  durationOf: (kind) => (kind === 'next' ? 1800 : 9700),
});
waiterH.tick(trip);
assert.deepEqual(queue, ['next']);
now += 1500;
waiterH.tick({ ...trip, metres: 500 });
assert.deepEqual(queue, ['next'], '上一条还在播，不切它');
now += 500;
waiterH.tick({ ...trip, metres: 500 });
assert.deepEqual(queue, ['next', 'approaching'], '等它播完再接，不叠');

// 但更急的可以插队：到站不用排队等 next 播完
now = 80_000;
const cutIn = [];
const waiterI = createAnnouncer({
  speak: (kind) => cutIn.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  durationOf: (kind) => (kind === 'next' ? 1800 : 13100),
});
waiterI.tick(trip);
now += 800;
waiterI.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 20 });
assert.deepEqual(cutIn, ['next', 'finish'], '到站比下一站急，可以插队');

// 欢迎语整单只播一次：换段（stageCount 变）不再寒暄第二遍 24 秒
now = 90_000;
const welcome = [];
const waiterJ = createAnnouncer({
  speak: (kind) => welcome.push(kind),
  shouldYield: () => ({ yield: false, reason: 'clear' }),
  now: () => now,
  welcome: true,
  durationOf: (kind) => (kind === 'welcome' ? 24100 : 1800),
});
waiterJ.tick(trip);
assert.equal(welcome[0], 'welcome');
now += 25_000;
waiterJ.tick({ ...trip, stageCount: 2 });
assert.equal(welcome.filter((kind) => kind === 'welcome').length, 1, '换段不再寒暄第二遍');

// ---------- 百步：预测它什么时候在说话 ----------

const store = new Map();
const read = (key) => store.get(key) ?? null;
let clock = 1000;
const baibu = createBaibu({ read, now: () => clock });

assert.equal(baibu.speaking().busy, false, '没有任何数据 → 不占麦');
assert.equal(baibu.speaking().reason, 'baibu-no-feed', '读不到仪表数据就不占麦');
assert.equal(baibu.active(), false, '没装百步（无仪表、无事实信号）→ 不算在跑');
assert.equal(baibu.detected(), false, '完全没见过百步的键 → 视为未安装');

store.set(SETTINGS, JSON.stringify({ voice: false }));
store.set(FEED, JSON.stringify({ at: 1000, route: true, turn: 'left', distance: 200, speed: 50 }));
assert.equal(baibu.speaking().busy, false, '百步语音关着就不占麦');
assert.equal(baibu.speaking().reason, 'baibu-voice-off');

// 关键：百步从没改过设置就没有这个键，它的默认值是"开"——不能当成关着，否则永远不让路
store.delete(SETTINGS);
clock += 5000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 200, speed: 50 }));
assert.equal(baibu.active(), true, '有新鲜仪表数据 → 百步在跑');
assert.equal(baibu.detected(), true, '有百步键 → 已检测到');
assert.equal(baibu.speaking().busy, true, '设置读不到 → 按默认「开」处理，照常让路');

store.set(SETTINGS, JSON.stringify({ voice: true }));
clock += 8000;

// 车速已知：按剩余秒数落在它的播报时机上（far 40 / near 14 / now 4）
// 换个路口（junction.key 变）会重置采样，等价于"刚驶入这条路"的第一帧。
store.set(
  FEED,
  JSON.stringify({ at: clock, route: true, turn: 'left', junction: { key: 'route-1:4' }, distance: 200, speed: 50 }),
);
assert.equal(baibu.speaking().busy, true, '200 m @ 50 km/h ≈ 14 秒，正是它报近路口的时候');
assert.ok(baibu.speaking().until - clock >= 5000, '要给够它说完一句话的时间');

// 话说完就松口，不是一直占着
clock += 8000;
assert.equal(baibu.speaking().busy, false, '超时后自动松口');

// 跨过 40 秒窗口（从没进窗口到进窗口）
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 700, speed: 50 }));
assert.equal(baibu.speaking().busy, false, '700 m @ 50 km/h ≈ 50 秒，还没到 40 秒窗口');
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 540, speed: 50 }));
assert.equal(baibu.speaking().busy, true, '跨过 40 秒窗口 → 它开始报"前方五百米"');

clock += 8000;

// 变道提示
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 2000, speed: 50, change: { side: 'left', lanes: 1 } }));
assert.equal(baibu.speaking().busy, true, '变道提示也要让路');
assert.equal(baibu.speaking().reason, 'baibu-change');

// change 是状态不是事件：同一次变道一直挂着，不能每 250 ms 续一次（那就变成全程占麦）
clock += 5000;
store.set(
  FEED,
  JSON.stringify({ at: clock, route: true, turn: 'left', distance: 2000, speed: 50, change: { side: 'left', lanes: 1 } }),
);
assert.equal(baibu.speaking().busy, false, '同一次变道挂着不算一直在说话');
store.set(
  FEED,
  JSON.stringify({ at: clock, route: true, turn: 'left', distance: 2000, speed: 50, change: { side: 'right', lanes: 2 } }),
);
assert.equal(baibu.speaking().busy, true, '换成另一种变道要重新让路');

clock += 5000;
// 空闲：distance 为 0 时不能一直算占麦
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 0, speed: 50 }));
assert.equal(baibu.speaking().busy, false, '空闲 distance=0 不应占麦');

// 车速缺失：退回旧的距离判定
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 120 }));
assert.equal(baibu.speaking().busy, true, '没有车速时用 250 m 兜底');
clock += 5000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 800 }));
assert.equal(baibu.speaking().busy, false, '离路口远就不让');

// 到达目的地：单独一种理由，好让报站做语义去重
clock += 20_000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'arrive', distance: 55, speed: 50 }));
assert.equal(baibu.speaking().reason, 'baibu-arrive', '到达也算占麦，但理由要能区分');

// 数据过期不算
clock += 60_000;
assert.equal(baibu.speaking().busy, false, '过期数据不算');
assert.equal(baibu.speaking().reason, 'baibu-no-feed');

// 向后兼容：shouldYield 仍是 {yield, reason}
store.set(SETTINGS, JSON.stringify({ voice: true }));
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 200, speed: 50 }));
assert.deepEqual(
  { yield: baibu.shouldYield().yield, reason: baibu.shouldYield().reason },
  { yield: true, reason: 'baibu-turn' },
);
assert.equal(baibu.label(), '开');
assert.equal(baibu.road(), null, '这一帧没有 towards，就没有路段名');

console.log('model.test.mjs 全部通过');

// ---------- 没有车速时退回距离判定：只认边沿，不能每 tick 续 ----------

// 实机 18:38：车停着（speed=0 → 算不出秒数），后退回距离判定。
// 旧代码每 250 ms 都 hold(4 s)，让路永远不结束——"让路开始 · baibu-turn · 它下一句 未知"之后
// 再没有"让路结束"，所有播报都被无限推迟。
clock += 10_000;
store.set(SETTINGS, JSON.stringify({ voice: true }));
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 50, speed: 0 }));
assert.equal(baibu.speaking().busy, true, '停在路口前 50 m：第一次判它可能要说话');

clock += 5000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 50, speed: 0 }));
assert.equal(baibu.speaking().busy, false, '数据没变就不该一直占麦——5 秒后该让出来');

// 车真的动起来、重新进入范围，才再算一次
clock += 5000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'left', distance: 50, speed: 10 }));
assert.equal(baibu.speaking().busy, false, '速度回来了，按秒数窗口判（50 m @ 36 km/h = 5 秒，不在窗口）');

// ---------- 终点：百步的到站提示不在秒数窗口里 ----------

// `turn.arrive` 系列（前方 50/100/…/20 km 到达目的地、已到达目的地附近）是按距离报的，
// 不走 40/14/4 秒窗口。旧代码看不见它，于是到站时以为"它不会说话"，
// 播完整 13 秒，然后在半路撞上"已到达目的地附近"——实机 14:05 的终点就是这样。
store.set(SETTINGS, JSON.stringify({ voice: true }));
clock += 10_000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'arrive', distance: 100, speed: 20 }));
assert.equal(baibu.speaking().busy, true, '250 m 内要到达了，它随时会报');
assert.equal(baibu.speaking().reason, 'baibu-arrive');

// 远处也挂着 arrive（20 km 外就可能是这个 turn），但不能全程占麦，否则我们永远说不了话
clock += 10_000;
store.set(FEED, JSON.stringify({ at: clock, route: true, turn: 'arrive', distance: 5000, speed: 20 }));
assert.equal(baibu.speaking().busy, false, '离终点还远时 arrive 不该占麦');

// 到站广播：它在报"已到达目的地"时先等它（最多 4 秒），之后照播完整句
now = 60_000;
const arriveOrder = [];
verdict = { yield: true, reason: 'baibu-arrive' };
const arriveWaiter = createAnnouncer({
  speak: (kind, name) => arriveOrder.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
arriveWaiter.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(arriveOrder, [], '它在报到达，我们等 4 秒，不叠着说');
now += 2000;
arriveWaiter.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(arriveOrder, [], '2 秒时还在等');
now += 2500;
arriveWaiter.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(
  arriveOrder,
  [{ kind: 'finish', form: 'full' }],
  '等到 4.5 秒照播完整句，百步在忙也由播放层暂挂让位兜底',
);

// 周边安静时到站仍完整播
now = 70_000;
const quietOrder = [];
verdict = { yield: false, reason: 'baibu-clear' };
const quietStop = createAnnouncer({
  speak: (kind, name) => quietOrder.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
quietStop.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(quietOrder, [{ kind: 'finish', form: 'full' }], '没人抢麦就完整说');

// 百步事实信号 clear、只是预测 nextIn 较近：终点仍完整播，不按预测砍掉尾段
now = 75_000;
const nearOrder = [];
verdict = { yield: false, reason: 'baibu-clear', nextIn: 5000 };
const nearStop = createAnnouncer({
  speak: (kind, name) => nearOrder.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
nearStop.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(nearOrder, [{ kind: 'finish', form: 'full' }], '百步没在忙，预测的 nextIn 不能把终点尾段砍掉');

// 百步确实在忙（非到达提示）：到站仍完整播报，撞上时由播放层暂挂让位
now = 80_000;
const busyOrder = [];
verdict = { yield: true, reason: 'baibu-turn', nextIn: 1000 };
const busyStop = createAnnouncer({
  speak: (kind, name) => busyOrder.push({ kind, form: name.form }),
  shouldYield: () => verdict,
  now: () => now,
});
busyStop.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 30, speed: 0 });
assert.deepEqual(busyOrder, [{ kind: 'finish', form: 'full' }], '百步确实在忙也要完整播报');

// ---------- 站名兜底：没有 schedule 时用地图 places ----------

{
  const places = [
    { at: [1, 2], city: 'A Coruña', kind: 'company' },
    { at: [9, 9], city: 'Vigo', kind: 'city' },
  ];
  let fetchedTimes = 0;
  const placeApi = {
    map: {
      current: () => ({ data: { places: 'places.json' } }),
      fromLngLat: (lng, lat) => [lng * 1000, lat * 1000],
    },
  };
  const placeNames = createPlaceNames(placeApi, {
    fetch: () => {
      fetchedTimes += 1;
      return Promise.resolve({ ok: true, json: () => Promise.resolve(places) });
    },
  });
  assert.equal(placeNames.nearestCity(1000, 2000), '', '第一次还没载完，先返回空');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(placeNames.ready, true, 'places 拉完就绪');
  assert.equal(placeNames.nearestCity(1050, 2010), 'A Coruña', '800 m 内取最近的城市名');
  assert.equal(placeNames.nearestCity(9000, 9000), 'Vigo', '另一处也能取到');
  assert.equal(placeNames.nearestCity(500000, 0), '', '太远的不认，免得认错城市');
  assert.equal(fetchedTimes, 1, '同一份 places 只拉一次');
  assert.equal(slugify(placeNames.nearestCity(1000, 2000)), 'a_coruna', '城市名转成音频文件名');
}

// ---------- 1.5.15：places 地址只允许同源 ----------

assert.equal(safePlacesUrl('places.json'), 'places.json', '相对路径放行');
assert.equal(safePlacesUrl('/plugins/baibu/places.json'), '/plugins/baibu/places.json', '同源根路径放行');
assert.equal(
  safePlacesUrl('https://host.local/plugins/baibu/places.json', 'https://host.local/ui/index.html'),
  'https://host.local/plugins/baibu/places.json',
  '同源绝对地址放行',
);
assert.equal(
  safePlacesUrl('https://evil.example/places.json', 'https://host.local/ui/index.html'),
  '',
  '跨源绝对地址丢弃',
);
assert.equal(
  safePlacesUrl('//evil.example/places.json', 'https://host.local/ui/index.html'),
  '',
  '协议相对地址丢弃',
);
assert.equal(safePlacesUrl('javascript:alert(1)', 'https://host.local/ui/index.html'), '', '危险协议丢弃');
assert.equal(safePlacesUrl('https://evil.example/places.json'), '', '没有页面地址时拒绝绝对地址');
assert.equal(safePlacesUrl('places\u0000.json'), '', '控制字符拒绝');

{
  let fetchedTimes = 0;
  const remote = createPlaceNames(
    { map: { current: () => ({ data: { places: 'https://evil.example/places.json' } }) } },
    {
      fetch: () => {
        fetchedTimes += 1;
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      },
    },
  );
  remote.warm();
  remote.nearestCity(0, 0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fetchedTimes, 0, '跨源 places 地址不能发出请求');
  assert.equal(remote.ready, false);
}

// ---------- 欢迎语等站名：最多 2 秒，站名一到就播 ----------

now = 80_000;
const waitName = [];
verdict = { yield: false, reason: 'clear' };
const nameWaiter = createAnnouncer({
  speak: (kind, name) => waitName.push({ kind, slug: name.slug }),
  shouldYield: () => verdict,
  now: () => now,
  welcome: true,
});
nameWaiter.tick({ ...trip, slug: '', name: '', destSlug: '', destName: '', metres: 5000, stopCount: 6 });
assert.deepEqual(waitName, [], '站名还没到：先等');
now += 1500;
nameWaiter.tick({ ...trip, slug: 'gijon', name: '希洪', destSlug: '', destName: '', metres: 5000, stopCount: 6 });
assert.deepEqual(waitName, [{ kind: 'welcome', slug: 'gijon' }], '站名一到立刻播，不等到 2 秒');

now = 90_000;
const noName = [];
const nameTimeout = createAnnouncer({
  speak: (kind, name) => noName.push({ kind, slug: name.slug }),
  shouldYield: () => verdict,
  now: () => now,
  welcome: true,
});
nameTimeout.tick({ ...trip, slug: '', name: '', destSlug: '', destName: '', metres: 5000, stopCount: 6 });
now += 2100;
nameTimeout.tick({ ...trip, slug: '', name: '', destSlug: '', destName: '', metres: 5000, stopCount: 6 });
assert.deepEqual(noName, [{ kind: 'welcome', slug: '' }], '2 秒还没到就播无站名版，不无限等');

// ---------- places 存进 storage：下次启动不用先开地图页 ----------

{
  const saved = new Map();
  const storage = {
    get: (key, fallback) => (saved.has(key) ? saved.get(key) : fallback),
    set: (key, value) => saved.set(key, value),
  };
  const mapApi = {
    map: {
      current: () => ({ data: { places: 'places.json' } }),
      fromLngLat: (lng, lat) => [lng * 1000, lat * 1000],
    },
  };
  const first = createPlaceNames(mapApi, {
    storage,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve([{ at: [1, 2], city: 'Gijón' }]) }),
  });
  first.warm();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(first.count, 1, '第一次拉到 1 处');
  assert.ok(saved.has('placeNames'), '拉到的列表写进 storage');

  // 第二次启动：地图页还没开（current() 为 null），但缓存能用
  let fetchedAgain = 0;
  const noMapApi = { map: { current: () => null, fromLngLat: () => [0, 0] } };
  const second = createPlaceNames(noMapApi, {
    storage,
    fetch: () => {
      fetchedAgain += 1;
      return Promise.resolve({ ok: false });
    },
  });
  assert.equal(second.nearestCity(1000, 2000), 'Gijón', '没开地图页也能反查到城市');
  assert.equal(fetchedAgain, 0, '有缓存就不再拉');
}

// ---------- 坐标查城市：宿主不给站名表时（地图只给中文名）的正解 ----------

// 实机 19:26 那单：schedule=null、job=null，站名只能靠地图反查，
// 而地图 places 的 city 是本地化中文（"希洪"）→ slugify 成空串 → 对不上 gijon.ogg，
// 播报只能哑着播"欢迎乘坐本班车"。改用基线坐标表（与 route.nodes 同一套坐标）查最近城市。
{
  const cities = createCities();
  assert.equal(cities.count, 223, '坐标表只收 line 类型（客运站）');
  assert.equal(cities.map, 'ets2-1.62');

  // 实机日志里的终点节点坐标
  const hit = cities.nearest(-70415.109375, 29052.77734375);
  assert.equal(hit?.slug, 'gijon', '希洪的站点应查到 gijon');
  assert.ok(hit.metres < 200, `站点离城市中心应只有几十米，实测 ${hit.metres} m`);

  // 拉科鲁尼亚：另一次实机日志的终点
  assert.equal(cities.nearest(-81781.53125, 26730.03125)?.slug, 'a_coruna');

  // 不在基线上（没打补丁的地图 / 无效坐标）→ 宁可不报，也不报错城市
  assert.equal(cities.nearest(Number.NaN, 0), null, '无效坐标不认');

  // 传到 3 km 外仍能查到（客运站可能在城郊）
  assert.equal(cities.nearest(-70482 + 3000, 29007)?.slug, 'gijon', '3 km 内仍算这个城市');
  // 阈值可收紧：超出就放弃（换改过坐标的地图时靠这个不给出错误站名）
  assert.equal(cities.nearest(-70482 + 120, 29007, 100), null, '超过阈值不猜');
}

// ---------- 欢迎语目的地：整条线路的终点，不是当前这一腿的下一站（实机 12-22 19:28） ----------
//
// 实机：特雷勒堡→哥本哈根→欧登塞→不莱梅（3 段），宿主没下发 schedule.stages（=null），
// 插件坐标兜底把首站节点认成哥本哈根，欢迎语说成"本车开往哥本哈根"，实际终点是不莱梅。
{
  // 1) 多段班次 schedule.stages 齐全：欢迎语目的地取最后一段终点
  const multiState = makeState({
    coach: { currentStage: 0, stageCount: 3, coachStops: [2, 3] },
    schedule: {
      stages: [
        { target: 'bus_stop.city.kobenhavn', targetName: '哥本哈根' },
        { target: 'bus_stop.city.odense', targetName: '欧登塞' },
        { target: 'bus_stop.city.bremen', targetName: '不莱梅' },
      ],
    },
  });
  const multiTrip = readTrip(multiState);
  assert.equal(multiTrip.slug, 'kobenhavn', '当前下一站仍是首站');
  assert.equal(multiTrip.destSlug, 'bremen', '欢迎语目的地取整单最后一段终点');
  assert.equal(multiTrip.destName, '不莱梅');
  assert.equal(multiTrip.destSource, 'stage');
  assert.deepEqual(
    multiTrip.via.map((entry) => [entry.slug, entry.name]),
    [
      ['kobenhavn', '哥本哈根'],
      ['odense', '欧登塞'],
    ],
    '途经站取当前段到末段之前的各段终点（不含最终目的地）',
  );
  // 单段班次没有途经站，返回原欢迎语顺序
  assert.deepEqual(sequenceFor('welcome', 'olhao'), [
    'audio/parts/welcome.before.ogg',
    'audio/stations/olhao.ogg',
    'audio/parts/welcome.after.ogg',
  ]);
  // 有途经站：前句 + 终点 + “的长途客车，途经” + 途经站（间隔分隔）+ 安全提醒尾段
  assert.deepEqual(sequenceFor('welcome', 'bremen', { form: 'full', via: ['kobenhavn', 'odense'] }), [
    'audio/parts/welcome.before.ogg',
    'audio/stations/bremen.ogg',
    'audio/parts/welcome.via.before.ogg',
    'audio/stations/kobenhavn.ogg',
    'audio/parts/welcome.via.sep.ogg',
    'audio/stations/odense.ogg',
    'audio/parts/welcome.via.after.ogg',
  ]);
  assert.deepEqual(
    sequenceFor('welcome', 'bremen', { form: 'full', via: ['../evil', 'bremen', 'odense', 'odense'] }),
    [
      'audio/parts/welcome.before.ogg',
      'audio/stations/bremen.ogg',
      'audio/parts/welcome.via.before.ogg',
      'audio/stations/odense.ogg',
      'audio/parts/welcome.via.after.ogg',
    ],
    '途经站过滤非法 slug、与终点同名与重复项',
  );

  // 2) schedule 缺失（实机 12-22 19:28）：整条线路 route 末端节点坐标兜底
  const noSched = makeState({
    coach: { currentStage: 0, stageCount: 3 },
    schedule: null,
    route: {
      id: '',
      nodes: [
        { position: [10916, -26058] },
        { position: [7211, -27386] },
        { position: [1530, -26671] },
        { position: [-4706, -13875] },
      ],
      distances: [600000, 400000, 200000, 0],
      coachStops: [1, 2],
      paths: [],
    },
    routeNext: 0,
  });
  const missing = readTrip(noSched);
  assert.equal(missing.destSlug, '', 'schedule 缺失时先留空，交给坐标兜底');
  assert.deepEqual(
    missing.via.map((entry) => [entry.slug, entry.stopNode, entry.source]),
    [
      ['', 1, 'none'],
      ['', 2, 'none'],
    ],
    'schedule 缺失时途经站先给出中间节点，等坐标兜底取名',
  );
  const cities = createCities();
  const placeStub = {
    ready: true,
    nearestCity: (x) => (x < -3000 ? '不莱梅' : x < 4000 ? '欧登塞' : '哥本哈根'),
  };
  const fallbackLogs = [];
  const fallback = createStopFallback({ cities, placeNames: placeStub, log: (line) => fallbackLogs.push(line) });
  fallback(noSched, missing);
  assert.equal(missing.slug, 'kobenhavn', '下一站站名照旧由节点坐标兜底');
  assert.equal(missing.destSlug, 'bremen', '整条线路终点（路线末端节点）兜底成 bremen');
  assert.equal(missing.destName, '不莱梅');
  assert.equal(missing.destSource, 'map');
  assert.deepEqual(
    missing.via.map((entry) => [entry.slug, entry.name]),
    [
      ['kobenhavn', '哥本哈根'],
      ['odense', '欧登塞'],
    ],
    '途经站按中间节点坐标兜底并保持行车顺序',
  );
  assert.ok(
    fallbackLogs.some((line) => line.includes('途经兜底') && line.includes('哥本哈根(kobenhavn)') && line.includes('欧登塞(odense)')),
    '途经站兜底记日志',
  );

  // 3) 欢迎语播报目的地不莱梅 + 途经哥本哈根、欧登塞，不是首站哥本哈根
  now = 1_200_000;
  const destEvents = [];
  const destLogs = [];
  const destAnnouncer = createAnnouncer({
    speak: (kind, name) => destEvents.push({ kind, slug: name.slug, form: name.form, via: name.via }),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
    minGapMs: 0,
    log: (line) => destLogs.push(line),
    welcome: true,
  });
  destAnnouncer.tick(missing);
  assert.deepEqual(
    destEvents,
    [{ kind: 'welcome', slug: 'bremen', form: 'full', via: ['kobenhavn', 'odense'] }],
    '欢迎语说终点不莱梅并带上途经站',
  );
  assert.ok(
    destLogs.some(
      (line) =>
        line.includes('欢迎语触发') &&
        line.includes('bremen') &&
        line.includes('不莱梅') &&
        line.includes('途经=哥本哈根(kobenhavn)、欧登塞(odense)'),
    ),
    '欢迎语日志记目的地与途经站',
  );
  assert.ok(
    destLogs.some(
      (line) =>
        line.includes('播报 welcome') &&
        line.includes('开往=bremen(不莱梅)') &&
        line.includes('途经=kobenhavn、odense') &&
        !line.includes('站=') &&
        !line.includes('第 1/'),
    ),
    '欢迎语播报日志写开往/途经，不混当前腿的站序与距离',
  );
  // 多段班次目的地 ≠ 下一站：首站 next 不因欢迎语被吞掉，欢迎语说完后照常播
  now += 30_000;
  destAnnouncer.tick({ ...missing, metres: 40000, speed: 15 });
  assert.ok(
    destEvents.some((event) => event.kind === 'next' && event.slug === 'kobenhavn'),
    '目的地与下一站不同：下一站照常播报',
  );

  // 4) 百步正在说话时欢迎语在排队：首站 next 不能把排队中的欢迎语替换掉（实机 12-22 19:41）
  {
    now = 1_300_000;
    const queueEvents = [];
    const queueLogs = [];
    let busy = true;
    const queued = createAnnouncer({
      speak: (kind, name) => queueEvents.push({ kind, slug: name.slug, via: name.via }),
      shouldYield: () =>
        busy ? { yield: true, reason: 'baibu-voice', playing: true, nextIn: null } : { yield: false, reason: 'clear' },
      now: () => now,
      durationOf: () => 0,
      minGapMs: 0,
      log: (line) => queueLogs.push(line),
      welcome: true,
    });
    queued.tick(missing);
    assert.deepEqual(queueEvents, [], '百步在说：欢迎语先排队');
    now += 250;
    queued.tick({ ...missing, metres: 40000, speed: 15 });
    assert.ok(
      !queueLogs.some((line) => line.includes('播报替换') && line.includes('welcome')),
      '首站 next 不能替换排队中的欢迎语',
    );
    busy = false;
    now += 500;
    queued.tick({ ...missing, metres: 40000, speed: 15 });
    assert.deepEqual(
      queueEvents.map((event) => event.kind),
      ['welcome'],
      '百步说完照常播完整欢迎语',
    );
    assert.deepEqual(queueEvents[0].via, ['kobenhavn', 'odense'], '欢迎语带途经站');
    now += 30_000;
    queued.tick({ ...missing, metres: 40000, speed: 15 });
    assert.ok(
      queueEvents.some((event) => event.kind === 'next' && event.slug === 'kobenhavn'),
      '欢迎语之后下一站照常播',
    );
  }

  // 5) 行程信息补全（段数 0 → 3）属于同一单，不重播欢迎语（实机 12-22 19:42）
  {
    now = 1_400_000;
    const againEvents = [];
    const againLogs = [];
    const again = createAnnouncer({
      speak: (kind, name) => againEvents.push({ kind, slug: name.slug }),
      shouldYield: () => ({ yield: false, reason: 'clear' }),
      now: () => now,
      durationOf: () => 0,
      minGapMs: 0,
      log: (line) => againLogs.push(line),
      welcome: true,
    });
    again.tick(missing);
    assert.equal(againEvents.filter((event) => event.kind === 'welcome').length, 1, '首次播欢迎语');
    now += 30_000;
    again.tick({ ...missing, stageCount: 3, stageIndex: 0, metres: 40000, speed: 15 });
    assert.equal(
      againEvents.filter((event) => event.kind === 'welcome').length,
      1,
      '同一单信息补全后（段数 0→3）不重播欢迎语',
    );
    assert.ok(
      againLogs.some((line) => line.includes('欢迎语 同单换路线不重播')),
      '记录同单不重播日志',
    );
  }
}

// ---------- 语音协作协议 v1：事实优先于预测 ----------

// 百步补丁把 player.busy 写进 wp-voice-busy。只要这个键新鲜，判定就完全以它为准：
// 它说"我在说"就不开口，它说"我没说"就立刻能播——不再靠 40/14/4 秒窗口去猜。
{
  const BUSY = 'wp-voice-busy';
  const UNTIL = 'wp-coach-until';
  const bus = new Map();
  let t = 50_000;
  const busRead = (key) => bus.get(key) ?? null;
  const voice = createBaibu({ read: busRead, now: () => t });

  assert.equal(voice.shared(), false, '没有信号键 → 未启用协作');
  assert.equal(voice.speaking().busy, false, '没有信号且没数据 → 不占麦');

  bus.set(SETTINGS, JSON.stringify({ voice: true }));
  // 仪表数据说"离路口还远"，但补丁说"我正在说"——事实优先。
  bus.set(FEED, JSON.stringify({ at: t, route: true, turn: 'left', distance: 3000, speed: 50 }));
  bus.set(BUSY, JSON.stringify({ v: 1, at: t, busy: true, queued: 1 }));
  const talking = voice.speaking();
  assert.equal(voice.shared(), true, '读到新鲜信号 → 协作已启用');
  assert.equal(talking.busy, true, '它在说话，就算离路口很远也要让');
  assert.equal(talking.reason, 'baibu-voice', '理由要能和预测区分开');
  assert.equal(talking.nextIn, null, '正在说这一句时，"下一句何时开口"无从得知');

  // v4 补丁的 playing 要透传给上层：日志用它区分"它正在说"与"它有待播"。
  bus.set(BUSY, JSON.stringify({ v: 1, at: t, busy: true, playing: true, queued: 0 }));
  assert.equal(voice.speaking().playing, true, '事实上报"真的在出声"时要透传 playing');

  // 反过来：它在窗口边缘（预测会 hold），但补丁说"我已经闭嘴了"——立刻可播。
  bus.set(FEED, JSON.stringify({ at: t, route: true, turn: 'left', distance: 300, speed: 50 }));
  bus.set(BUSY, JSON.stringify({ v: 1, at: t, busy: false, queued: 0 }));
  assert.equal(voice.speaking().busy, false, '它自己说闭嘴了，就不许再拿预测占麦');
  assert.ok(
    voice.speaking().nextIn > 7000,
    '不忙时仍要保留预测的 nextIn：300 m @ 50 km/h ≈ 21.6 s，距 14 秒门槛还有约 7.6 s',
  );

  // 信号过期（补丁失效 / 百步停了）→ 退回预测，行为与 1.4.0 一致。
  t += 2000;
  bus.set(FEED, JSON.stringify({ at: t, route: true, turn: 'left', distance: 200, speed: 50 }));
  const stale = voice.speaking();
  assert.equal(voice.shared(), false, 'at 超过 1500 ms 不再算数');
  assert.equal(stale.busy, true, '退回预测后，跨过窗口仍然让路');
  assert.equal(stale.reason === 'baibu-voice', false, '过期信号不能冒充事实');

  // 协议版本不符（旧补丁 + 新插件）→ 当作没有信号，只降级、不误判。
  t += 100;
  bus.set(BUSY, JSON.stringify({ v: 0, at: t, busy: true }));
  assert.equal(voice.shared(), false, '协议版本不符按没有信号处理');
  assert.equal(voice.speaking().reason === 'baibu-voice', false, '版本不符不能拿来判定');

  // 我们这侧的牌子：补丁读的是 until，不是 at。
  bus.set(UNTIL, JSON.stringify({ v: 1, at: t, until: t + 2600, kind: 'finish', form: 'core' }));
  const left = JSON.parse(bus.get(UNTIL)).until - t;
  assert.equal(left, 2600, '写出去的 until 是"还要说多久"的绝对时刻');
}

// ---------- 播报途中让位：只认 playing（真的在出声） ----------

{
  const BUSY = 'wp-voice-busy';
  const bag = new Map();
  let t = 90_000;
  const voice = createBaibu({ read: (key) => bag.get(key) ?? null, now: () => t });
  bag.set(SETTINGS, JSON.stringify({ voice: true }));

  // 队列里有货（被我们礼貌推迟的提示）但没出声——不算，否则会来回抖
  bag.set(BUSY, JSON.stringify({ v: 1, at: t, busy: true, playing: false, queued: 2 }));
  assert.equal(voice.speakingNow(), false, '队列有货但没出声 → 不暂挂自己的播报');

  // 真的在出声 → 让位
  bag.set(BUSY, JSON.stringify({ v: 1, at: t, busy: true, playing: true, queued: 0 }));
  assert.equal(voice.speakingNow(), true, '真的在出声 → 播报暂挂');

  // 旧补丁（v2 及以前）没有 playing 字段 → 返回 false，不做动态让位，行为不变
  bag.set(BUSY, JSON.stringify({ v: 1, at: t, busy: true, queued: 1 }));
  assert.equal(voice.speakingNow(), false, '旧补丁没有 playing → 保持原行为');

  // 信号过期 → false
  bag.set(BUSY, JSON.stringify({ v: 1, at: t - 5000, busy: true, playing: true }));
  assert.equal(voice.speakingNow(), false, '过期信号不算');
}

// ---------- 中途站不能说"终点站到了"（多段班次，实机 12-15 11:42） ----------
//
// 实机：段=2/3、站=1(route.coachStops)、站名=burgos，插件却播了
//   播报 terminal_soon(站名) · burgos · 第 1/1 站
//   播报 finish · burgos · 第 1/1 站     ← 音频是"各位旅客终点站……本次行程到此结束"
// 根因：每一腿的站表只有 1 站（route.end/route.coachStops 兜底），isLast 恒为 true，
// 于是把"本段终点"当成"整条线路终点"。是否真终点要看 stageIndex 是否最后一段。

{
  const mk = (collected) =>
    createAnnouncer({
      speak: (kind) => collected.push(kind),
      shouldYield: () => ({ yield: false, reason: 'clear' }),
      now: () => now,
      durationOf: () => 0,
    });
  const multi = { ...trip, stopCount: 1, stopsSource: 'route.end', fallback: true, stopNode: 3, stopIndex: 0, isLast: true, stageCount: 3 };

  // 第 2/3 段（中途站）：进提前量只能说"即将到站"，停稳也不能说"终点站到了"
  now = 200_000;
  const mid = [];
  const a1 = mk(mid);
  a1.tick({ ...multi, stageIndex: 1, metres: 200, speed: 11 });
  assert.ok(mid.includes('approaching'), '中途站进提前量 → approaching（即将到站）');
  assert.ok(!mid.includes('terminal_soon'), '中途站绝不能说"即将到达终点站"');
  now += 5000;
  a1.tick({ ...multi, stageIndex: 1, metres: 20, speed: 0 });
  assert.ok(!mid.includes('finish'), '中途站停稳也不能说"终点站到了"');

  // 最后一段（3/3）仍是正常终点：terminal_soon + finish
  now = 210_000;
  const end = [];
  const a2 = mk(end);
  a2.tick({ ...multi, stageIndex: 2, metres: 200, speed: 11 });
  assert.ok(end.includes('terminal_soon'), '最后一段照常报"即将到达终点站"');
  now += 5000;
  a2.tick({ ...multi, stageIndex: 2, metres: 20, speed: 0 });
  assert.ok(end.includes('finish'), '最后一段照常报"终点站到了"');

  // 段信息拿不到（stageCount=0）时按旧行为当终点，别把真终点也吞了
  now = 220_000;
  const unknown = [];
  const a3 = mk(unknown);
  a3.tick({ ...multi, stageIndex: 0, stageCount: 0, metres: 200, speed: 11 });
  assert.ok(unknown.includes('terminal_soon'), '段数未知 → 退回旧行为（当终点）');
}

// ---------- 中途到站播报 arrive（1.5.9 起前/尾句为克隆声：各位旅客 + 站名 + 到了，请带好…） ----------
{
  // 片段顺序：before + 站名 + after；core 去掉 after；name 只留站名
  assert.deepEqual(sequenceFor('arrive', 'gijon', { form: 'full' }), [
    'audio/parts/arrive.before.ogg',
    'audio/stations/gijon.ogg',
    'audio/parts/arrive.after.ogg',
  ]);
  assert.deepEqual(sequenceFor('arrive', 'gijon', { form: 'core' }), [
    'audio/parts/arrive.before.ogg',
    'audio/stations/gijon.ogg',
  ]);
  assert.deepEqual(sequenceFor('arrive', 'gijon', { form: 'name' }), ['audio/stations/gijon.ogg']);

  const mk = (collected, yieldFn = () => ({ yield: false, reason: 'clear' })) =>
    createAnnouncer({
      speak: (kind, name) => collected.push({ kind, form: name.form }),
      shouldYield: yieldFn,
      now: () => now,
      durationOf: (kind, form) =>
        kind === 'arrive'
          ? form === 'full'
            ? 2600
            : form === 'core'
              ? 1900
              : 700
          : form === 'full'
            ? 9000
            : 3000,
    });
  const leg = {
    ...trip,
    stopCount: 1,
    stopsSource: 'route.coachStops',
    fallback: false,
    stopNode: 3,
    stopIndex: 0,
    isLast: true,
    stageCount: 3,
  };

  // 第 2/3 段（中途站）：提前量说 approaching，停稳说 arrive（完整形态），绝不是 finish
  now = 300_000;
  const mid = [];
  const a1 = mk(mid);
  a1.tick({ ...leg, stageIndex: 1, metres: 200, speed: 11 });
  assert.deepEqual(mid.map((s) => s.kind), ['approaching'], '中途站 200 m 先说"即将到站"');
  now += 10_000;
  a1.tick({ ...leg, stageIndex: 1, metres: 20, speed: 0 });
  assert.deepEqual(
    mid.map((s) => s.kind),
    ['approaching', 'arrive'],
    '中途站停稳后报 arrive（"各位旅客 X 到了"），不是 finish',
  );
  assert.equal(mid[1].form, 'full', '安静时 arrive 说完整句，不砍半句');
  now += 5_000;
  a1.tick({ ...leg, stageIndex: 1, metres: 20, speed: 0 });
  assert.equal(mid.filter((s) => s.kind === 'arrive').length, 1, '同一站 arrive 只报一次');

  // 最后一段仍走 finish，不会被 arrive 顶掉
  now = 320_000;
  const end = [];
  const a2 = mk(end);
  a2.tick({ ...leg, stageIndex: 2, metres: 20, speed: 0 });
  assert.deepEqual(end.map((s) => s.kind), ['finish'], '最后一段仍是 finish');
  assert.equal(end[0].form, 'full');

  // 再 1 秒百步就要开口：到站优先不精简，arrive 照样整句说（播放层暂挂让位）
  now = 330_000;
  const tight = [];
  const a3 = mk(tight, () => ({ yield: true, reason: 'baibu-turn', nextIn: 1000 }));
  a3.tick({ ...leg, stageIndex: 1, metres: 20, speed: 0 });
  assert.deepEqual(tight.map((s) => s.kind), ['arrive']);
  assert.equal(tight[0].form, 'full', '百步马上开口也不把 arrive 压成光站名');

  // 到站优先：百步正在报"已到达目的地"时先等它，不叠着说"到了"
  now = 340_000;
  const wait = [];
  const a4 = mk(wait, () => ({ yield: true, reason: 'baibu-arrive', nextIn: null }));
  a4.tick({ ...leg, stageIndex: 1, metres: 20, speed: 0 });
  assert.deepEqual(wait, [], '百步正在报到达：arrive 先不发');
  now += 4200;
  a4.tick({ ...leg, stageIndex: 1, metres: 20, speed: 0 });
  assert.deepEqual(wait.map((s) => s.kind), ['arrive'], '最多等 4 秒后照播');

  // 车直接开过中途站（数据跳变 passed）：也要说 arrive，而不是哑着过去
  now = 350_000;
  const run = [];
  const a5 = mk(run);
  a5.tick({ ...leg, stageIndex: 1, metres: 0, speed: 3, passed: true });
  assert.deepEqual(run.map((s) => s.kind), ['arrive'], '过站未停稳 → 仍报 arrive');
}

// ---------- 真实公里数（realdistance.js + readTrip） ----------

{
  // 500 m 直线路线（地图几何），游戏 distances 放大 19 倍
  const nodes = [{ position: [0, 0] }, { position: [1000, 0] }, { position: [3000, 0] }];
  const route = {
    id: 'real-1',
    nodes,
    paths: [],
    distances: [57000, 38000, 0],
    coachStops: [1, 2],
  };
  const state = (overrides = {}) => ({
    telemetry: { paused: false, navigationDistance: 57000, navigationTime: 60, x: 500, z: 0 },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage: 0, stageCount: 1, coachStops: [1, 2] },
    schedule: { stages: [{ target: 'bus_stop.city.olhao', targetName: '奥良' }] },
    ...overrides,
  });

  // 路线折线匹配：routeShown.route 是宿主的只读拷贝（不是同一对象），仍应认出来
  const shownRoute = { ...route, nodes: nodes.map((node) => ({ position: node.position.slice() })) };
  const map = { routeShown: { route: shownRoute, spans: [[[0, 0], [1000, 0], [3000, 0]]] }, data: { scale: 19 } };
  const real = createRealDistance({ getMap: () => map });
  assert.equal(sameRoute(map.routeShown, route), true, '节点相同的拷贝应视为同一路线');

  const tripReal = readTrip(state(), real);
  assert.equal(tripReal.stopNode, 1);
  assert.equal(tripReal.gameMetres, 19000, '原始游戏米数保留在 gameMetres');
  assert.equal(tripReal.metres, 500, '真实米数：到下一站节点沿折线 1000 − 车位置 500');
  assert.equal(tripReal.metresSource, 'track');

  // 车开到 900 m：剩 100 m；再开过节点（passed）→ 0
  assert.equal(
    readTrip(state({ telemetry: { ...state().telemetry, x: 900, z: 0 } }), real).metres,
    100,
    '沿折线实时扣减',
  );
  const passedRoute = { ...route, coachStops: [1] };
  const passedTrip = readTrip(
    state({
      route: passedRoute,
      routeNext: 2,
      coach: { currentStage: 0, stageCount: 1, coachStops: [1] },
      telemetry: { ...state().telemetry, x: 1500, z: 0 },
    }),
    real,
  );
  assert.equal(passedTrip.passed, true);
  assert.equal(passedTrip.metres, 0, '过站后归零');
  assert.equal(passedTrip.metresSource, 'passed');

  // 节点坐标兼容 [x, y, z]（y 是高度）
  const route3 = { ...route, nodes: [{ position: [0, 0, 0] }, { position: [1000, 5, 0] }, { position: [3000, 0, 0] }] };
  const map3 = { ...map, routeShown: { ...map.routeShown, route: { ...shownRoute, nodes: route3.nodes } } };
  assert.equal(
    readTrip(state({ route: route3 }), createRealDistance({ getMap: () => map3 })).metres,
    500,
    '三元节点坐标取 x/z',
  );

  // 没有折线：回退到地图清单 scale（3800 / 19 = 200 m）
  const noSpans = { data: { scale: 19 } };
  const mapOnly = readTrip(makeState(), createRealDistance({ getMap: () => noSpans }));
  assert.equal(mapOnly.gameMetres, 3800);
  assert.equal(mapOnly.metres, 200, '游戏米数 ÷ 地图 scale');
  assert.equal(mapOnly.metresSource, 'map');

  // 折线属于别的路线：不能用，退回比例
  const wrongMap = {
    routeShown: { route: { ...shownRoute, id: 'other-route' }, spans: [[[0, 0], [1000, 0]]] },
    data: { scale: 19 },
  };
  assert.equal(readTrip(makeState(), createRealDistance({ getMap: () => wrongMap })).metresSource, 'map');

  // 行驶中实测比例优先于地图清单 scale（移动 100 m、导航剩 3800→1900 → 实测绘 19）
  let x = 0;
  let nav = 3800;
  const measureState = () => {
    const s = makeState();
    s.telemetry = { ...s.telemetry, x, z: 0, navigationDistance: nav };
    return s;
  };
  const measured = createRealDistance({ getMap: () => ({ data: { scale: 3 } }) });
  assert.equal(readTrip(measureState(), measured).metresSource, 'map', '刚接单还没移动时用地图 scale');
  x = 100;
  nav = 1900;
  const measuredTrip = readTrip(measureState(), measured);
  assert.equal(measuredTrip.metresSource, 'scale', '开动 40 m 后用实测比例');
  assert.equal(Math.round(measuredTrip.metres), 200, '3800 ÷ 19');
  assert.equal(measured.scale(), 19);

  // 宿主完全没有地图：保留原始游戏米数（旧行为，不猜 19）
  const bareTrip = readTrip(makeState(), createRealDistance({ getMap: () => null }));
  assert.equal(bareTrip.metres, 3800);
  assert.equal(bareTrip.metresSource, 'game');

  // 宿主持有 api.map，但地图页还没打开过（current() 为 null）：
  // 先用默认比例 19 回退，不再要求必须打开百步/地图页后才能看到真实米数
  const unopened = createRealDistance({ getMap: () => null, hasMap: () => true });
  const unopenedTrip = readTrip(makeState(), unopened);
  assert.equal(unopenedTrip.metres, 200, '3800 ÷ 19');
  assert.equal(unopenedTrip.metresSource, 'default', '地图页未开过时走默认比例');

  // 轨迹查询本身：沿线定位与节点里程
  const track = createTrack([[[0, 0], [100, 0]], [[100, 0], [300, 100]]]);
  assert.ok(Math.abs(track.length - (100 + Math.hypot(200, 100))) < 1e-6);
  assert.equal(track.locate(50, 0), 50);
  assert.ok(Math.abs(track.locate(50, 0) - 50) < 1e-6);
  assert.equal(track.alongOf(100, 0), 100);
  assert.equal(track.locate(50, 500), null, '偏离路线太远返回 null');
}

// ---------- 区域记忆：实测比例按区域持久化，冷启动直接沿用（英国 15 / 城市 3 不等 40 m） ----------
{
  /** @type {Map<string, any>} */
  const cells = new Map();
  const storage = {
    get: (key, fallback) => (cells.has(key) ? cells.get(key) : fallback),
    set: (key, value) => cells.set(key, value),
  };
  const drive = (x, nav) => {
    const s = makeState();
    s.telemetry = { ...s.telemetry, x, z: 0, navigationDistance: nav };
    return s;
  };
  // 第一次：在英国区域（比例 15）实测 —— 移动 100 m、导航剩 3800 → 2300 → 比例 15
  const first = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  readTrip(drive(0, 3800), first);
  const measured = readTrip(drive(100, 2300), first);
  assert.equal(measured.metresSource, 'scale', '开动后用实测比例');
  assert.equal(first.scale(), 15, '实测比例应为 15');
  assert.ok(cells.has('realScale'), '实测比例应写入 storage');
  const saved = cells.get('realScale').cells;
  const savedKeys = Object.keys(saved);
  assert.equal(savedKeys.length, 1, '只有一个区域格');
  assert.equal(saved[savedKeys[0]], 15, '区域记忆存的应是实测比例');

  // 冷启动（同一区域、地图页未开过、本路线还没实测）：直接用区域记忆，而不是默认 19
  const cold = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  const coldTrip = readTrip(drive(0, 3800), cold);
  assert.equal(coldTrip.metresSource, 'saved', '冷启动应走区域记忆比例');
  assert.equal(Math.round(coldTrip.metres), Math.round(3800 / 15), '3800 ÷ 15，而不是 ÷ 19');
  // 本路线第一个新实测样本直接替换记忆值（不与记忆值做 EMA）：移动 100 m、导航剩 2600 → 12
  const refreshed = readTrip(drive(100, 2600), cold);
  assert.equal(refreshed.metresSource, 'scale');
  assert.equal(cold.scale(), 12, '第一个实测样本应直接替换区域记忆，不与记忆值做 EMA');
  assert.equal(Object.values(cells.get('realScale').cells).at(-1), 12, '区域记忆应刷新为新实测值');

  // 地图清单 scale 比区域记忆更可信：地图页开过时优先用它
  const withMap = readTrip(drive(0, 3800), createRealDistance({ getMap: () => ({ data: { scale: 3 } }), storage }));
  assert.equal(withMap.metresSource, 'map', '地图清单 scale 优先于区域记忆');
  assert.equal(Math.round(withMap.metres), Math.round(3800 / 3));

  // 别的区域（另一格）没有记忆：仍按默认 19
  const elsewhere = { ...drive(0, 3800), telemetry: { ...drive(0, 3800).telemetry, x: 900000, z: 900000 } };
  const farTrip = readTrip(elsewhere, createRealDistance({ getMap: () => null, hasMap: () => true, storage }));
  assert.equal(farTrip.metresSource, 'default', '没有记忆的区域走默认比例');
  assert.equal(Math.round(farTrip.metres), 200, '3800 ÷ 19');

  // storage 读写抛错时不能影响距离计算
  const broken = {
    get: () => {
      throw new Error('boom');
    },
    set: () => {
      throw new Error('boom');
    },
  };
  const safe = createRealDistance({ getMap: () => null, hasMap: () => true, storage: broken });
  assert.equal(readTrip(drive(0, 3800), safe).metresSource, 'default', 'storage 坏了退回默认比例');
  readTrip(drive(100, 2300), safe);
  assert.equal(safe.scale(), 15, 'storage 坏了仍能实测');
}

// ---------- 换路线不沿用旧实测比例：城内 3 不能乘到下一段城际长路线；区域记忆改 10 km 格 ----------
{
  /** @type {Map<string, any>} */
  const cells = new Map();
  const storage = {
    get: (key, fallback) => (cells.has(key) ? cells.get(key) : fallback),
    set: (key, value) => cells.set(key, value),
  };
  const drive = (state, x, nav) => {
    const next = { ...state, telemetry: { ...state.telemetry, x, z: 0, navigationDistance: nav } };
    return next;
  };
  // 路线 A（城内）：实测比例 3 并写入区域记忆
  const cityState = { ...makeState(), route: { ...makeState().route, id: 'city-a' } };
  const city = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  readTrip(drive(cityState, 0, 3800), city);
  const cityMeasured = readTrip(drive(cityState, 100, 3500), city);
  assert.equal(cityMeasured.metresSource, 'scale');
  assert.equal(city.scale(), 3, '城内实测比例 3');
  assert.deepEqual(cells.get('realScale').cells, { '0:0': 3 }, '区域记忆 v2 按 10 km 格存');

  // 换到路线 B（城际长路线，几何/节点数都不同，route.id 空串重算场景另测）：
  // 首帧不能沿用路线 A 的 3，也不能读刚写进城内格的 3，应按默认 19 估算。
  const longState = {
    ...makeState(),
    route: {
      ...makeState().route,
      id: 'long-b',
      nodes: [
        { position: [50000, 0], forward: [1, 0] },
        { position: [50100, 0], forward: [1, 0] },
        { position: [50200, 0], forward: [1, 0] },
        { position: [50300, 0], forward: [1, 0] },
      ],
      distances: [400000, 300000, 100000, 0],
    },
  };
  const long = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  readTrip(drive(longState, 50000, 300000), long);
  const fresh = readTrip(drive(longState, 50000, 300000), long);
  assert.equal(fresh.metresSource, 'default', '换路线首帧走默认比例，不沿用旧路线实测值');
  assert.equal(Math.round(fresh.metres), Math.round(300000 / 19), '300 km 级游戏米数 ÷ 19，而不是 ÷ 3');
  // 新路线行驶 100 m 后按本路线实测（导航少 1900 → 比例 19）
  const longMeasured = readTrip(drive(longState, 50100, 298100), long);
  assert.equal(longMeasured.metresSource, 'scale');
  assert.equal(long.scale(), 19, '新路线用自己的实测比例 19');
  assert.deepEqual(
    cells.get('realScale').cells,
    { '0:0': 3, '5:0': 19 },
    '城内格与城际格分开存，不再互相覆盖',
  );

  // 冷启动回到城内格：区域记忆仍可直接沿用（不是每次启动都退回 19）
  const coldCity = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  const coldCityTrip = readTrip(drive(cityState, 100, 3500), coldCity);
  assert.equal(coldCityTrip.metresSource, 'saved', '冷启动同格沿用区域记忆');
  assert.equal(Math.round(coldCityTrip.metres), Math.round(3800 / 3), '城内格 3800 ÷ 3');

  // 旧版 v1（100 km 格）的区域记忆不再读取，避免旧城内比例污染
  cells.set('realScale', { v: 1, cells: { '0:0': 3 } });
  const oldSaved = createRealDistance({ getMap: () => null, hasMap: () => true, storage });
  assert.equal(
    readTrip(drive(longState, 50000, 300000), oldSaved).metresSource,
    'default',
    '旧版 v1 区域记忆忽略',
  );

  // 路线几何重算（route.id 为空串）：同样重置本路线实测比例
  const s1 = { ...makeState(), route: { ...makeState().route, id: '' } };
  const reroute = createRealDistance({ getMap: () => null, hasMap: () => true });
  readTrip(drive(s1, 0, 3800), reroute);
  readTrip(drive(s1, 100, 3500), reroute);
  assert.equal(reroute.scale(), 3, '第一条路线城内实测 3');
  const moved = {
    ...s1,
    route: {
      ...s1.route,
      nodes: s1.route.nodes.map((node, index) => ({
        position: [index * 100 + 5, 0],
        forward: [1, 0],
      })),
    },
  };
  const afterReroute = readTrip(drive(moved, 100, 3500), reroute);
  assert.equal(afterReroute.metresSource, 'default', 'route.id 为空但几何变了也要重置实测比例');
}

// ---------- 真实公里 轨迹 日志迟滞去重：宿主重算路线时长度 ±抖动不再连打多行（实机 12-23 12:32:13-15） ----------
{
  const route = {
    id: 0,
    nodes: [{ position: [0, 0] }, { position: [100, 0] }, { position: [200, 0] }],
    paths: [],
    distances: [38000, 19000, 0],
    coachStops: [1, 2],
  };
  const state = {
    telemetry: { paused: false, navigationDistance: 38000, navigationTime: 60, x: 0, z: 0 },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage: 0, stageCount: 1, coachStops: [1, 2] },
    schedule: { stages: [{ target: 'bus_stop.city.olhao', targetName: '奥良' }] },
  };
  const map = { routeShown: { route, spans: [[[0, 0], [10244, 0]]] }, data: { scale: 19 } };
  const logs = [];
  const real = createRealDistance({ getMap: () => map, log: (line) => logs.push(line) });
  const trackLines = () => logs.filter((line) => line.includes('真实公里 轨迹')).length;
  readTrip(state, real);
  assert.equal(trackLines(), 1, '首次出现折线记一行');
  map.routeShown = { route, spans: [[[0, 0], [10244, 0]]] }; // 宿主重算：同长的新 spans 对象
  readTrip(state, real);
  map.routeShown = { route, spans: [[[0, 0], [10273, 0]]] }; // 抖动 +29 m
  readTrip(state, real);
  assert.equal(trackLines(), 1, '±100 m 内的重算抖动不重复记');
  map.routeShown = { route, spans: [[[0, 0], [10400, 0]]] }; // 真正变化 ≥100 m
  readTrip(state, real);
  assert.equal(trackLines(), 2, '长度变化 ≥100 m 才重新记一行');
}

// ---------- 分类播报开关：关掉的那类不自动播，其余照常 ----------
{
  let t = 50_000;
  const played = [];
  const ka = createAnnouncer({
    speak: (kind) => played.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => t,
    kinds: { next: false },
  });
  ka.tick(trip);
  assert.equal(played.length, 0, '关掉 next 时不播下一站');
  t += 2000;
  ka.tick({ ...trip, metres: 500 });
  assert.deepEqual(played, ['approaching'], '同一站进入提前量仍照常播 approaching');
  t += 2000;
  ka.tick({ ...trip, metres: 20, stopNode: 3, stopIndex: 1, isLast: true });
  assert.equal(played.at(-1), 'finish', '未关掉的到站类型不受影响');

  // 关掉 approaching：next 照常，进入提前量不播；重新打开开关也不补播已错过的
  let t2 = 60_000;
  const played2 = [];
  const kb = createAnnouncer({
    speak: (kind) => played2.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => t2,
    kinds: { approaching: false },
  });
  kb.tick(trip);
  assert.deepEqual(played2, ['next'], '关掉 approaching 时 next 照常播');
  t2 += 2000;
  kb.tick({ ...trip, metres: 500 });
  assert.equal(played2.length, 1, '关掉 approaching 时进入提前量不播');
  kb.setKinds({});
  assert.equal(kb.view && kb.view.last, 'next', '重新打开开关前没有别的播报');
  t2 += 2000;
  kb.tick({ ...trip, metres: 450 });
  assert.equal(played2.at(-1), 'approaching', '重新打开后，进入提前量会恢复播报');
}

// ---------- 多站班次采样：diag 记录 stages / coachStops / coachAnchors 原始字段 ----------
{
  const logs = [];
  const multiState = {
    telemetry: { paused: false },
    gameShown: true,
    route: {
      id: 'r-multi',
      nodes: [
        { position: [0, 0] },
        { position: [100, 0] },
        { position: [200, 0] },
        { position: [300, 0] },
      ],
      distances: [300, 200, 100, 0],
      coachStops: [1, 2, 3],
      coachAnchors: [[1, { position: [100, 0], span: null }]],
    },
    routeNext: 0,
    coach: { currentStage: 0, stageCount: 3, coachStops: [1, 2, 3] },
    schedule: {
      stages: [
        { source: 'bus_stop.city.a', sourceName: 'A', target: 'bus_stop.city.b', targetName: 'B' },
        { source: 'bus_stop.city.b', sourceName: 'B', target: 'bus_stop.city.c', targetName: 'C' },
        { source: 'bus_stop.city.c', sourceName: 'C', target: 'bus_stop.city.d', targetName: 'D' },
      ],
    },
  };
  const multiDiag = createTripDiag({ log: (line) => logs.push(line), mapCurrent: () => null, verbose: true, settleMs: 0 });
  multiDiag(multiState, readTrip(multiState));
  assert.ok(
    logs.some(
      (line) => line.includes('多站采样') && line.includes('stage=1/3') && line.includes('bus_stop.city.c') && line.includes('"targetName":"C"'),
    ),
    '多站班次应记录 schedule.stages 原始值',
  );
  assert.ok(
    logs.some(
      (line) =>
        line.includes('多站采样') &&
        line.includes('route.coachStops=[1,2,3]') &&
        line.includes('coach.coachStops=[1,2,3]') &&
        line.includes('route.coachAnchors=[[1,{"position":[100,0],"span":null}]]'),
    ),
    '多站班次应记录 coachStops 与 coachAnchors 原始值',
  );

  // 单站直达单不打多站采样，避免正常日志刷屏
  const singleLogs = [];
  const singleDiag = createTripDiag({ log: (line) => singleLogs.push(line), mapCurrent: () => null, verbose: true, settleMs: 0 });
  const singleStop = makeState({
    route: { ...makeState().route, coachStops: [3] },
    coach: { currentStage: 0, stageCount: 1, coachStops: [3] },
  });
  singleDiag(singleStop, readTrip(singleStop));
  assert.ok(!singleLogs.some((line) => line.includes('多站采样')), '单站班次不打多站采样');
}

// ---------- 换段竞态：终点站不能提前播（实机 12-17 12:01:16） ----------
//
// 实机：段=2/3 在拉罗歇尔正常播 arrive（12:01:13）；12:01:16 宿主先把 stage 推进到 3/3
// （站名变成南特），route 还是上一段旧路线、旧站节点已 passed/0 m，结果把上一段的中途站
// 当成终点播了 finish（距=0m），实际离南特还有 53 km；0.3 秒后新路线才下发。
{
  const leg2Route = {
    id: '',
    nodes: [{ position: [0, 0] }, { position: [100, 0] }, { position: [200, 0] }],
    paths: [],
    distances: [100, 0, 0],
    coachStops: [1],
  };
  const leg3Route = {
    id: '',
    nodes: [{ position: [100, 0] }, { position: [300, 0] }, { position: [500, 0] }],
    paths: [],
    distances: [3000, 1000, 0],
  };
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const legState = (route, currentStage, routeNext) => ({
    telemetry: { paused: false, speed: 0, x: 100, z: 0 },
    gameShown: true,
    route,
    routeNext,
    coach: { currentStage, stageCount: 3, coachStops: route.coachStops },
    schedule: { stages: [stage('a', 'A'), stage('larochelle', '拉罗歇尔'), stage('nantes', '南特')] },
  });
  const mk = (events) =>
    createAnnouncer({
      speak: (kind) => events.push(kind),
      shouldYield: () => ({ yield: false, reason: 'clear' }),
      now: () => now,
      durationOf: () => 0,
    });

  now = 500_000;
  const events = [];
  const a = mk(events);
  const atLarochelle = readTrip(legState(leg2Route, 1, 1));
  assert.equal(atLarochelle.stageIndex, 1);
  assert.equal(atLarochelle.metres, 0);
  a.tick(atLarochelle);
  assert.deepEqual(events, ['arrive'], '第 2/3 段停在拉罗歇尔 → arrive');

  // 宿主先推进到第 3/3 段（站名已变南特），路线还是上一段旧路线（旧站已 passed）
  now += 5000;
  const stale = readTrip(legState(leg2Route, 2, 2));
  assert.equal(stale.stageIndex, 2);
  assert.equal(stale.name, '南特');
  assert.equal(stale.routeKey, atLarochelle.routeKey, '旧路线指纹没变');
  assert.equal(stale.passed, true);
  a.tick(stale);
  assert.deepEqual(events, ['arrive'], '路线还没换：不能把上一段的中途站当终点提前播 finish');

  // 0.3 秒后新路线下发：南特段 3 km 外，未进提前量，不播
  now += 1000;
  const nantes = readTrip(legState(leg3Route, 2, 0));
  assert.notEqual(nantes.routeKey, stale.routeKey, '新路线指纹应变化');
  assert.equal(nantes.stopNode, 2);
  a.tick({ ...nantes, speed: 15 });
  assert.deepEqual(events, ['arrive'], '新路线到了、还在 3 km 外，不播');

  // 进入提前量 → terminal_soon；停稳 → finish（新段的真终点照常播）
  now += 5000;
  a.tick({ ...nantes, metres: 200, speed: 11 });
  assert.deepEqual(events, ['arrive', 'terminal_soon'], '最后一段进提前量才报终点预告');
  now += 10_000;
  a.tick({ ...nantes, metres: 20, speed: 0 });
  assert.deepEqual(events, ['arrive', 'terminal_soon', 'finish'], '真到南特停稳才报 finish');

  // 暂停在站上没播 arrive：恢复后遇到同一换段竞态，补播上一段的 arrive，但不能播新段 finish
  now = 600_000;
  const pausedEvents = [];
  const b = mk(pausedEvents);
  b.tick({ ...atLarochelle, paused: true });
  assert.deepEqual(pausedEvents, [], '暂停期间不发起新播报');
  now += 3000;
  b.tick(stale);
  assert.deepEqual(pausedEvents, ['arrive'], '换段时补播上一段已到站但没播的 arrive（不是南特 finish）');
  now += 10_000;
  b.tick({ ...nantes, metres: 200, speed: 11 });
  assert.deepEqual(pausedEvents, ['arrive', 'terminal_soon'], '新段照常播报（到站补播结束后）');
}

// ---------- 1.5.13：空 routeId 换段且同站号时，不能沿用上一段的去重键 ----------
{
  const legRoute = (firstX) => ({
    id: '',
    nodes: [{ position: [firstX, 0] }, { position: [firstX + 100, 0] }, { position: [firstX + 200, 0] }],
    paths: [],
    distances: [5000, 3000, 0],
    coachStops: [1],
  });
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const legState = (route, currentStage) => ({
    telemetry: { paused: false, speed: 10, x: route.nodes[0].position[0] },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage, stageCount: 3, coachStops: route.coachStops },
    schedule: { stages: [stage('a', 'A'), stage('b', 'B'), stage('c', 'C')] },
  });
  const mk = (events) =>
    createAnnouncer({
      speak: (kind) => events.push(kind),
      shouldYield: () => ({ yield: false, reason: 'clear' }),
      now: () => now,
      durationOf: () => 0,
    });

  const r1 = legRoute(0);
  const r2 = legRoute(1000);
  now = 700_000;
  const events = [];
  const a = mk(events);
  const near1 = readTrip(legState(r1, 0));
  assert.equal(near1.routeId, '');
  a.tick({ ...near1, isLast: false, metres: 200, speed: 10 });
  now += 10_000;
  a.tick({ ...near1, isLast: false, metres: 20, speed: 0 });
  assert.deepEqual(events, ['approaching', 'arrive'], '第 1 段先 approaching 再 arrive');

  // 第 2 段：route.id 仍是空串、站数仍为 1、站号仍为 1，只有路线指纹变了
  now += 10_000;
  const near2 = readTrip(legState(r2, 1));
  assert.equal(near2.routeId, '');
  assert.equal(near2.stopNode, near1.stopNode);
  assert.equal(near2.stopCount, near1.stopCount);
  assert.notEqual(near2.routeKey, near1.routeKey, '换段后路线指纹必须变化');
  a.tick({ ...near2, isLast: false, metres: 5000, speed: 15 });
  now += 10_000;
  a.tick({ ...near2, isLast: false, metres: 200, speed: 8 });
  now += 10_000;
  a.tick({ ...near2, isLast: false, metres: 20, speed: 0 });
  assert.deepEqual(
    events,
    ['approaching', 'arrive', 'next', 'approaching', 'arrive'],
    '新一段必须清掉上一段同站号的去重键，照常播报（不能整段静默）',
  );
}

// ---------- 换段竞态：旧路线残影不能借新段站名误播 approaching，且要补播上一段的 arrive（实机 12-22 18:50） ----------
//
// 实机：18:50:34 柏林到站，宿主先换了路线（418 节点，终点不变、路线指纹变了），
// 插件在柏林的 0 m 处进过站但车还在动（未停稳，没播 arrive）；18:50:43 宿主先把 stage 推到 2/3
// （站名变罗斯托克），route 还是上一条旧路线、旧站节点距 460 m，结果误播 approaching 罗斯托克 460 m；
// 0.26 秒后新路线（390 节点，罗斯托克 78 km）才到，又播了一遍 next 罗斯托克 78 km。
{
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const stages = [stage('berlin', '柏林'), stage('rostock', '罗斯托克'), stage('trelleborg', '特雷勒堡')];
  const routeA = {
    id: '',
    nodes: [{ position: [0, 0] }, { position: [100, 0] }, { position: [200, 0] }, { position: [300, 0] }],
    paths: [],
    distances: [900, 700, 500, 0],
    coachStops: [2, 3],
  };
  // 到站后宿主重读的路线：节点数/指纹变了，终点还是柏林（与 routeA 同一点），站节点换成 1。
  const routeB = {
    id: '',
    nodes: [{ position: [10, 0] }, { position: [150, 0] }, { position: [300, 0] }],
    paths: [],
    distances: [660, 200, 0],
    coachStops: [1, 2],
  };
  // 新段真路线：罗斯托克 78 km。
  const routeC = {
    id: '',
    nodes: [{ position: [400, 0] }, { position: [500, 0] }],
    paths: [],
    distances: [80000, 0],
    coachStops: [1],
  };
  const raceState = (route, currentStage, routeNext, speed) => ({
    telemetry: { paused: false, speed, x: 0, z: 0 },
    gameShown: true,
    route,
    routeNext,
    coach: { currentStage, stageCount: 3, coachStops: route.coachStops },
    schedule: { stages },
  });
  const raceEvents = [];
  const raceLogs = [];
  const racer = createAnnouncer({
    speak: (kind, name) => raceEvents.push({ kind, form: name.form, slug: name.slug }),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
    minGapMs: 0,
    log: (message) => raceLogs.push(message),
  });
  now = 1_100_000;

  const legA = readTrip(raceState(routeA, 0, 0, 8));
  racer.tick({ ...legA, metres: 300, speed: 8 });
  racer.tick({ ...legA, metres: 200, speed: 8 });
  assert.deepEqual(
    raceEvents.map((s) => s.kind),
    ['next', 'approaching'],
    '柏林进提前量先报下一站、即将到站',
  );

  // 到站后宿主重读路线（终点不变）；车在动没停稳 → 不播 arrive，但记下"进过站"。
  now += 5000;
  const legB = readTrip(raceState(routeB, 0, 1, 6));
  racer.tick({ ...legB, speed: 6 });
  assert.deepEqual(raceEvents.map((s) => s.kind), ['next', 'approaching'], '未停稳且已贴近站：不报到站');

  // 宿主先推进 stage 到 2/3（站名罗斯托克），route 还是旧路线 routeB，旧站节点在 460 m 内。
  now += 5000;
  const stale = readTrip(raceState(routeB, 1, 0, 8));
  assert.equal(stale.stageIndex, 1);
  assert.equal(stale.name, '罗斯托克');
  assert.equal(stale.metres, 460);
  racer.tick({ ...stale, speed: 8 });
  assert.deepEqual(
    raceEvents.map((s) => s.kind),
    ['next', 'approaching', 'arrive'],
    '换段旧路线残影：补播上一段柏林的 arrive，不能把旧站当成罗斯托克 approaching',
  );
  assert.equal(raceEvents[2].slug, 'berlin', '补播用上一段旧站名（柏林），不是新段站名');
  assert.ok(raceLogs.some((line) => line.includes('换段等新路线')), '应记下等新路线');
  assert.ok(raceLogs.some((line) => line.includes('补播到站 arrive') && line.includes('berlin(柏林)')), '应记下补播到站');
  assert.ok(
    raceLogs.some((line) => line.includes('播报 arrive') && line.includes('站=berlin(柏林)') && line.includes('距=0m') && line.includes('第 1/2 站')),
    '补播日志用旧站距离与站序',
  );
  assert.ok(!raceEvents.some((s) => s.kind === 'approaching' && s.slug === 'rostock'), '不能提前播罗斯托克即将到站');

  // 0.3 秒后新路线下发：罗斯托克 78 km → 正常播 next。
  now += 300;
  const fresh = readTrip(raceState(routeC, 1, 0, 8));
  assert.equal(fresh.metres, 80000);
  racer.tick({ ...fresh, speed: 8 });
  assert.deepEqual(
    raceEvents.map((s) => s.kind),
    ['next', 'approaching', 'arrive', 'next'],
    '新路线到了才按真实距离播下一站',
  );
  assert.equal(raceEvents[3].slug, 'rostock');
  assert.ok(raceLogs.some((line) => line.includes('换段新路线已到')), '新路线到达后解除挂起');
  assert.ok(
    raceLogs.some((line) => line.includes('播报 next') && line.includes('站=rostock(罗斯托克)') && line.includes('距=80000m')),
    '新段的 next 按真实 78 km 播报',
  );
}

// ---------- 中途停靠加油站重新规划路线：不能把同一站再报一遍（实机 12-18 12:36） ----------
//
// 实机：12:35:31 已播报 approaching rennes；12:36:30 车拐进加油站（百步 place.service），
// 游戏重算路线（240 节点 → 25 号站 712 m），21 秒后又重算一次（229 节点 → 14 号站 389 m）。
// routeKey 全变 → 旧逻辑清空 announced / lastStopNode，停在加油站里又播了 next 和 approaching。
{
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const dest = { position: [5000, 0] };
  const mkState = (route, routeNext, speed) => ({
    telemetry: { paused: false, speed, x: 0, z: 0 },
    gameShown: true,
    route,
    routeNext,
    coach: { currentStage: 0, stageCount: 2, coachStops: route.coachStops },
    schedule: { stages: [stage('rennes', '雷恩'), stage('lehavre', '勒阿弗尔')] },
  });
  const mkRoute = (nodes, coachStops) => ({
    id: '',
    nodes: [...nodes, dest],
    paths: [],
    distances: nodes.map((_, index) => (nodes.length - index) * 1000).concat(0),
    coachStops,
  });
  const originalRoute = mkRoute(
    [{ position: [0, 0] }, { position: [1000, 0] }, { position: [2000, 0] }],
    [2],
  );
  const detour1 = mkRoute(
    [{ position: [500, 80] }, { position: [900, 40] }, { position: [1400, 0] }, { position: [2000, 0] }],
    [3],
  );
  const detour2 = mkRoute(
    [{ position: [600, 60] }, { position: [1200, 0] }, { position: [2000, 0] }],
    [2],
  );

  now = 900_000;
  const events = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
  });
  const original = readTrip(mkState(originalRoute, 0, 20));
  assert.equal(original.stopNode, 2);
  assert.equal(original.stopKey, '0|bus_stop.city.rennes|0');
  a.tick({ ...original, metres: 50000, speed: 20 });
  assert.deepEqual(events, ['next'], '起步先报下一站');

  now += 5000;
  a.tick({ ...original, metres: 454, speed: 20 });
  assert.deepEqual(events, ['next', 'approaching'], '主路上进提前量报即将到站');

  // 拐进加油站：路线从加油站重新规划，站点节点号变了、终点不变
  now += 5000;
  const gas1 = readTrip(mkState(detour1, 0, 6));
  assert.equal(gas1.stopNode, 3);
  assert.notEqual(gas1.routeKey, original.routeKey, '重算后路线指纹变化');
  assert.equal(gas1.stopKey, original.stopKey, '重算后目标站身份不变');
  assert.equal(gas1.legKey, original.legKey, '重算后仍属同一腿');
  a.tick({ ...gas1, metres: 712, speed: 6 });
  assert.deepEqual(events, ['next', 'approaching'], '加油站重算路线 712 m：不再重播"下一站"');

  // 加油站内再次重算：停稳在站内 403 m，也不能把 approaching 再报一遍
  now += 5000;
  const gas2 = readTrip(mkState(detour2, 0, 0));
  assert.equal(gas2.stopNode, 2);
  assert.equal(gas2.stopKey, original.stopKey);
  a.tick({ ...gas2, metres: 403, speed: 0 });
  assert.deepEqual(events, ['next', 'approaching'], '加油站里再重算：不重复报即将到站');

  // 真开到雷恩站停稳 → 照常报中途到站 arrive
  now += 5000;
  a.tick({ ...gas2, metres: 10, speed: 0 });
  assert.deepEqual(events, ['next', 'approaching', 'arrive'], '到真站停稳照常报 arrive');

  // 换到下一段（南特/勒阿弗尔方向）时去重必须清掉，不能沿用上一段
  now += 10_000;
  const nextLegRoute = mkRoute([{ position: [0, 0] }, { position: [1000, 0] }], [1]);
  const nextLegState = mkState(nextLegRoute, 0, 15);
  nextLegState.coach = { currentStage: 1, stageCount: 2, coachStops: [1] };
  const nextLeg = readTrip(nextLegState);
  assert.notEqual(nextLeg.legKey, original.legKey, '换段后 legKey 必须变化');
  a.tick({ ...nextLeg, metres: 400, speed: 20 });
  assert.deepEqual(events, ['next', 'approaching', 'arrive', 'terminal_soon'], '新一段照常报终点预告');
}

// ---------- 导航途经点不是站表：加油站/节点 0 不能被当成下一站（实机 12-18 12:51 / 12:57） ----------
//
// 实机：state.routeStops 是导航途经点（12:45 是加油站节点 55，12:53 重算后是 [0,2]、[0,2,109]）。
// 旧逻辑把它当站表：12:51 拐进加油站时按途经点 55 报了「即将到达终点站 lehavre」351 m；
// 12:57 在加油站重启后把节点 0 当下一站（距 0 m），直接播了 arrive。
{
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const nodes = Array.from({ length: 10 }, (_, index) => ({ position: [index * 100, 0] }));
  const waypointState = {
    telemetry: { paused: false, speed: 10, x: 400, z: 0 },
    gameShown: true,
    route: {
      id: '',
      nodes,
      paths: [],
      distances: [30000, 28000, 26000, 24000, 20000, 19650, 17000, 14000, 11000, 8000],
      coachStops: [],
      activeEnd: null,
    },
    routeNext: 4,
    routeStops: [5],
    coach: { currentStage: 1, stageCount: 2 },
    schedule: { stages: [stage('rennes', '雷恩'), stage('lehavre', '勒阿弗尔')] },
  };
  const waypointTrip = readTrip(waypointState);
  assert.equal(waypointTrip.stopsSource, 'route.end', 'routeStops 是导航途经点，不能当站表');
  assert.equal(waypointTrip.stopNode, 9, '没有客运站表时按路线末端（本段终点）走');
  assert.equal(waypointTrip.metres, 12000);
  const wpEvents = [];
  const wpAnnouncer = createAnnouncer({
    speak: (kind) => wpEvents.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
  });
  now = 950_000;
  wpAnnouncer.tick(waypointTrip);
  assert.deepEqual(wpEvents, [], '离终点 12 km 时经过加油站途经点，不报即将到达');

  const longNodes = Array.from({ length: 117 }, (_, index) => ({ position: [index * 100, 0] }));
  const longDistances = longNodes.map((_, index) => (longNodes.length - 1 - index) * 1000);
  const restartedState = {
    telemetry: { paused: false, speed: 0, x: 0, z: 0 },
    gameShown: true,
    route: {
      id: '',
      nodes: longNodes,
      paths: [],
      distances: longDistances,
      coachStops: [],
      activeEnd: null,
    },
    routeNext: 0,
    routeStops: [0, 2, 109],
    coach: { currentStage: 1, stageCount: 2 },
    schedule: { stages: [stage('rennes', '雷恩'), stage('lehavre', '勒阿弗尔')] },
  };
  const restarted = readTrip(restartedState);
  assert.equal(restarted.stopNode, 116, '节点 0 /途经点 2 不能当成下一站');
  assert.equal(restarted.metres, 116000, '距终点应是整段剩余里程，不是 0 m');

  now = 960_000;
  const restartEvents = [];
  const restartAnnouncer = createAnnouncer({
    speak: (kind) => restartEvents.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
  });
  restartAnnouncer.tick(restarted);
  assert.deepEqual(restartEvents, [], '在加油站恢复行程时不能立刻报 arrival/end');
  now += 5000;
  restartAnnouncer.tick({ ...restarted, metres: 300, speed: 15 });
  assert.deepEqual(restartEvents, ['terminal_soon'], '真正进入终点提前量才报终点预告');
  now += 10_000;
  restartAnnouncer.tick({ ...restarted, metres: 20, speed: 0 });
  assert.deepEqual(restartEvents, ['terminal_soon', 'finish'], '到真终点停稳才报 finish');

  // 即便客运站表里混进节点 0（路线起点），也要忽略
  const zeroStopState = {
    ...waypointState,
    route: { ...waypointState.route, coachStops: [0, 5] },
    routeNext: 0,
    routeStops: [],
  };
  const zeroTrip = readTrip(zeroStopState);
  assert.equal(zeroTrip.stopsSource, 'route.coachStops');
  assert.equal(zeroTrip.stopNode, 5, '节点 0 是路线起点，不能当作下一站');
  assert.deepEqual(zeroTrip.stops, [5]);
}

// ---------- 1.5.14：行程结束后欢迎语状态重置；试听登记占麦 ----------
{
  now = 800_000;
  const events = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
    welcome: true,
  });
  const order = {
    ...trip,
    routeId: '',
    stageCount: 1,
    stopCount: 1,
    stopNode: 1,
    stopIndex: 0,
    isLast: false,
    stageIndex: 0,
    slug: 'olhao',
    name: '奥良',
    sourceName: '',
    nameSource: 'stage',
    metres: 5000,
    speed: 10,
    paused: false,
    shown: true,
    passed: false,
    fallback: false,
    stopsSource: 'route.coachStops',
    navigationDistance: null,
  };
  a.tick(order);
  assert.deepEqual(events, ['welcome'], '第一单播欢迎语');
  now += 1000;
  a.tick(null); // 行程结束
  now += 1000;
  a.tick(order);
  assert.deepEqual(events, ['welcome', 'welcome'], '行程结束必须重置欢迎记录，下一单照常欢迎');
}

{
  now = 900_000;
  const events = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 9000,
  });
  await a.preview('next');
  assert.deepEqual(events, ['next'], '试听直接播');
  const base = {
    ...trip,
    stopNode: 2,
    stopIndex: 0,
    stopCount: 2,
    isLast: false,
    fallback: false,
    stopsSource: 'route.coachStops',
    stageIndex: 0,
    stageCount: 1,
    slug: 'olhao',
    name: '奥良',
    metres: 200,
    speed: 10,
    paused: false,
    shown: true,
    passed: false,
  };
  a.tick(base);
  now += 2000;
  a.tick({ ...base });
  assert.deepEqual(events, ['next'], '试听占麦期间，自动播报不能立刻叠上来');
  now += 8000;
  a.tick({ ...base });
  assert.deepEqual(events, ['next', 'approaching'], '试听占麦结束后自动播报继续');
}

// ---------- 1.5.16：还原其它边缘问题 ----------
{
  // places 拉取失败后应允许重试（retryMs:0 让测试立即可重试）
  let calls = 0;
  const mapApi = {
    map: {
      current: () => ({ data: { places: 'places.json' } }),
      fromLngLat: (lng, lat) => [lng, lat],
    },
  };
  const retry = createPlaceNames(mapApi, {
    retryMs: 0,
    fetch: () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('network down'));
      return Promise.resolve({ ok: true, json: () => Promise.resolve([{ at: [10, 20], city: 'Vigo' }]) });
    },
  });
  retry.warm();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  assert.equal(retry.ready, false, '第一次失败后不能伪造就绪');
  retry.warm();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 2, '失败后再次 warm 应重新请求');
  assert.equal(retry.ready, true);
  assert.equal(retry.nearestCity(10, 20), 'Vigo');
}

{
  // 同一订单中途改 routeId / 站数：欢迎语不重播
  now = 810_000;
  const events = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
    welcome: true,
  });
  const base = {
    ...trip,
    routeId: 'route-a',
    stageCount: 3,
    stageIndex: 2,
    stopCount: 1,
    stopNode: 1,
    stopIndex: 0,
    isLast: true,
    slug: 'nantes',
    name: '南特',
    sourceName: '',
    nameSource: 'stage',
    metres: 5000,
    speed: 10,
    paused: false,
    shown: true,
    passed: false,
    fallback: false,
    stopsSource: 'route.coachStops',
    navigationDistance: null,
  };
  a.tick(base);
  assert.deepEqual(events, ['welcome'], '首单欢迎');
  now += 1000;
  a.tick({ ...base, routeId: 'route-b', routeKey: `${base.routeKey}|reroute` });
  assert.deepEqual(events, ['welcome'], '同一订单改道换 routeId 不重播欢迎');
  now += 1000;
  a.tick({ ...base, routeId: '', stopCount: 2, routeKey: `${base.routeKey}|reroute2` });
  assert.deepEqual(events, ['welcome'], '同一订单换站数（routeId 为空）也不重播欢迎');
}

{
  // thinWarned 每单重置：两单 fallback 应各打一次日志
  now = 820_000;
  const logs = [];
  const a = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 0,
    log: (line) => logs.push(line),
  });
  const fb = {
    ...trip,
    routeId: 'f1',
    stopCount: 1,
    stopIndex: 0,
    isLast: true,
    fallback: true,
    stopsSource: 'route.end',
    stageCount: 1,
    stageIndex: 0,
    metres: 5000,
    speed: 10,
    paused: false,
    shown: true,
    passed: false,
  };
  a.tick(fb);
  now += 1000;
  a.tick(null);
  now += 1000;
  a.tick({ ...fb, routeId: 'f2' });
  assert.equal(logs.filter((line) => line.includes('站表无中间站')).length, 2, '每单都应重新提示站表兜底');
}

{
  // 长播报被暂挂（Promise 未落定）时，即使过了名义时长也不能接播下一条
  now = 830_000;
  const events = [];
  let resolveFirst;
  let first = true;
  const a = createAnnouncer({
    speak: (kind) => {
      events.push(kind);
      if (first) {
        first = false;
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return undefined;
    },
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 5000,
  });
  const base = {
    ...trip,
    stopNode: 2,
    stopIndex: 0,
    stopCount: 2,
    isLast: false,
    fallback: false,
    stopsSource: 'route.coachStops',
    stageIndex: 0,
    stageCount: 1,
    slug: 'olhao',
    name: '奥良',
    metres: 500,
    speed: 10,
    paused: false,
    shown: true,
    passed: false,
  };
  a.tick(base);
  assert.deepEqual(events, ['next'], '先播 next（返回未落定 Promise）');
  now += 20_000; // 远超名义时长 5 s
  a.tick({ ...base, metres: 200 });
  assert.deepEqual(events, ['next'], 'Promise 未落定（被暂挂）时不能按名义时长接播 approaching');
  resolveFirst();
  await new Promise((resolve) => setTimeout(resolve, 0));
  now += 1000;
  a.tick({ ...base, metres: 200 });
  assert.deepEqual(events, ['next', 'approaching'], '真实播报结束后才继续');
}

{
  // 行程结束时正在播的到站播报要说完（实机 12:29：finish 13.4 s，路线 10.6 s 就被清空）
  now = 900_000;
  const played = [];
  const silences = [];
  let finishResolve;
  const a = createAnnouncer({
    speak: (kind) => {
      played.push(kind);
      if (kind === 'finish') {
        return new Promise((resolve) => {
          finishResolve = resolve;
        });
      }
      return undefined;
    },
    onSilence: () => silences.push(now),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
    durationOf: () => 13_000,
  });
  const atStop = {
    ...trip,
    stopNode: 3,
    stopIndex: 1,
    stopCount: 2,
    isLast: true,
    passed: true,
    metres: 0,
    speed: 0,
    paused: false,
    shown: true,
  };
  a.tick(atStop);
  assert.deepEqual(played, ['finish'], '到站播 finish');
  now += 10_600;
  a.tick(null);
  assert.deepEqual(silences, [], '行程结束不能掐断正在播的 finish');
  assert.deepEqual(played, ['finish'], '路线清空时不补播别的');
  now += 250;
  a.tick(null);
  assert.deepEqual(silences, [], '路线持续为空也不打断');
  finishResolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  now += 250;
  a.tick(null);
  assert.deepEqual(silences, [], '播完后不再需要停声');

  // 非到站播报（如欢迎语）行程结束仍照旧立刻停声
  now = 910_000;
  const quiet = [];
  const b = createAnnouncer({
    speak: (kind) => {
      quiet.push(kind);
      return new Promise(() => {});
    },
    welcome: true,
    onSilence: () => quiet.push('silence'),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => now,
  });
  b.tick({ ...trip, paused: false, shown: true });
  assert.deepEqual(quiet, ['welcome'], '新单播欢迎语');
  now += 1000;
  b.tick(null);
  assert.deepEqual(quiet, ['welcome', 'silence'], '欢迎语在行程结束时照旧停声');
}

{
  // 共享公式与时长表单点（config.js）：状态机统一使用同一口径
  assert.equal(reachOf(0, 600), 600, '停车时退回设置距离');
  assert.equal(reachOf(10, 600), 250, '低速按 25 秒算，但不低于 250 m');
  assert.equal(reachOf(20, 600), 500, '20 m/s × 25 s = 500 m');
  assert.equal(reachOf(40, 600), 600, '高速由用户设置封顶');
  assert.equal(reachOf(undefined, 800), 800, '无速度信息用设置距离');
  assert.equal(durationOf('next', 'full'), CLIP_MS.next);
  assert.equal(durationOf('next', 'core'), CORE_MS.next);
  assert.equal(durationOf('next', 'name'), BRIEF_MS);
  assert.equal(SETTING_DEFAULTS.approachMetres, 600);
}

{
  // 协作写端（coop.js）：令牌配对，被顶掉的旧 finally 不能抹掉新一条的 until
  const store = new Map();
  const share = createShare({
    set: (key, value) => store.set(key, value),
    remove: (key) => store.delete(key),
    now: () => 1000,
  });
  const first = share.begin(1800, 'next', 'full');
  const w1 = JSON.parse(store.get(UNTIL_KEY));
  assert.equal(w1.v, COOP_PROTO);
  assert.equal(w1.until, 2800);
  assert.equal(w1.kind, 'next');
  assert.equal(w1.form, 'full');

  const second = share.begin(5750, 'arrive', 'full');
  assert.equal(share.end(first, 'next', 'full'), false, '旧令牌不能清零新一条');
  assert.equal(JSON.parse(store.get(UNTIL_KEY)).kind, 'arrive', '新一条的 until 仍在');
  assert.equal(share.end(second, 'arrive', 'full'), true);
  const w3 = JSON.parse(store.get(UNTIL_KEY));
  assert.equal(w3.until, 0, '最新一条收口时清零');
  assert.equal(w3.form, 'full');

  const stale = share.begin(1000, 'next', 'full');
  share.clear();
  assert.equal(store.has(UNTIL_KEY), false, 'clear 撤掉牌子');
  assert.equal(share.end(stale, 'next', 'full'), false, 'clear 后旧令牌的落定不能再写回');
  assert.equal(store.has(UNTIL_KEY), false);
}

{
  // 诊断日志分级：摘要每单都打；完整字段 dump 默认本次启动只打第一单，verbose 时每单都打
  const logs = [];
  const state = {
    route: { nodes: [], coachStops: [2, 3], activeEnd: null },
    schedule: { stages: [] },
    coach: { coachStops: [2, 3] },
    routeStops: [],
  };
  const baseTrip = {
    routeId: 'r1',
    stopCount: 1,
    stageCount: 1,
    stageIndex: 0,
    routeKey: 'k1',
    stopsSource: 'route.coachStops',
    slug: 'olhao',
    name: '奥良',
    metres: 120,
    metresSource: 'game',
    fallback: false,
    stopNode: 0,
  };
  const diag = createTripDiag({ log: (line) => logs.push(line), mapCurrent: () => null, settleMs: 0 });
  diag(state, baseTrip);
  assert.ok(logs.some((line) => line.includes('行程 route=r1')), '每单都有行程摘要');
  assert.ok(logs.some((line) => line.includes('站表字段')), '第一单打完整字段诊断');
  assert.ok(
    logs.some(
      (line) =>
        line.includes('站表值') &&
        line.includes('route.coachStops=[2,3]') &&
        line.includes('coach.coachStops=[2,3]') &&
        line.includes('route.activeEnd=null'),
    ),
    '诊断要打印 coachStops / activeEnd 的实际值',
  );
  logs.length = 0;
  diag(state, { ...baseTrip, routeId: 'r2', routeKey: 'k2' });
  assert.ok(logs.some((line) => line.includes('行程 route=r2')), '后续行程仍有摘要');
  assert.ok(!logs.some((line) => line.includes('站表字段')), '默认不重复打完整诊断，避免日志随行程增长');

  const verboseLogs = [];
  const verboseDiag = createTripDiag({
    log: (line) => verboseLogs.push(line),
    mapCurrent: () => null,
    verbose: true,
    settleMs: 0,
  });
  verboseDiag(state, baseTrip);
  verboseDiag(state, { ...baseTrip, routeId: 'r2', routeKey: 'k2' });
  assert.equal(verboseLogs.filter((line) => line.includes('站表字段')).length, 2, 'verbose 时每单都打完整诊断');

  // 换单交接瞬间的假行程（旧路线 + 新 coach，约 0.3 s）不能消耗掉本次启动唯一一次完整字段 dump
  {
    const settleLogs = [];
    let clock = 1000;
    const settleDiag = createTripDiag({
      log: (line) => settleLogs.push(line),
      mapCurrent: () => null,
      now: () => clock,
    });
    settleDiag(state, { ...baseTrip, routeId: 'r0', routeKey: 'k0', destSlug: 'athens' });
    clock += 270; // 下一 tick 已换成真行程
    settleDiag(state, { ...baseTrip, routeId: 'r1', routeKey: 'k1' });
    assert.ok(!settleLogs.some((line) => line.includes('站表字段')), '假行程 0.3 s 内不该打完整 dump');
    clock += 600; // 真行程稳定超过 settleMs
    settleDiag(state, { ...baseTrip, routeId: 'r1', routeKey: 'k1' });
    assert.ok(settleLogs.some((line) => line.includes('站表字段')), '真行程稳定后补打完整 dump');
    assert.equal(settleLogs.filter((line) => line.includes('站表字段')).length, 1, '完整 dump 只打一次');
  }

  const endLogs = [];
  const endDiag = createTripDiag({ log: (line) => endLogs.push(line), mapCurrent: () => null, settleMs: 0 });
  endDiag(state, baseTrip);
  endLogs.length = 0;
  endDiag(state, null);
  assert.deepEqual(endLogs, ['行程结束'], '行程结束时收口');
}

{
  // 音频覆盖：坐标表里的每个城市都必须有站名音频；文件名必须进入资源白名单
  const stationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../audio/stations');
  const files = readdirSync(stationsDir)
    .filter((name) => name.endsWith('.ogg'))
    .map((name) => name.slice(0, -4));
  const fileSet = new Set(files);
  const missing = CITIES.map(([slug]) => slug).filter((slug) => !fileSet.has(slug));
  assert.deepEqual(missing, [], `坐标表城市缺少站名音频：${missing.join(', ')}`);
  const unsafe = files.filter((slug) => !/^[a-z0-9_-]+$/.test(slug));
  assert.deepEqual(unsafe, [], '站名音频文件名不得含白名单之外的字符');
}

{
  // 播报日志审查修复：失败留痕 / 丢弃留痕 / 让路字段不误导 / 放弃原因具体化 / 超时提示只打一次
  let t = 100_000;
  const logs = [];
  const plays = [];
  const a = createAnnouncer({
    speak: (kind) => {
      plays.push(kind);
      return Promise.resolve(false); // 模拟播放层提前返回（片段缺失 / 播放失败）
    },
    shouldYield: () => ({ yield: false, reason: 'baibu-clear' }),
    now: () => t,
    log: (line) => logs.push(line),
  });
  a.tick(trip);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(plays, ['next']);
  assert.ok(
    logs.some(
      (line) => line.includes('播报失败 next') && line.includes('站=olhao(奥良)') && line.includes('播放层提前返回'),
    ),
    '播放层返回 false 时要留一行带类型与站名的失败日志',
  );
  assert.ok(
    logs.some((line) => line.includes('播报 next') && line.includes('等=0.0s') && line.includes('让路=baibu-clear')),
    '播报行要带排队时长与让路状态',
  );

  t += 20000;
  a.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 20 });
  assert.ok(
    logs.some((line) => line.includes('播报 finish') && line.includes('让路=否(finish-first)')),
    '到站优先要让路字段明确写「否」',
  );
  assert.ok(logs.some((line) => line.includes('到站优先 · 不让路（finish-first）')), '到站优先不能打成「让路：finish-first」');
  assert.ok(!logs.some((line) => line.includes('让路：finish-first')), '不再出现把不让路写成让路的旧日志');

  // 静音丢弃排队中的播报要留痕，并写明原因
  const bLogs = [];
  t += 1000;
  const b = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: true, reason: 'baibu-voice' }),
    now: () => t,
    log: (line) => bLogs.push(line),
  });
  b.tick(trip);
  b.tick({ ...trip, shown: false });
  assert.ok(
    bLogs.some((line) => line.includes('播报丢弃') && line.includes('原因=静音') && line.includes('next@olhao')),
    '被静音丢掉的排队播报要留一行',
  );
  t += 1000;
  b.tick(trip);
  b.tick(null);
  assert.ok(bLogs.some((line) => line.includes('行程结束')), '路线清空要在日志里留锚点');

  // 过站放弃要写明是换站还是过站
  const cLogs = [];
  t += 1000;
  const c = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: true, reason: 'baibu-voice' }),
    now: () => t,
    log: (line) => cLogs.push(line),
  });
  c.tick(trip);
  t += 250;
  c.tick({ ...trip, stopNode: 3, stopIndex: 1, isLast: true, metres: 2000 });
  assert.ok(
    cLogs.some((line) => line.includes('播报放弃 next') && line.includes('原因=已换站') && line.includes('站=olhao(奥良)')),
    '放弃行要带站名与具体原因',
  );

  // 排队超时提示不依赖某一帧恰好落在 250ms 窗口里，且每条只打一次
  const dLogs = [];
  let dNow = 200_000;
  const d = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: true, reason: 'baibu-turn' }),
    now: () => dNow,
    log: (line) => dLogs.push(line),
  });
  d.tick(trip);
  dNow += 13000;
  d.tick(trip);
  assert.equal(dLogs.filter((line) => line.includes('排队 ')).length, 1, '越过等待上限后要补打一行排队提示');
  dNow += 250;
  d.tick(trip);
  assert.equal(dLogs.filter((line) => line.includes('排队 ')).length, 1, '同一条排队只打一次');
}

{
  // 普通让路的进出只由 main.js 的「让路开始 / 让路结束」记录，状态机不再重复打「让路：原因」
  const logs = [];
  let t = 300_000;
  const a = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: true, reason: 'baibu-turn' }),
    now: () => t,
    log: (line) => logs.push(line),
  });
  a.tick(trip);
  assert.ok(!logs.some((line) => line.includes('让路：')), '普通让路不再打重复行');
  assert.equal(a.view.yield, 'baibu-turn', '界面用的让路原因照常记录');
  t += 9000;
  a.tick(trip);
  assert.ok(logs.some((line) => line.includes('让路超时：不再等，直接播')), '超时播出的语义行保留');
  assert.ok(
    logs.some((line) => line.includes('播报 next') && line.includes('让路=超时(baibu-turn)')),
    '播报行仍写明超时原因',
  );
}

// ---------- 1.8.14：播报日志审查（实机 12-24 12:06 / 12:16 / 12:26 / 12:29） ----------

// 到站判定与排队有效期统一为 80 m：停在 71 m 的 arrive 不能刚入队就被丢掉
{
  let t = 1_500_000;
  const events = [];
  const logs = [];
  const a = createAnnouncer({
    speak: (kind, name) => events.push({ kind, slug: name.slug }),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => t,
    log: (line) => logs.push(line),
  });
  a.tick({ ...trip, metres: 5000, speed: 20 });
  t += 2000;
  a.tick({ ...trip, metres: 300, speed: 15 });
  t += 3000;
  a.tick({ ...trip, metres: 71, speed: 0 });
  assert.deepEqual(
    events.map((e) => e.kind),
    ['next', 'approaching', 'arrive'],
    '停在距站 71 m 也要播 arrive',
  );
  assert.ok(!logs.some((line) => line.includes('播报放弃 arrive')), '71 m 的 arrive 不能被当成过期丢掉');

  // 排队期间真的离开站点（距站变远）才放弃，原因写明当前距离而不是「已过站或已进站」
  let t2 = 1_520_000;
  const dropLogs = [];
  const b = createAnnouncer({
    speak: () => {},
    shouldYield: () => ({ yield: true, reason: 'baibu-arrive' }),
    now: () => t2,
    log: (line) => dropLogs.push(line),
  });
  b.tick({ ...trip, metres: 71, speed: 0 });
  assert.ok(!dropLogs.some((line) => line.includes('播报放弃 arrive')), '刚进站先等百步说完，不放弃');
  t2 += 250;
  b.tick({ ...trip, metres: 300, speed: 5 });
  assert.ok(
    dropLogs.some((line) => line.includes('播报放弃 arrive') && line.includes('原因=距站变远（300m）')),
    '离站放弃要写清距站变远与当前距离',
  );
  assert.ok(!dropLogs.some((line) => line.includes('已过站或已进站')), '不再用笼统的过站原因');
}

// 段信息晚到（0/0 → 1/5）后同一站 next 不能重播（实机 12-24 12:06:19 / 12:06:25）
{
  let t = 1_550_000;
  const stage = (slug, name) => ({ target: `bus_stop.city.${slug}`, targetName: name });
  const route = {
    id: '',
    nodes: [{ position: [0, 0] }, { position: [1000, 0] }, { position: [2000, 0] }, { position: [3000, 0] }, { position: [4000, 0] }],
    paths: [],
    distances: [190000, 150000, 100000, 50000, 0],
    coachStops: [1, 2, 3, 4],
  };
  const baseState = {
    telemetry: { paused: false, speed: 10, x: 0, z: 0 },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage: -1, stageCount: 0, coachStops: [1, 2, 3, 4] },
    schedule: null,
  };
  const stages = [stage('tallinn', '塔林'), stage('parnu', '派尔努'), stage('valmiera', '瓦尔米耶拉'), stage('panevezys', '帕涅韦日斯'), stage('kaunas', '考纳斯')];
  const unknown = {
    ...readTrip(baseState),
    slug: 'tallinn',
    name: '塔林',
    destSlug: 'kaunas',
    destName: '考纳斯',
  };
  assert.equal(unknown.stageIndex, -1);
  assert.equal(unknown.stopCount, 4);
  const events = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => t,
    durationOf: () => 0,
    minGapMs: 0,
    welcome: true,
  });
  a.tick(unknown);
  t += 250;
  a.tick(unknown);
  assert.deepEqual(events, ['welcome', 'next'], '段未知时先播欢迎语与首站 next');
  t += 250;
  const refined = readTrip({
    ...baseState,
    coach: { currentStage: 0, stageCount: 5, coachStops: [1, 2, 3, 4] },
    schedule: { stages },
  });
  assert.equal(refined.stageIndex, 0);
  assert.notEqual(refined.stopKey, unknown.stopKey, '段信息补全后 stopKey 会变');
  a.tick(refined);
  assert.deepEqual(events, ['welcome', 'next'], '段信息补全不能把同一站的 next 再播一遍');
}

// 欢迎语带途经站实际可说 30 秒以上：等到它说完才播的 next 不算「排队未播」卡住
{
  let t = 1_600_000;
  const events = [];
  const logs = [];
  const a = createAnnouncer({
    speak: (kind) => events.push(kind),
    shouldYield: () => ({ yield: false, reason: 'clear' }),
    now: () => t,
    durationOf: (kind) => (kind === 'welcome' ? 32_000 : 1800),
    log: (line) => logs.push(line),
    welcome: true,
  });
  const multi = {
    ...trip,
    slug: 'tallinn',
    name: '塔林',
    destSlug: 'kaunas',
    destName: '考纳斯',
    stopNode: 1,
    stopIndex: 0,
    stopCount: 4,
    isLast: false,
    stageIndex: 0,
    stageCount: 5,
    stageTarget: 'bus_stop.city.tallinn',
  };
  a.tick({ ...multi, metres: 9551 });
  t += 1000;
  a.tick({ ...multi, metres: 9550 });
  assert.deepEqual(events, ['welcome'], '欢迎语播放期间 next 先等着');
  t += 32_000;
  a.tick({ ...multi, metres: 9500 });
  assert.deepEqual(events, ['welcome', 'next'], '欢迎语说完后照常补播 next');
  assert.ok(!logs.some((line) => line.includes('排队 ')), '等上一条欢迎语说完不算排队卡住，不误报');
}

// 路线重排瞬间 routeShown 滞后：同一段沿用上一帧轨迹距离，不退回 map 估算
{
  let clock = 0;
  const routeA = {
    id: '',
    nodes: [{ position: [0, 0] }, { position: [1000, 0] }, { position: [3000, 0] }],
    paths: [],
    distances: [57000, 38000, 0],
    coachStops: [1, 2],
  };
  const shown = { route: routeA, spans: [[[0, 0], [1000, 0], [3000, 0]]] };
  const map = { routeShown: shown, data: { scale: 19 } };
  const real = createRealDistance({ getMap: () => map, now: () => clock });
  const drive = (route, target = 'bus_stop.city.olhao') => ({
    telemetry: { paused: false, navigationDistance: 57000, navigationTime: 60, x: 500, z: 0 },
    gameShown: true,
    route,
    routeNext: 0,
    coach: { currentStage: 0, stageCount: 1, coachStops: route.coachStops },
    schedule: { stages: [{ target, targetName: '奥良' }] },
  });
  const first = readTrip(drive(routeA), real);
  assert.equal(first.metres, 500);
  assert.equal(first.metresSource, 'track');

  const routeB = {
    ...routeA,
    nodes: [{ position: [0, 0] }, { position: [1200, 0] }, { position: [3000, 0] }],
  };
  clock += 300;
  const mid = readTrip(drive(routeB), real);
  assert.equal(mid.metresSource, 'track', '重排滞后期间沿用轨迹距离');
  assert.equal(mid.metres, 500, '不能瞬间掉成 map 估算的 200 m');

  map.routeShown = { route: routeB, spans: [[[0, 0], [1200, 0], [3000, 0]]] };
  const fresh = readTrip(drive(routeB), real);
  assert.equal(fresh.metresSource, 'track');
  assert.equal(fresh.metres, 700, '新路线折线追上后按新几何计算');

  // 换成别的目标站（换段）不沿用旧目标的轨迹距离
  map.routeShown = shown;
  clock += 300;
  const legChanged = readTrip(drive(routeB, 'bus_stop.city.parnu'), real);
  assert.equal(legChanged.metresSource, 'map', '换段不能沿用上一段的轨迹距离');

  // 同一段里折线一直没回来，超过 1.5 秒也要回落 map 比例
  clock += 300;
  readTrip(drive(routeB), real);
  clock += 2000;
  const expired = readTrip(drive(routeB), real);
  assert.equal(expired.metresSource, 'map', '沿用超过 1.5 秒必须回落');
}
