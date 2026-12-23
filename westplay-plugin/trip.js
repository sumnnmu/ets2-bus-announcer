// @ts-check
/**
 * 纯数据层：把 state.live 变成"这一腿"。
 *
 * 两条距离：
 *   游戏米数 = distances[routeNext] − distances[下一站节点]（节点到终点的剩余米数，已含地图比例）
 *   真实米数 = 地图几何沿路线到下一站的长度（realdistance.js 注入；拿不到时退回游戏米数）
 * 对外 `metres` 是真实米数，界面/剩余时间/到站提前量都按它走；
 * 原始游戏米数留在 `gameMetres`，日志里用 `metresSource` 标出来源。
 *
 * 站名只认 schedule.stages[currentStage]：
 *   target = 'bus_stop.city.olhao' → slug 'olhao'（与音频文件同名）
 *   targetName = '奥良'（界面显示）
 * 拿不到就返回空 slug、界面显示"第 N 站"，绝不猜。
 */

/**
 * SCS 城市 token 与文件名同一套规则：去变音符号、小写、非字母数字转下划线。
 * @param {unknown} name
 */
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
 *   bus_stop.city.olhao     → olhao
 *   bus_stop.city.a_coruna  → a_coruna
 * 站 ID 本身就是 token，不再 slugify（否则会改掉 a_coruna 的形状）。
 * @param {unknown} token
 */
export function tokenSlug(token) {
  const text = String(token ?? '').trim().toLowerCase();
  if (!text) return '';
  const parts = text.replace(/^bus_stop\./, '').split('.').filter(Boolean);
  const last = parts.length > 0 ? parts[parts.length - 1] : '';
  // 白名单：只接受音频文件名允许的字符（现有 398 个站名文件全部是 [a-z0-9_]+，兼容连字符）。
  // 异常 token 里的 / .. ? # 一律拒绝返回空串，不让它进入资源 URL 路径。
  return /^[a-z0-9_-]+$/.test(last) ? last : '';
}

/** @param {unknown} value */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 节点坐标 → 目的地方位键（约 20 m 精度）。
 * 中途绕去加油站等导致重新规划路线时终点节点不变；取整吸收浮点/端点微差。
 * @param {unknown} position
 */
function placeKey(position) {
  if (!Array.isArray(position) || position.length < 2) return '';
  const x = Number(position[0]);
  const z = Number(position.length >= 3 ? position[2] : position[1]);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return '';
  return `${Math.round(x / 20)}:${Math.round(z / 20)}`;
}

/**
 * 目标站身份：跨"中途重新规划路线"稳定。
 * 不能含 stopNode（路线重算后节点编号全变）和 slug/name（兜底站名可能晚一帧才填），
 * 只用 段号 + 本段目标 + 该站后面还剩几站（重算后已走过的站被裁掉时也稳定）。
 * @param {any} trip
 */
export function stopKeyOf(trip) {
  const stage = finite(trip?.stageIndex) ?? -1;
  const target = text(trip?.stageTarget);
  const count = finite(trip?.stopCount) ?? 1;
  const index = finite(trip?.stopIndex) ?? 0;
  const after = Math.max(0, count - 1 - index);
  return `${stage}|${target}|${after}`;
}

/**
 * 这一腿/这一单的键：中途重新规划路线不变，换段或换单才变。
 * 与 routeKeyOf 不同——后者是几何路线指纹，绕路重算就会变。
 * @param {any} trip
 */
export function legKeyOf(trip) {
  const routeId = text(trip?.routeId);
  const stage = finite(trip?.stageIndex) ?? -1;
  const count = finite(trip?.stageCount) ?? 0;
  const target = text(trip?.stageTarget);
  const end = text(trip?.endKey);
  return `${routeId}|${stage}|${count}|${target}|${end}`;
}

/**
 * 当前班次。实机结构：
 *   coach    = { currentStage, stageArrival, stageCount }
 *   stages[i]= { source, sourceName, target, targetName, distance, travelled, due, stageTime }
 * @param {any} state
 */
export function stageOf(state) {
  const coach = state?.coach;
  const stages = state?.schedule?.stages;
  if (!coach || !Array.isArray(stages) || stages.length === 0) return null;
  const index = finite(coach.currentStage) ?? 0;
  const stage = stages[index];
  if (!stage || typeof stage !== 'object') return null;
  return {
    index,
    count: finite(coach.stageCount) ?? stages.length,
    targetToken: text(stage.target),
    targetName: text(stage.targetName),
    sourceToken: text(stage.source),
    sourceName: text(stage.sourceName),
    distanceKm: finite(stage.distance),
    travelledKm: finite(stage.travelled),
    due: finite(stage.due),
    stageTime: finite(stage.stageTime),
  };
}

/**
 * 站表来源，按可靠性排序。返回的 fallback=true 表示宿主没给站表，
 * 这里把路线末端当成唯一一站（至少还能报终点）。
 *
 * 不用 `state.routeStops`：实机（12-18 12:45-12:57）它是导航途经点（加油站、路线起点节点 0），
 * 不是客运站。用它会把加油站当终点提前播报，或在加油站重算路线后把节点 0 当到站（距 0 m）。
 * 节点 0 是路线起点（就是算路时的当前位置），不可能是"下一站"。
 * @param {any} state
 * @returns {{stops: number[], source: string, fallback: boolean}}
 */
