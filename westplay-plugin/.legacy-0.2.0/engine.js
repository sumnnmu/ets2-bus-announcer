// @ts-check
/**
 * 播报引擎。只做普通话，一套片段：
 *
 *   audio/parts/<kind>.before.ogg  +  audio/stations/<slug>.ogg  +  audio/parts/<kind>.after.ogg
 *   kind ∈ welcome | next | approaching | terminal_soon | finish
 *
 * 距离全部来自游戏自己算的数：
 *   到下一站 = distances[routeNext] - distances[下一站的节点]
 *   distances[i] 是节点 i 到终点剩余的距离（米），所以不用再乘 local.scale，
 *   也不需要那 416 条坐标和"学到的站位"。
 *
 * 站名：WestPlay 的 route 只给节点序号，不给站名。这里按 1) coach/schedule 里的
 * 站表 → 2) 末站取 job.destinationCity 的顺序找，找不到就只播前后片段并记日志，
 * 绝不猜。
 */

/** SCS 的城市 token 与文件名同一套规则：去变音符号、小写、非字母数字转下划线。 */
export function slugify(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * 从 SCS 站 ID 取文件名用的 slug：
 *   bus_stop.city.olhao      → olhao
 *   bus_stop.city.a_coruna   → a_coruna
 * 站 ID 本身就是 token，不需要再做 slugify（否则会把 a_coruna 变成 a_coruna 之外的形状）。
 * @param {unknown} token
 */
export function tokenSlug(token) {
  const text = String(token ?? '').trim().toLowerCase();
  if (!text) return '';
  const parts = text.replace(/^bus_stop\./, '').split('.').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

/**
 * 当前这一段班次。实机数据（2026-12-13 日志）：
 *   coach    = { currentStage, stageArrival, stageCount }
 *   stages[i]= { source, sourceName, target, targetName, distance, travelled, due, stageTime }
 * target 是 bus_stop.city.<slug>，targetName 是游戏本地化的中文站名。
 * @param {import('./adapter.js').LiveState | null} state
 */
export function stageOf(state) {
  const coach = state?.coach;
  const stages = state?.schedule?.stages;
  if (!coach || !Array.isArray(stages) || stages.length === 0) return null;
  const index = Number.isFinite(coach.currentStage) ? coach.currentStage : 0;
  const stage = stages[index];
  if (!stage || typeof stage !== 'object') return null;
  const text = (value) => (typeof value === 'string' ? value : '');
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    index,
    count: Number.isFinite(coach.stageCount) ? coach.stageCount : stages.length,
    targetToken: text(stage.target),
    targetName: text(stage.targetName),
    sourceName: text(stage.sourceName),
    distanceKm: num(stage.distance),
    travelledKm: num(stage.travelled),
    due: num(stage.due),
    stageTime: num(stage.stageTime),
  };
}

/** @typedef {'welcome'|'next'|'approaching'|'terminal_soon'|'finish'} ClipKind */

/**
 * 从实时状态里取出"现在这一腿"的信息。取不到就返回 null（不在客运任务里）。
 * @param {import('./adapter.js').LiveState | null} state
 */
export function readTrip(state) {
  if (!state) return null;
  const route = state.route;
  const telemetry = state.telemetry;
  if (!route || !Array.isArray(route.distances) || route.distances.length === 0) return null;
  if (!telemetry || telemetry.paused) return null;

  const next = Number.isFinite(state.routeNext) ? state.routeNext : 0;
  if (next < 0 || next >= route.distances.length) return null;

  const coach = state.coach;
  /** @type {number[]} */
  let stops = [];
  if (Array.isArray(coach?.coachStops) && coach.coachStops.length > 0) stops = coach.coachStops;
  else if (Array.isArray(route.coachStops) && route.coachStops.length > 0) stops = route.coachStops;
  else if (Array.isArray(state.routeStops) && state.routeStops.length > 0) stops = state.routeStops;
  else if (Number.isFinite(route.activeEnd)) stops = [route.activeEnd];
  else if (Number.isFinite(coach?.activeEnd)) stops = [coach.activeEnd];

  // 兜底：宿主没给站表时，把路线末端当成唯一一站。
  // 这样至少还能报"即将到达终点站"，而不是整趟完全静默。
  let fallback = false;
  if (stops.length === 0) {
    if (!state.job && !state.coach) return null;
    stops = [route.distances.length - 1];
    fallback = true;
  }

  const target = stops.find((index) => index >= next);
  if (target === undefined) return null;

  const from = route.distances[next];
  const to = route.distances[target];
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;

  return {
    next,
    target,
    index: stops.indexOf(target),
    total: stops.length,
    metres: Math.max(0, from - to),
    isLast: target === stops[stops.length - 1],
    stops,
    fallback,
  };
}

/**
 * 站名候选：按可靠性排序，调用方逐个试文件，第一个存在的就用。
 *
 * 三条来源：
 *   1. coach / schedule 里的站表（有 name 就直接用）
 *   2. 末站用 job.destinationCity（WestPlay 给的是显示名，不是 token）
 *   3. 目标节点的坐标 → 附近最近的城市（api.places.nearby）
 *
 * 第 3 条最关键：它不依赖任何站表，每个节点都有坐标，所以任何一站都能猜到名字。
 *
 * @param {import('./adapter.js').LiveState | null} state
 * @param {ReturnType<typeof readTrip>} trip
 * @param {import('./adapter.js').CoachApi} api
 * @returns {{candidates: string[], note: string}}
 */
export function stationCandidates(state, trip, api) {
  if (!state || !trip) return { candidates: [], note: 'none' };
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const notes = [];

  // 0) 最可靠：当前段的站 ID（bus_stop.city.olhao → olhao），实机已验证存在同名音频
  const stage = stageOf(state);
  const fromToken = tokenSlug(stage?.targetToken);
  if (fromToken) {
    out.push(fromToken);
    notes.push(`stage=${stage?.targetToken}`);
  }

  const stageIndex = Number.isFinite(state.coach?.currentStage) ? state.coach.currentStage : -1;
  const tables = [state.coach?.stops, state.schedule?.stops, state.schedule?.stages?.[stageIndex]?.stops];
  for (const table of tables) {
    if (!Array.isArray(table)) continue;
    const entry = table[trip.index] ?? (trip.isLast ? table[table.length - 1] : null);
    const name = entry?.name ?? entry?.city ?? entry?.label;
    if (typeof name === 'string' && name.trim()) {
      out.push(slugify(name));
      notes.push(`table=${name}`);
    }
  }

  const destination = state.job?.destinationCity;
  if (trip.isLast && typeof destination === 'string' && destination.trim()) {
    out.push(slugify(destination));
    notes.push(`job=${destination}`);
  }

  try {
    const node = state.route?.nodes?.[trip.target];
    const position = node?.position;
    if (Array.isArray(position) && position.length >= 2) {
      const point = api.toLngLat(position[0], position[1]);
      const places = api.nearby(point, 3000);
      if (Array.isArray(places) && places.length > 0) {
        const city = places.find(
          (place) => place && (place.kind === 'city' || !place.kind) && (place.localized || place.name),
        );
        if (city) {
          out.push(slugify(city.localized || city.name));
          notes.push(`nearby=${city.localized || city.name}`);
        }
      }
      notes.push(`places=${Array.isArray(places) ? places.length : 'n/a'}`);
    }
  } catch (error) {
    notes.push(`nearby=>${error instanceof Error ? error.message : String(error)}`);
  }

  return { candidates: [...new Set(out.filter(Boolean))], note: notes.join(' ') || 'none' };
}

/**
 * @param {import('./adapter.js').CoachApi} api
 * @param {ReturnType<import('./player.js').createPlayer>} player
 * @param {{enabled?: boolean, onUpdate?: (view: any) => void}} [options]
 */
export function createEngine(api, player, options = {}) {
  let enabled = options.enabled ?? true;
  let lastTarget = /** @type {number | null} */ (null);
  let lastJobKey = '';
  let announced = new Set();
  let lastAnnounceAt = 0;
  let diagnosed = false;
  let saidFallback = false;
  /** @type {any} */
  let view = { active: false, metres: null, index: null, total: null, isLast: false, last: '', slug: null, name: '', leg: '' };

  /** @param {number} ms */
  const canSpeak = (ms) => Date.now() - lastAnnounceAt >= ms;

  /** @param {ClipKind} kind @param {string | null} slug */
  function sequenceFor(kind, slug) {
    const parts = [`audio/parts/${kind}.before.ogg`];
    if (slug) parts.push(`audio/stations/${slug}.ogg`);
    parts.push(`audio/parts/${kind}.after.ogg`);
    return parts;
  }

  /** @param {ClipKind} kind @param {string[]} candidates @param {string} [note] */
  async function announce(kind, candidates, note = '') {
    lastAnnounceAt = Date.now();
    // 逐个试，用第一个真的有音频文件的候选；都没有就只播前后片段。
    let slug = null;
    for (const candidate of candidates) {
      if (await player.has(`audio/stations/${candidate}.ogg`)) {
        slug = candidate;
        break;
      }
    }
    const stage = stageOf(api.live());
    const name = stage?.targetName || view.name || '';
    view = { ...view, last: kind, slug, name };
    api.log(
      `播报 ${kind} · 站=${slug ?? '(无站名)'}${name ? `(${name})` : ''} · 候选=[${candidates.join(',')}] ${note} · 距=${Math.round(view.metres ?? 0)}m ${view.index !== null ? `第${view.index + 1}/${view.total}站` : ''}`,
    );
    options.onUpdate?.(view);
    await player.playSequence(sequenceFor(kind, slug));
  }

  /** 一次性的形状诊断：让日志告诉我 coach / schedule / job 到底给了什么。 */
  function diagnose(state) {
    if (diagnosed) return;
    diagnosed = true;
    const coach = state.coach;
    const schedule = state.schedule;
    api.log(`诊断 stateKeys=${Object.keys(state).join(',')}`);
    api.log(`诊断 coach=${JSON.stringify(coach ?? null).slice(0, 600)}`);
    api.log(`诊断 scheduleStages=${Array.isArray(schedule?.stages) ? schedule.stages.length : 'n/a'} 首段=${JSON.stringify(schedule?.stages?.[0] ?? null).slice(0, 400)}`);
    api.log(`诊断 job=${JSON.stringify(state.job ?? null).slice(0, 400)}`);
    api.log(`诊断 routeStops=${JSON.stringify(state.routeStops ?? null).slice(0, 200)} routeNext=${state.routeNext}`);
    api.log(`诊断 nodes=${Array.isArray(state.route?.nodes) ? state.route.nodes.length : 'n/a'} distances=${Array.isArray(state.route?.distances) ? state.route.distances.length : 'n/a'} 首节点=${JSON.stringify(state.route?.nodes?.[0] ?? null).slice(0, 120)}`);
    api.log(`诊断 placesNearby=${typeof api.nearby === 'function'} toLngLat=${typeof api.toLngLat === 'function'}`);
  }

  /** 250 ms 一次；只在数值真的跨过阈值时动作。 */
  function tick() {
    const state = api.live();
    const trip = readTrip(state);

    if (!trip) {
      if (view.active) {
        view = { active: false, metres: null, index: null, total: null, isLast: false, last: '', slug: null, name: '', leg: '' };
        options.onUpdate?.(view);
      }
      lastTarget = null;
      return;
    }

    // 只要读出一次行程就打诊断，不再依赖 coach 字段存在
    if (!diagnosed) diagnose(state);

    if (trip.fallback && !saidFallback) {
      saidFallback = true;
      api.log('宿主没有给站表（routeStops / coachStops 都为空），退化为只报终点站');
    }

    const station = stationCandidates(state, trip, api);
    const jobKey = `${state?.route?.id ?? ''}|${trip.total}|${state?.coach?.stageCount ?? ''}`;
    if (jobKey !== lastJobKey) {
      lastJobKey = jobKey;
      announced = new Set();
    }

    const stageNow = stageOf(state);
    view = {
      active: true,
      metres: trip.metres,
      index: trip.index,
      total: trip.total,
      isLast: trip.isLast,
      last: view.last,
      slug: station.candidates[0] ?? null,
      name: stageNow?.targetName ?? '',
      leg: stageNow ? `${stageNow.index + 1}/${stageNow.count}` : '',
    };

    if (!enabled) {
      lastTarget = trip.target;
      options.onUpdate?.(view);
      return;
    }

    const key = (/** @type {ClipKind} */ kind) => `${trip.target}:${kind}`;

    // 换站：目标节点变了 → 报"下一站"，末站报"即将到达终点站"。
    if (trip.target !== lastTarget) {
      lastTarget = trip.target;
      const kind = trip.isLast ? 'terminal_soon' : 'next';
      if (!announced.has(key(kind)) && canSpeak(1200)) {
        announced.add(key(kind));
        void announce(kind, station.candidates, station.note);
        options.onUpdate?.(view);
        return;
      }
    }

    // 接近：600 m 内报一次。
    if (!trip.isLast && trip.metres <= 600 && !announced.has(key('approaching')) && canSpeak(2500)) {
      announced.add(key('approaching'));
      void announce('approaching', station.candidates, station.note);
      options.onUpdate?.(view);
      return;
    }

    // 到站：末站进 40 m，或目标已经被走过。
    const passed = trip.next > trip.target;
    if ((trip.isLast && trip.metres <= 40 && !announced.has(key('finish'))) || passed) {
      if (!announced.has(key('finish')) && canSpeak(1500)) {
        announced.add(key('finish'));
        void announce('finish', station.candidates, station.note);
        options.onUpdate?.(view);
        return;
      }
    }

    options.onUpdate?.(view);
  }

  let stopTick = () => {};
  return {
    start() {
      stopTick = api.interval(tick, 250);
      tick();
    },
    stop() {
      stopTick();
      player.stop();
    },
    /** @param {boolean} value */
    setEnabled(value) {
      enabled = value;
      if (!value) player.stop();
    },
    get enabled() {
      return enabled;
    },
    /** 手动播一段（试听用）。 */
    /** @param {ClipKind} kind @param {string[]} candidates */
    async test(kind, candidates) {
      await announce(kind, candidates);
    },
    get view() {
      return view;
    },
  };
}
