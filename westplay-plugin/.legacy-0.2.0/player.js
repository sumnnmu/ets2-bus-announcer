// @ts-check
/**
 * 片段播放器。一趟播报 = 若干 clip 顺序播放（"下一站" + 站名 + "请准备下车"）。
 *
 * 用最朴素的 Audio 元素，和百步的降级路径一致：WebView2 里把 <audio> 接进
 * AudioContext 的 createMediaElementSource 会静音，所以不接音效图，宁可少一点空间感。
 * 站点是否存在于磁盘用一次 fetch HEAD 判定并缓存，避免"播到一半才发现缺文件"。
 */

/**
 * @param {import('./adapter.js').CoachApi} api
 */
export function createPlayer(api) {
  /** @type {HTMLAudioElement | null} */
  let current = null;
  let token = 0;
  /** @type {Map<string, Promise<boolean>>} */
  const exists = new Map();

  /** 插件目录里的相对路径是否真的存在。结果缓存，失败也缓存（缺文件是常态，不必反复问）。 */
  function has(path) {
    if (!exists.has(path)) {
      const url = api.asset(path);
      const check = fetch(url, { method: 'HEAD' })
        .then((response) => response.ok)
        .catch(() => false);
      exists.set(path, check);
    }
    return /** @type {Promise<boolean>} */ (exists.get(path));
  }

  /**
   * 顺序播放一组相对路径，返回是否全部播完（被打断为 false）。
   * @param {string[]} paths
   * @param {{gap?: number, volume?: number}} [options]
   */
  async function playSequence(paths, options = {}) {
    const gap = options.gap ?? 110;
    const volume = options.volume ?? 1;
    // 顺序要紧：先停掉上一段（stop 内部会把 token 递增），再取本次的 token，
    // 否则本次一开始就会被自己判成"已取消"。
    stop();
    const mine = ++token;

    /** @type {string[]} */
    const usable = [];
    for (const path of paths) {
      if (await has(path)) usable.push(path);
      else api.log(`片段缺失：${path}`);
    }
    if (usable.length === 0) return false;

    // 播报期间把宿主已注册的音源压到 0.2，结束再恢复。
    // 只在本段仍是"当前段"时恢复，避免被下一段打断后又被提前还原。
    api.duck(true);
    try {
      for (const path of usable) {
        if (mine !== token) return false;
        const played = await playOne(path, volume, mine);
        if (!played) return false;
        await sleep(gap);
      }
      return true;
    } finally {
      if (mine === token) api.duck(false);
    }
  }

  /**
   * @param {string} path
   * @param {number} volume
   * @param {number} mine
   */
  function playOne(path, volume, mine) {
    return new Promise((resolve) => {
      const audio = new Audio(api.asset(path));
      audio.volume = Math.max(0, Math.min(1, volume));
      current = audio;
      /** @param {boolean} ok */
      const done = (ok) => {
        audio.onended = null;
        audio.onerror = null;
        if (current === audio) current = null;
        resolve(ok && mine === token);
      };
      audio.onended = () => done(true);
      audio.onerror = () => {
        api.log(`播放失败：${path}`);
        done(false);
      };
      audio.play().catch((error) => {
        api.log(`播放被拒（${path}）：${error?.message ?? error}`);
        done(false);
      });
    });
  }

  function stop() {
    token += 1;
    if (current) {
      try {
        current.pause();
      } catch {
        /* 元素已结束 */
      }
      current = null;
    }
  }

  return { playSequence, stop, has, get playing() { return current !== null; } };
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