export function resolveStops(state) {
  const route = state?.route;
  if (!route) return { stops: [], source: 'none', fallback: false };

  /** @type {Array<[string, unknown]>} */
  const tables = [
    ['route.coachStops', route.coachStops],
    ['coach.coachStops', state.coach?.coachStops],
  ];
  for (const [source, table] of tables) {
    if (!Array.isArray(table) || table.length === 0) continue;
    const stops = table
      .filter((value) => Number.isInteger(value) && value > 0)
      .sort((a, b) => a - b);
    if (stops.length > 0) return { stops, source, fallback: false };
  }

  const activeEnd = finite(route.activeEnd) ?? finite(state.coach?.activeEnd);
  if (activeEnd !== null && activeEnd > 0) return { stops: [activeEnd], source: 'activeEnd', fallback: true };

  const count = Array.isArray(route.distances) ? route.distances.length : 0;
  if (count > 0) return { stops: [count - 1], source: 'route.end', fallback: true };
  return { stops: [], source: 'none', fallback: false };
}

/**
 * 站名。返回第一个可用的 slug 与显示名。
 * @param {any} state
 * @param {{isLast: boolean}} trip
 */
export function describeName(state, trip) {
  const stage = stageOf(state);
  const slug = tokenSlug(stage?.targetToken);
  if (slug) {
    return { slug, name: stage?.targetName || slug, source: 'stage', stageTarget: stage?.targetToken || '' };
  }

  const name = stage?.targetName || '';
  const fromName = slugify(name);
  if (fromName) return { slug: fromName, name, source: 'stageName', stageTarget: '' };

  if (trip.isLast) {
    const destination = text(state?.job?.destinationCity);
    const fromJob = slugify(destination);
    if (fromJob) return { slug: fromJob, name: destination, source: 'job', stageTarget: '' };
  }

  return { slug: '', name: '', source: 'none', stageTarget: '' };
}

/**
 * 整条线路的最终目的地（欢迎语「本车开往 X」用）。
 * 有 schedule.stages 时取最后一段的终点；没有 stages（宿主只在 coach 里给 stageCount、
 * 路线是整条线路）时返回空，交给 places.js 按路线末端节点坐标兜底。
 * @param {any} state
 */
export function describeDestination(state) {
  const stages = state?.schedule?.stages;
  if (!Array.isArray(stages) || stages.length === 0) return { slug: '', name: '', source: 'none' };
  const last = stages[stages.length - 1];
  const slug = tokenSlug(last?.target);
  const name = text(last?.targetName);
  if (slug) return { slug, name: name || slug, source: 'stage' };
  if (name) {
    const fromName = slugify(name);
    if (fromName) return { slug: fromName, name, source: 'stageName' };
  }
  return { slug: '', name: '', source: 'none' };
}

/**
 * 途经站（欢迎语「途经 A、B」用）：整条线路终点之前、当前段及之后的中间站。
 * 有 schedule.stages 时取 stages[currentStage .. 末段-1] 的 target；
 * 没有 stages 时先给出路线 coachStops 里的中间节点，等 places.js 用坐标查名。
 * @param {any} state
 * @param {{slug: string}} destination
 * @returns {{slug: string, name: string, stopNode: number | null, source: string}[]}
 */
