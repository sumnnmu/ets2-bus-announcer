// @ts-check
/**
 * 百步语音协作协议（v1）单点定义。
 *
 * 键名、协议版本、新鲜度阈值只在这里写一份：
 *   wp-voice-busy  ← 百步补丁写（playing / queued / busy），本插件读（baibu.js 的 fact()）
 *   wp-coach-until ← 本插件写（until / kind / form，createShare），百步补丁读
 *
 * 写端必须成对使用：begin() 起播登记并拿令牌，end(token) 只清除自己那一条；
 * 被更急的新一条顶掉时，旧 finally 不会把新一条刚写的 until 抹掉。
 */

export const COOP_PROTO = 1;
export const BUSY_KEY = 'wp-voice-busy';
export const UNTIL_KEY = 'wp-coach-until';
/** 事实信号超过这么久没更新就当作没有（补丁未生效 / 百步已停）。 */
export const BUSY_FRESH_MS = 1500;

/** @param {string} key @param {string} value */
function defaultSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 写不进去就只是少了礼貌延后，不影响播报 */
  }
}

/** @param {string} key */
function defaultRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* 已经不可写了 */
  }
}

/**
 * 协作写端：把"我们正在说到什么时候"写给百步补丁看。
 * @param {{
 *   set?: (key: string, value: string) => void,
 *   remove?: (key: string) => void,
 *   now?: () => number,
 * }} [options]
 */
export function createShare(options = {}) {
  const set = options.set ?? defaultSet;
  const remove = options.remove ?? defaultRemove;
  const now = options.now ?? (() => Date.now());
  let seq = 0;

  /** @param {number} ms @param {string} kind @param {string} form */
  function writeUntil(ms, kind, form) {
    const at = now();
    set(UNTIL_KEY, JSON.stringify({ v: COOP_PROTO, at, until: ms > 0 ? at + ms : 0, kind, form }));
  }

  return {
    /**
     * 起播登记：写入 until = now + ms，返回本次令牌。
     * @param {number} ms
     * @param {string} kind
     * @param {string} form
     */
    begin(ms, kind, form) {
      const token = ++seq;
      writeUntil(ms, kind, form);
      return token;
    },
    /**
     * 收口：只有仍是最新一条才清零（被新一条顶掉时留给新一条收口）。
     * @param {number} token
     * @param {string} kind
     * @param {string} form
     */
    end(token, kind, form) {
      if (token !== seq) return false;
      writeUntil(0, kind, form);
      return true;
    },
    /** 卸载：撤掉牌子并作废旧令牌，之后旧 Promise 的落定不会再把它写回来。 */
    clear() {
      seq += 1;
      remove(UNTIL_KEY);
    },
  };
}
