// @ts-check
/**
 * 声音出口。所有播报、试听、提示音都从这里走，方便统一音量和打断。
 *
 * 一趟播报 = 若干片段顺序播放，按 form 分三种形态：
 *   full 前句 + 站名 + 后句 / core 前句 + 站名 / name 只站名（由状态机按剩余时间与百步预测决定）。
 * 缺哪个片段文件就跳过哪个（HEAD 探活并缓存），不会"缺一个整条哑"。
 *
 * 不接 AudioContext：WebView2 里把 <audio> 接进 createMediaElementSource 会静音。
 * 音源比宿主音乐低一点，并短暂 duck 宿主的音乐，避免盖住导航。
 */

/**
 * 一趟播报的片段顺序。站名为空时只播前后片段；brief 只留站名（没有站名就留尾句）。
 * tail:false 去掉最后那段客套/提醒（到站时用：要么整段说，要么整段不说，不中途切）。
 * via：欢迎语要顺带播报的途经站 slug（按行车顺序）；有途经站时把 24 秒欢迎语拆成
 *   「前句 + 终点站名 + 的长途客车，途经 + 途经站1 + 间隔 + 途经站2 + … + 安全提醒尾段」，
 *   没有途经站时仍走原来的「前句 + 站名 + 尾段」。
 * @param {string} kind
 * @param {string} [slug]
 * @param {{brief?: boolean, tail?: boolean, form?: 'full'|'core'|'name', via?: string[]}} [options]
 */
export function sequenceFor(kind, slug, options = {}) {
  // form 决定说到哪一步：
  //   full  前句 + 站名 + 后句（默认，信息完整）
  //   core  前句 + 站名（时间紧但还够说清"什么事 + 哪一站"）
  //   name  只站名（只剩几秒，来不及说事由）
  // 旧参数 brief / tail 仍接受，映射到对应形态，免得调用方漏改。
  const form = options.form ?? (options.brief ? 'name' : options.tail === false ? 'core' : 'full');
  // 站名 slug 只允许安全字符，防止异常值把 ../ 或查询串带进资源路径。
  const safeSlug = typeof slug === 'string' && /^[a-z0-9_-]+$/.test(slug) ? slug : '';
  const station = safeSlug ? [`audio/stations/${safeSlug}.ogg`] : [];
  if (form === 'name') return station.length > 0 ? station : [`audio/parts/${kind}.after.ogg`];
  if (form === 'full' && kind === 'welcome' && Array.isArray(options.via)) {
    const via = options.via.filter(
      (entry, index, list) =>
        typeof entry === 'string' &&
        /^[a-z0-9_-]+$/.test(entry) &&
        entry !== safeSlug &&
        list.indexOf(entry) === index,
    );
    if (via.length > 0) {
      const parts = ['audio/parts/welcome.before.ogg', ...station, 'audio/parts/welcome.via.before.ogg'];
      via.forEach((entry, index) => {
        if (index > 0) parts.push('audio/parts/welcome.via.sep.ogg');
        parts.push(`audio/stations/${entry}.ogg`);
      });
      parts.push('audio/parts/welcome.via.after.ogg');
      return parts;
    }
  }
  const parts = [`audio/parts/${kind}.before.ogg`, ...station];
  if (form === 'full') parts.push(`audio/parts/${kind}.after.ogg`);
  return parts;
}

/** 自定义语音包目录（相对插件目录）：放同名 ogg 即可覆盖内置片段。 */
const CUSTOM_PREFIX = 'custom/';
/**
 * 让位恢复的静默迟滞（ms）：百步连续两句之间可能只停 0.1 秒（实机 12-22 20:03:09
 * 让位结束 0.12 s 后又被下一句打断），立刻续播会放出碎片音；安静满这么久才接着播。
 */
const RESUME_QUIET_MS = 500;

/**
 * @param {ReturnType<import('./adapter.js').adapt>} api
 * @param {{
 *   log?: (message: string) => void,
 *   duckMusic?: boolean,
 *   shouldDeferRelease?: () => boolean,
 * }} [options]
 */
