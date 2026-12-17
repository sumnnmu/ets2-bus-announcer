// @ts-check
/**
 * 仪表小条。宿主用 `api.dashboard.overlay(appId, Component, 'hud')` 把它渲染进仪表板，
 * 外面包着宿主的错误边界；这里再自己兜一层：取不到 React 或数据异常就返回 null，
 * 绝不把仪表板带黑。
 *
 * 只留一眼要读的两件事：下一站是谁、还有多远。
 *    ● 下一站  奥良  ·  5.6 km
 * 「第 1/3 站」不再占仪表板宽度，只放进 aria-label；进入提前播报距离时圆点转琥珀色，
 * 等于"马上要开口"的预告，不必再多一行字。
 *
 * 只在「有客运任务 + 自动播报开 + 用户没关 HUD」时出现，pointer-events:none。
 */

/** @param {number | null | undefined} metres */
function formatDistance(metres) {
  if (metres === null || metres === undefined || !Number.isFinite(metres)) return '—';
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10000 ? 1 : 0)} km`;
}

/**
 * 提前播报阈值，与 announcer.js 的 reachOf 保持同一公式：
 * 有时速（≥2 m/s）时按 25 秒车程，用户设置封顶、250 m 托底；否则用设置距离。
 * 这样 HUD 变色和实际播报「即将到站」的时机一致。
 * @param {any} snap
 */
function reachOf(snap) {
  const approach = snap.approachMetres ?? 600;
  const speed = snap.speed;
  if (!Number.isFinite(speed) || speed < 2) return approach;
  return Math.max(250, Math.min(approach, speed * 25));
}

/**
 * @param {ReturnType<import('../adapter.js').adapt>} api
 * @param {{snapshot: () => any, subscribe: (fn: (snapshot: any) => void) => () => void}} ctx
 * @returns {null | (() => any)}
 */
export function createHud(api, ctx) {
  const React = api.React;
  if (!React || typeof React.createElement !== 'function') {
    api.log('HUD 跳过：宿主没有提供 React');
    return null;
  }

  let warned = false;
  function CoachHud() {
    const [snap, setSnap] = React.useState(() => {
      try {
        return ctx.snapshot();
      } catch {
        return null;
      }
    });
    React.useEffect(() => {
      try {
        return ctx.subscribe(setSnap);
      } catch {
        return undefined;
      }
    }, []);

    try {
      if (!snap || !snap.active || snap.auto === false || snap.hud === false || snap.paused || snap.shown === false) {
        return null;
      }

      const stop = (snap.stopIndex ?? 0) + 1;
      const name = snap.name || `第 ${stop} 站`;
      const distance = formatDistance(snap.metres);
      const progress = `第 ${stop}/${snap.stopCount || 0} 站`;
      // 距离进门槛就换色，和主屏「即将到站」是同一件事的两种表达（同一 reachOf 公式）。
      const near = Number.isFinite(snap.metres) && snap.metres <= reachOf(snap);

      return React.createElement(
        'div',
        {
          className: near ? 'ca-hud near' : 'ca-hud',
          role: 'status',
          'aria-label': `下一站 ${name}，还有 ${distance}，${progress}`,
        },
        React.createElement('i', { className: 'ca-hud-dot' }),
        React.createElement(
          'span',
          { className: 'ca-hud-text' },
          React.createElement('span', { className: 'ca-hud-label' }, '下一站'),
          React.createElement('b', { className: 'ca-hud-name' }, name),
        ),
        React.createElement('i', { className: 'ca-hud-sep' }),
        React.createElement('span', { className: 'ca-hud-dist' }, distance),
      );
    } catch (error) {
      // 自己兜一层：出错返回 null，绝不把仪表板带黑（只记一次日志，避免每帧刷屏）。
      if (!warned) {
        warned = true;
        api.log(`HUD 渲染失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return null;
    }
  }

  CoachHud.displayName = 'CoachHud';
  return CoachHud;
}
