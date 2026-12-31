/**
 * The `pgs watch` loop: the alternate screen, redraws, refetches and a clean
 * exit. Frames come from renderWatchFrame in watch.mjs.
 */
import { compareWatch } from './watch-changes.mjs';
import { DEFAULT_INTERVAL_S, MIN_INTERVAL_S, clip, renderWatchFrame, safe } from './watch.mjs';

const ESC = '\u001b';
const ENTER_SCREEN = `${ESC}[?1049h${ESC}[?25l`;
const LEAVE_SCREEN = `${ESC}[?25h${ESC}[?1049l`;
const ERASE_LINE = `${ESC}[K`;
const QUIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const QUIT_KEYS = /[qQ\u0003]/;

/** Add a listener; returns the function that removes it again. */
function listen(emitter, event, handler) {
  emitter.on(event, handler);
  return () => (emitter.off ?? emitter.removeListener).call(emitter, event, handler);
}

/**
 * The watch loop. Piped (non-TTY) stdout gets a single plain frame and a
 * failed load rejects; a terminal gets the alternate screen, a redraw every
 * tick and a refetch every interval or on r, until q / Ctrl-C / a signal. The
 * terminal is restored on every way out.
 * @param {{ load: () => Promise<{ pools: object[], config?: object, now?: Date|number|string }>,
 *   decide: (pools: object[], config: object, now: any) => object|null, stdout: object, stdin?: object,
 *   color?: boolean, mask?: (value: any) => any, intervalS?: number, bell?: boolean, demo?: boolean, now?: () => Date,
 *   thresholds?: object, timers?: object, signals?: object, tickMs?: number,
 *   onExit?: (code: number) => void }} options
 *   `onExit` is called with the exit code once the terminal is restored after q / Ctrl-C / a signal.
 * @returns {Promise<number>} exit code
 */
export async function runWatch({ load, decide, poolId, stdout, stdin, color = false, mask = (v) => v, intervalS = DEFAULT_INTERVAL_S, bell = false, demo = false, now = () => new Date(), thresholds, timers = globalThis, signals = process, tickMs = 1000, onExit, onStop }) {
  let snapshot;
  let error;
  let changes = [];
  let baseline = [];
  const refresh = async () => {
    const loaded = await load();
    const at = loaded.now ?? now();
    const next = { pools: loaded.pools ?? [], config: loaded.config, fetchedAt: at, thresholds: thresholds ?? loaded.config?.thresholds };
    const compared = compareWatch(baseline, poolId ? next.pools.filter((pool) => pool.id === poolId) : next.pools, {
      previousAt: snapshot?.fetchedAt, now: at, thresholds: next.thresholds,
    });
    const found = compared.changes;
    baseline = compared.baseline;
    changes = [...changes, ...found.map((change) => ({ ...change, at }))].slice(-3);
    snapshot = next;
    return found.length;
  };
  const frame = (width, height) => {
    const at = now();
    const { pools = [], config, ...rest } = snapshot ?? {};
    let decision = null;
    try {
      decision = decide(pools, config, at) ?? null;
    } catch {
      decision = null;
    }
    const shownPools = poolId ? pools.filter((pool) => pool.id === poolId) : pools;
    return renderWatchFrame({ thresholds, allowPayg: config?.allowPayg, ...rest, pools: shownPools, decision, now: at, width, height, color, demo, mask, intervalS, changes, error, noDataYet: !snapshot });
  };

  if (stdout.isTTY !== true) {
    await refresh();
    stdout.write(`${frame(80).join('\n')}\n`);
    return 0;
  }

  const undo = []; // run in reverse: timers, listeners, raw mode, pause, screen, stream 'error' listeners
  let done = false;
  let ready = false; // nothing is drawn before the first load settles
  let code;
  try {
    code = await new Promise((resolve, reject) => {
      const stop = (settle, value) => {
        done = true;
        settle(value);
      };
      const attempt = (fn) => (...args) => {
        if (done) return;
        try {
          fn(...args);
        } catch (err) {
          stop(reject, err);
        }
      };
      const draw = attempt(() => {
        if (ready) stdout.write(`${ESC}[H${frame(stdout.columns || 80, stdout.rows).join(`${ERASE_LINE}\n`)}${ERASE_LINE}${ESC}[J`);
      });
      const quit = attempt(() => stop(resolve, 0));
      // A stream 'error' ends the loop like a thrown exception: restore the terminal, then reject.
      const fail = (err) => {
        if (!done) stop(reject, err);
      };
      let reload;
      const cancelReload = () => {
        if (reload !== undefined) timers.clearTimeout(reload);
      };
      // Neither the timer nor r can start another load until this one settles.
      let nextManualAt;
      const cycle = attempt(() => {
        reload = undefined;
        nextManualAt = undefined;
        refresh()
          .then((count) => {
            error = undefined;
            return count;
          }, (err) => {
            error = clip(safe(mask(String(err?.message ?? err))), 120);
          })
          .then(attempt((count) => {
            ready = true;
            if (bell && count > 0) stdout.write('\u0007'.repeat(count));
            draw();
            nextManualAt = Number(now()) + MIN_INTERVAL_S * 1000;
            if (!demo && !done) reload = timers.setTimeout(cycle, intervalS * 1000);
          }), (err) => stop(reject, err));
      });

      // Stream 'error' listeners go on first, so (undo runs in reverse) they come off last:
      // only after raw mode is off and LEAVE_SCREEN has been written.
      if (typeof stdin?.on === 'function') undo.push(listen(stdin, 'error', fail));
      if (typeof stdout.on === 'function') undo.push(listen(stdout, 'error', fail));
      undo.push(() => stdout.write(LEAVE_SCREEN));
      stdout.write(ENTER_SCREEN);
      if (stdin) undo.push(() => stdin.pause?.());
      if (stdin?.isTTY && typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(true);
        undo.push(() => stdin.setRawMode(false));
        stdin.setEncoding?.('utf8');
        stdin.resume();
      }
      if (typeof stdin?.on === 'function') {
        undo.push(listen(stdin, 'data', attempt((chunk) => {
          const keys = String(chunk);
          if (QUIT_KEYS.test(keys)) return quit();
          if (keys.includes('r') && nextManualAt !== undefined && Number(now()) >= nextManualAt) {
            cancelReload();
            cycle();
          }
        })));
      }
      if (typeof stdout.on === 'function') {
        undo.push(listen(stdout, 'resize', draw));
      }
      for (const name of QUIT_SIGNALS) undo.push(listen(signals, name, quit));
      const ticker = timers.setInterval(draw, tickMs);
      undo.push(() => timers.clearInterval(ticker));
      undo.push(cancelReload);
      cycle();
    });
  } finally {
    if (typeof onStop === 'function') {
      try {
        onStop();
      } catch {
        // a failing stop hook must not skip the terminal restore
      }
    }
    done = true;
    for (const restore of undo.reverse()) {
      try {
        restore();
      } catch {
        // keep restoring the rest of the terminal state
      }
    }
  }
  if (typeof onExit === 'function') onExit(code);
  return code;
}
