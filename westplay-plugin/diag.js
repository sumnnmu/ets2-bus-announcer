// @ts-check
/**
 * 行程诊断日志。只随行程（tripKeyOf）变化打一次，记录宿主下发了哪些字段、
 * 站表/站名/地图兜底各找到什么，方便看实机日志区分"数据本来没有"和"找错了地方"。
 *
 * 日志分级：每单只打一行摘要；完整字段 dump 默认只在本次启动的第一单打一次，
 * 避免长时间跑车时每单都刷几十行。需要每单都看完整诊断时把设置 `diag` 设为 true
 * （verbose），或直接在别处传入 verbose: true。
 *
 * 不参与播报判定；任何诊断失败都不影响播报。
 */

import { tripKeyOf } from './trip.js';

/**
 * @param {{
 *   log?: (message: string) => void,
 *   map?: any,
 *   mapCurrent?: () => any,
 *   cabinStore?: () => any,
 *   verbose?: boolean,
 *   now?: () => number,
 *   settleMs?: number,
 * }} [options]
 */
export function createTripDiag(options = {}) {
  const log = options.log ?? (() => {});
  const map = options.map;
  const mapCurrent = options.mapCurrent ?? (() => undefined);
  const cabinStore = options.cabinStore ?? (() => undefined);
  const now = options.now ?? (() => Date.now());
  const verbose = options.verbose === true;
  /** 完整字段 dump 要等行程稳定这么久再打：换单交接瞬间旧路线+新 coach 会闪出一个假行程（约 0.3 s）。 */
  const settleMs = Number.isFinite(Number(options.settleMs)) ? Math.max(0, Number(options.settleMs)) : 600;
  let diagKey = '';
  /** 当前行程首次出现的时间，用来等它稳定。 */
  let seenAt = 0;
  /** 本次启动已经为哪一单打过完整字段 dump。 */
  let dumpedKey = '';
  /**
   * 日志里截断显示值，避免长数组/对象刷屏。
   * @param {any} v
   * @param {number} [limit]
   */
  const brief = (v, limit = 420) => {
    const json = JSON.stringify(v ?? null);
    return json == null ? 'undefined' : json.slice(0, limit);
  };

  /**
   * @param {any} state
   * @param {ReturnType<import('./trip.js').readTrip>} trip
   */
  return function report(state, trip) {
    if (!trip) {
      if (diagKey) {
        diagKey = '';
        log('行程结束');
      }
      return;
    }
    const key = tripKeyOf(trip);
    if (key !== diagKey) {
      diagKey = key;
      seenAt = now();
      log(
        `行程 route=${trip.routeId || '-'} 站=${trip.stopCount}(${trip.stopsSource}) 段=${trip.stageIndex + 1}/${
          trip.stageCount
        } 站名=${trip.slug || '(无)'}(${trip.name || '-'}) 距=${Math.round(trip.metres)}m(${trip.metresSource})${
          trip.fallback ? ' fallback' : ''
        }`,
      );
    }
    if (key === dumpedKey) return;
    // 完整字段 dump：默认只在本次启动的第一单打一次，避免长时间运行日志随行程数增长；
    // 调试开关打开（verbose）时每单都打。
    if (!verbose && dumpedKey) return;
    if (now() - seenAt < settleMs) return;
    dumpedKey = key;
    // 只随行程变化打一次：宿主到底给了哪些可能藏站表的字段。
    // 这样下次"站=1 兜底"时能一眼分清是数据本来没有，还是我们找错了地方。
    const route = state?.route ?? {};
    const stages = state?.schedule?.stages ?? [];
    const job = state?.job;
    log(
      `站表字段 route=[${Object.keys(route).join(',')}] coach=[${Object.keys(
        state?.coach ?? {},
      ).join(',')}] stages=${Array.isArray(stages) ? stages.length : 0}`,
    );
    // 站表字段只列了键名；把可能藏站表的字段的实际值打出来，便于确认 route.coachStops / activeEnd 到底给了什么。
    log(
      `站表值 route.coachStops=${brief(route.coachStops)} coach.coachStops=${brief(
        state?.coach?.coachStops,
      )} route.activeEnd=${brief(route.activeEnd)} coach.activeEnd=${brief(
        state?.coach?.activeEnd,
      )} routeStops=${brief(state?.routeStops)}`,
    );
    // 站名为什么是空：schedule.stages 为空时要看 job.destinationCity 有没有值。
    log(
      `名字字段 job=${job && typeof job === 'object' ? `[${Object.keys(job).join(',')}]` : String(job)} destCity=${
        job?.destinationCity ?? '(无)'
      } destCompany=${job?.destinationCompany ?? '(无)'} coachStageCount=${state?.coach?.stageCount ?? '(无)'} schedule=${
        state?.schedule && typeof state.schedule === 'object' ? `[${Object.keys(state.schedule).join(',')}]` : String(state?.schedule)
      }`,
    );
    // 顶层还有哪些字段，以及 coach 的原值——用来找站名到底藏在哪。
    log(
      `顶层字段 [${Object.keys(state ?? {}).join(',')}] coach=${JSON.stringify(
        state?.coach ?? null,
      ).slice(0, 240)}`,
    );
    // schedule 为 null 时，站名只可能藏在 routeStops / offeredLines 里。各打一小段看结构。
    try {
      log(`候选 routeStops=${brief(state?.routeStops)} offeredLines=${brief(state?.offeredLines)}`);
    } catch {
      /* 诊断失败不影响播报 */
    }
    // 多站班次采样：三站以上线路的中间站站名目前只认本段终点（schedule.stages 只给本段）。
    // 要扩展 trip.js 的站名解析，得先确认 stages / route.coachStops / coachAnchors 的对应关系；
    // 这里把原始字段整段记下来（仅多站班次），实机跑一趟就能对照。
    const multiStop =
      (Array.isArray(stages) && stages.length > 1) || trip.stopCount > 1 || (Number(trip.stageCount) || 0) > 1;
    if (multiStop) {
      try {
        log(
          `多站采样 stage=${(Number(trip.stageIndex) || 0) + 1}/${Number(trip.stageCount) || 0} 采用站=${trip.stopCount}(${
            trip.stopsSource
          }) stopNode=${trip.stopNode} stages=${brief(stages, 900)}`,
        );
        log(
          `多站采样 route.coachStops=${brief(route.coachStops)} coach.coachStops=${brief(
            state?.coach?.coachStops,
          )} route.coachAnchors=${brief(route.coachAnchors, 900)}`,
        );
      } catch {
        /* 诊断失败不影响播报 */
      }
    }
    // 地图兜底为什么没生效：api.map 在不在、places 是什么类型、终点节点长什么样。
    try {
      const cur = mapCurrent();
      const node = state?.route?.nodes?.[trip.stopNode];
      log(
        `地图诊断 hasMap=${!!map} mapKeys=${
          map && typeof map === 'object' ? `[${Object.keys(map).join(',')}]` : String(map)
        } hasCurrent=${typeof map?.current === 'function'} currentKeys=${
          cur && typeof cur === 'object' ? `[${Object.keys(cur).join(',')}]` : String(cur)
        } dataKeys=${cur?.data && typeof cur.data === 'object' ? `[${Object.keys(cur.data).join(',')}]` : String(cur?.data)} places=${
          typeof cur?.data?.places
        } node=${JSON.stringify(node ?? null).slice(0, 180)}`,
      );
    } catch (error) {
      log(`地图诊断 失败：${error instanceof Error ? error.message : String(error)}`);
    }
    // schedule 会不会放在另一个 store（cabin）里。
    try {
      const cs = cabinStore();
      const cstate = typeof cs?.getState === 'function' ? cs.getState() : cs;
      if (cstate && typeof cstate === 'object') {
        log(
          `cabin 字段 [${Object.keys(cstate).join(',')}] schedule=${
            cstate.schedule == null ? String(cstate.schedule) : `[${Object.keys(cstate.schedule).join(',')}]`
          }`,
        );
      }
    } catch {
      /* 读不到就算了，只是诊断 */
    }
  };
}