export function describeVia(state, destination) {
  const stages = state?.schedule?.stages;
  if (!Array.isArray(stages) || stages.length === 0) return [];
  const stage = stageOf(state);
  const start = stage && stage.index >= 0 ? stage.index : 0;
  /** @type {{slug: string, name: string, stopNode: number | null, source: string}[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (let i = Math.max(0, start); i < stages.length - 1; i += 1) {
    const item = stages[i];
    const name = text(item?.targetName);
    const slug = tokenSlug(item?.target) || slugify(name);
    if (!slug || seen.has(slug) || slug === destination.slug) continue;
    seen.add(slug);
    out.push({ slug, name: name || slug, stopNode: null, source: 'stage' });
  }
  return out;
}

/**
 * 路线指纹：区分同一订单里的不同腿（每段换路线时节点数/首尾节点会变）。
 * 宿主换段时先推进 stage、晚几百毫秒才换 route，靠它认出"还是旧路线"。
 * @param {any} route
 */
export function routeKeyOf(route) {
  const nodes = Array.isArray(route?.nodes) ? route.nodes : [];
  const first = Array.isArray(nodes[0]?.position) ? nodes[0].position.slice(0, 3).join(',') : '';
  const last = Array.isArray(nodes[nodes.length - 1]?.position)
    ? nodes[nodes.length - 1].position.slice(0, 3).join(',')
    : '';
  const count = Array.isArray(route?.distances) ? route.distances.length : 0;
  return `${text(route?.id)}|${nodes.length}|${count}|${first}|${last}`;
}

/**
 * 这一腿。不在客运任务里返回 null；暂停时仍返回 trip（paused=true），
 * 让界面能区分"没接单"和"游戏暂停"。
 * @param {any} state
 * @param {{metres?: (state: any, info: {next: number, stop: number, gameMetres: number, passed: boolean}) => number | null, source?: () => string} | null} [real]
 */
export function readTrip(state, real) {
  const route = state?.route;
  const telemetry = state?.telemetry;
  if (!route || !Array.isArray(route.distances) || route.distances.length === 0) return null;
  if (!Array.isArray(route.nodes) || route.nodes.length === 0) return null;

  const coachStops = Array.isArray(route.coachStops) ? route.coachStops : [];
  const stages = state?.schedule?.stages;
  const coach = state?.coach;
  const coachish =
    coachStops.length > 0 ||
    (Array.isArray(coach?.coachStops) && coach.coachStops.length > 0) ||
    // 不把空对象 coach:{} 当客运标记（货运单若恒带空对象会被误判成直达客运单），
    // 要求至少有一个实际字段：currentStage / stageCount / activeEnd。
    (!!coach &&
      typeof coach === 'object' &&
      (finite(coach.currentStage) !== null || finite(coach.stageCount) !== null || finite(coach.activeEnd) !== null)) ||
    (Array.isArray(stages) && stages.length > 0);
  if (!coachish) return null;

  const next = finite(state.routeNext) ?? 0;
  if (next < 0 || next >= route.distances.length) return null;

  const { stops, source, fallback } = resolveStops(state);
  if (stops.length === 0) return null;

  let stop = stops.find((index) => index >= next);
  /** 目标节点已经被走过：末站到站，或数据跳变。 */
  let passed = false;
  if (stop === undefined) {
    stop = stops[stops.length - 1];
    passed = true;
  }
  if (stop < 0 || stop >= route.distances.length) return null;

  const from = finite(route.distances[next]);
  const to = finite(route.distances[stop]);
  if (from === null || to === null) return null;

  const isLast = stop === stops[stops.length - 1];
  const stage = stageOf(state);
  const name = describeName(state, { isLast });
  const destination = describeDestination(state);
  const hasStages = Array.isArray(stages) && stages.length > 0;
  let via = describeVia(state, destination);
  if (via.length === 0 && !hasStages) {
    const lastNode = route.nodes.length - 1;
    /** @type {Set<number>} */
    const seenNodes = new Set();
    for (const node of stops) {
      if (node < next || node === lastNode || seenNodes.has(node)) continue;
      seenNodes.add(node);
      via.push({ slug: '', name: '', stopNode: node, source: 'none' });
    }
  }

  const gameMetres = Math.max(0, from - to);
  let metres = gameMetres;
  let metresSource = 'game';
  if (real && typeof real.metres === 'function') {
    const value = real.metres(state, { next, stop, gameMetres, passed });
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      metres = value;
      metresSource = typeof real.source === 'function' ? String(real.source()) : 'real';
    }
  }

  const trip = {
    routeId: text(route.id),
    routeKey: routeKeyOf(route),
    endKey: placeKey(route.nodes[route.nodes.length - 1]?.position),
    nextNode: next,
    stopNode: stop,
    stopIndex: stops.indexOf(stop),
    stopCount: stops.length,
    stops: stops.slice(),
    metres,
    gameMetres,
    metresSource,
    isLast,
    passed,
    fallback,
    stopsSource: source,
    stageIndex: stage?.index ?? -1,
    stageCount: stage?.count ?? 0,
    stageTarget: stage?.targetToken ?? '',
    stageName: stage?.targetName ?? '',
    sourceToken: tokenSlug(stage?.sourceToken),
    sourceName: stage?.sourceName ?? '',
    slug: name.slug,
    name: name.name,
    nameSource: name.source,
    // 整条线路的最终目的地：欢迎语用；当前站名仍按本腿目标（下一站）走。
    destSlug: destination.slug,
    destName: destination.name,
    destSource: destination.source,
    via,
    paused: telemetry?.paused === true,
    shown: state.gameShown !== false,
    navigationDistance: finite(telemetry?.navigationDistance),
    navigationTime: finite(telemetry?.navigationTime),
    speed: finite(telemetry?.speed),
    speedLimit: finite(telemetry?.speedLimit),
  };
  return { ...trip, stopKey: stopKeyOf(trip), legKey: legKeyOf(trip) };
}

/**
 * 换单键：路线 + 站数 + 段数 + 路线指纹。
 * 必须带 routeKey：多段班次的 route.id 常常是空串、每段站数又都是 1，
 * 只看 routeId|stopCount|stageCount 时换段后键不变，announced / lastStopNode 不会清空，
 * 新段同站号的 approaching / arrive 会被上一段的去重键吞掉（整段静默）。
 * 不加 stageIndex：换段竞态时宿主先推进 stage、后换 route，
 * 若键随 stageIndex 变化会提前清掉 reached，反而丢掉"旧路线残影"的保护。
 * @param {NonNullable<ReturnType<typeof readTrip>>} trip
 */
export function tripKeyOf(trip) {
  return `${trip.routeId}|${trip.stopCount}|${trip.stageCount}|${trip.routeKey ?? ''}`;
}