export function createAudio(api, options = {}) {
  const log = options.log ?? api.log;
  const duckMusic = options.duckMusic !== false;
  /**
   * 宿主 duck 只有一个开关，百步也在用同一个。它还在说话时我们先别松开，
   * 否则音乐会在导航念到一半时被掀起来；等它自己说完会松。兜底：最多推迟 3 次。
   */
  const shouldDeferRelease = options.shouldDeferRelease ?? (() => false);


  /** @type {HTMLAudioElement | null} */
  let current = null;
  /** 当前片段对应的完成回调（打断时调用，保证 playOne 的 Promise 一定落定）。 */
  /** @type {(() => void) | null} */
  let cancelCurrent = null;
  let token = 0;
  /** 我们现在是不是压着宿主音乐（唯一真相，避免 duck 忘在 true）。 */
  let duckHeld = false;
  /** 延迟释放 duck 的定时器与代号：新播报开始或卸载会让旧定时器失效。 */
  /** @type {ReturnType<typeof setTimeout> | null} */
  let duckReleaseTimer = null;
  let duckReleaseSeq = 0;
  /** @type {Map<string, Promise<boolean>>} */
  const exists = new Map();
  /** 已经提示过"用了自定义片段"的路径：同一条只记一次日志。 */
  const customLogged = new Set();

  /** 取消尚未执行的延迟释放，并让旧代号作废。 */
  function cancelRelease() {
    if (duckReleaseTimer) {
      clearTimeout(duckReleaseTimer);
      duckReleaseTimer = null;
    }
    duckReleaseSeq += 1;
  }

  function holdDuck() {
    // 上一次播报留下的延迟释放还没执行：新播报已经开始，不能让它到点把 duck 松开。
    cancelRelease();
    if (duckHeld) return;
    duckHeld = true;
    api.duck(true);
  }

  /**
   * 插件目录里的相对路径是否真的存在；结果缓存，失败也缓存（缺文件是常态）。
   * @param {string} path
   */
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
   * 顺序播放一组相对路径。返回是否全部播完（被打断为 false）。
   * @param {string[]} paths
   * @param {{gap?: number, volume?: number, fadeMs?: number, shouldPause?: () => boolean}} [options]
   */
  async function playSequence(paths, options = {}) {
    const gap = options.gap ?? 110;
    const volume = options.volume ?? 0.8;
    const fadeMs = options.fadeMs ?? 120;
    /** 播报途中：对方（百步）此刻是否真的在出声。为真就先停下，安静了再续。 */
    const shouldPause = typeof options.shouldPause === 'function' ? options.shouldPause : null;

    // 顺序要紧：先停掉上一段（stopCurrent 内部递增 token），再取本次的 token，
    // 否则本次一开始就会被自己判成"已取消"。
    // 这里只停声不释放 duck：本次马上接着压住，避免每次播报都 duck(false)→duck(true) 闪一下。
    stopCurrent(fadeMs);
    const mine = ++token;

    try {
      /** @type {string[]} */
      const usable = [];
      for (const path of paths) {
        // 自定义语音包优先：插件目录下 custom/<原路径> 存在就用它，否则用内置片段。
        // custom/ 目录覆盖升级时会由安装器保留，用户放进去的 ogg 不会丢。
        const custom = `${CUSTOM_PREFIX}${path}`;
        if (await has(custom)) {
          if (!customLogged.has(path)) {
            customLogged.add(path);
            log(`自定义片段：${custom}`);
          }
          usable.push(custom);
        } else if (await has(path)) {
          usable.push(path);
        } else {
          log(`片段缺失：${path}`);
        }
      }
      if (usable.length === 0) return false;
      if (mine !== token) return false;

      if (duckMusic) holdDuck();
      for (const path of usable) {
        if (mine !== token) return false;
        const played = await playOne(path, volume, mine, shouldPause);
        if (!played) return false;
        await sleep(gap);
      }
      return true;
    } finally {
      // 只在本段仍是"当前段"时恢复，避免被下一段打断后提前还原；
      // 全部片段缺失 / 被取消的提前返回也走这里，duck 不会无人释放。
      if (mine === token && duckMusic) releaseDuck(0);
    }
  }

  /**
   * 松开 duck。百步还在说话就先不松，最多推迟 3 次（1.8 秒）。
   * duckHeld 是"我们现在压着音乐"的唯一真相：任何路径都不会把它忘在 true 上。
   * 延迟重试带代号：等待期间若新播报开始（holdDuck）或插件卸载（dispose），
   * 代号变化让旧定时器失效，不会把新播报的 duck 提前松开。
   * @param {number} [tries]
   * @param {number | null} [seq]
   */
  function releaseDuck(tries = 0, seq = null) {
    if (!duckHeld) return;
    const mine = seq ?? ++duckReleaseSeq;
    if (tries < 3 && shouldDeferRelease()) {
      if (duckReleaseTimer) clearTimeout(duckReleaseTimer);
      duckReleaseSeq = mine;
      duckReleaseTimer = setTimeout(() => {
        duckReleaseTimer = null;
        if (mine !== duckReleaseSeq) return;
        releaseDuck(tries + 1, mine);
      }, 600);
      return;
    }
    if (tries >= 3) log('duck 释放：等百步说完超时，先松开');
    cancelRelease();
    duckHeld = false;
    api.duck(false);
  }

  /**
   * @param {string} path
   * @param {number} volume
   * @param {number} mine
   * @param {(() => boolean) | null} [shouldPause]
   */
  function playOne(path, volume, mine, shouldPause) {
    return new Promise((resolve) => {
      const audio = new Audio(api.asset(path));
      audio.volume = Math.max(0, Math.min(1, volume));
      current = audio;

      let finished = false;
      let held = false;
      /** 百步安静下来的时刻（ms）；连续安静满 RESUME_QUIET_MS 才恢复播放。 */
      let quietSince = 0;
      /** @type {ReturnType<typeof setTimeout> | null} */
      let watch = null;
      /** @type {() => void} */
      let cancel = () => {};

      /** @param {boolean} ok */
      const done = (ok) => {
        if (finished) return;
        finished = true;
        if (watch) {
          clearTimeout(watch);
          watch = null;
        }
        audio.onended = null;
        audio.onerror = null;
        if (cancelCurrent === cancel) cancelCurrent = null;
        if (current === audio) current = null;
        resolve(ok && mine === token);
      };
      // 被打断（stop / dispose）时也要让这个 Promise 落定并清掉监听与定时器，
      // 否则 pause 不触发 onended，上一段播报的 Promise 会永远挂着（finally 不执行）。
      cancel = () => done(false);
      cancelCurrent = cancel;

      /**
       * 播报途中让位：百步一开口（`playing`）就暂停自己，等它连续安静 RESUME_QUIET_MS 再续播。
       *
       * 为什么是暂停而不是压音量或切掉：转向指令按协议永不推后（导航不能迟到），
       * 而 24 秒的欢迎语必然会撞上它；切一半被实机骂过「像卡带」，叠着又听不清。
       * 暂停保留句子，导航优先，谁都不丢。
       */
      const step = () => {
        if (finished) return;
        if (current !== audio) {
          watch = null;
          return;
        }
        // 片段已经自然播完（onended 还没回调）：不要再 pause() 记一行「让位」——
        // 否则下一片段开头又记一次，日志里会出现两行「让位」且没有「让位结束」。
        if (audio.ended) {
          watch = null;
          return;
        }
        const want = !!shouldPause && shouldPause();
        if (want) {
          quietSince = 0;
          if (!held) {
            held = true;
            try {
              audio.pause();
            } catch {
              /* 已经结束 */
            }
            log('让位：百步开口，播报暂挂');
          }
        } else if (held) {
          if (!quietSince) {
            quietSince = Date.now();
          } else if (Date.now() - quietSince >= RESUME_QUIET_MS) {
            held = false;
            quietSince = 0;
            log('让位结束，接着播');
            try {
              const resumed = audio.play();
              if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
            } catch {
              /* 续播失败就停在当前片段，不影响下一段 */
            }
          }
        }
        watch = setTimeout(step, 120);
      };
      if (shouldPause) watch = setTimeout(step, 60);

      audio.onended = () => done(true);
      audio.onerror = () => {
        log(`播放失败：${path}`);
        done(false);
      };
      audio.play().catch((error) => {
        log(`播放被拒（${path}）：${error?.message ?? error}`);
        done(false);
      });
    });
  }

  /**
   * 淡出后暂停。
   * @param {HTMLAudioElement} audio
   * @param {number} fadeMs
   */
  function fadeOut(audio, fadeMs) {
    if (fadeMs <= 0) {
      try {
        audio.pause();
      } catch {
        /* 已经结束 */
      }
      return Promise.resolve();
    }
    /** @type {Promise<void>} */
    return new Promise((/** @type {(value?: void) => void} */ resolve) => {
      let level = audio.volume;
      const steps = 4;
      const stepMs = Math.max(16, Math.floor(fadeMs / steps));
      let index = 0;
      const timer = setInterval(() => {
        index += 1;
        level = Math.max(0, level * 0.55);
        try {
          audio.volume = level;
        } catch {
          /* 元素已卸载 */
        }
        if (index >= steps) {
          clearInterval(timer);
          try {
            audio.pause();
          } catch {
            /* 已经结束 */
          }
          resolve();
        }
      }, stepMs);
    });
  }

  /**
   * 只停当前片段并让旧序列的 token 失效，不碰 duck（供内部换段使用）。
   * @param {number} [fadeMs]
   */
  function stopCurrent(fadeMs = 120) {
    token += 1;
    const audio = current;
    current = null;
    const cancel = cancelCurrent;
    cancelCurrent = null;
    if (cancel) cancel();
    if (!audio) return;
    void fadeOut(audio, fadeMs);
  }

  /**
   * 对外打断（游戏暂停 / 关闭自动播报等）：停声并释放 duck。
   * 若此时百步正在说话，releaseDuck 会延迟重试；期间有新播报开始则由 holdDuck 接管。
   * @param {number} [fadeMs]
   */
  function stop(fadeMs = 120) {
    stopCurrent(fadeMs);
    if (duckMusic) releaseDuck(0);
  }

  /** 插件卸载用：停声、作废延迟释放，并确保把 duck 松开（否则音乐会一直压着）。 */
  function dispose() {
    stopCurrent(0);
    cancelRelease();
    if (duckHeld) {
      duckHeld = false;
      api.duck(false);
    }
  }

  return {
    has,
    playSequence,
    sequenceFor,
    stop,
    dispose,
    get playing() {
      return current !== null;
    },
  };
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
