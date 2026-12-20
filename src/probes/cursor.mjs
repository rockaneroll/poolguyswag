// Cursor probe: detects the Cursor CLI (cursor or agent) and/or
// CURSOR_API_KEY presence. No local quota endpoint exists, so meters stay
// empty. Never reads cookies, SQLite, or protected local stores; the key
// value is never read beyond a presence check and never appears in output.

import { SKIPPED } from '../model.mjs';
import { POOL_DEFS, makePool, skippedPool } from './common.mjs';

export const CURSOR_BINS = Object.freeze(['cursor', 'agent']);
export const CURSOR_KEY_ENV = 'CURSOR_API_KEY';

const SUFFIX = 'quota not exposed locally (track via manual pool)';

function describe(detectedBin, hasKey) {
  if (detectedBin && hasKey) {
    return `${detectedBin} CLI and ${CURSOR_KEY_ENV} detected; ${SUFFIX}`;
  }
  if (detectedBin) return `${detectedBin} CLI detected; ${SUFFIX}`;
  return `${CURSOR_KEY_ENV} set; ${SUFFIX}`;
}

export async function probeCursor({ deps }) {
  const now = typeof deps.now === 'function' ? deps.now() : new Date();
  const hasCursor = Boolean(await deps.which('cursor'));
  const hasAgent = Boolean(await deps.which('agent'));
  const detectedBin = hasCursor ? 'cursor' : hasAgent ? 'agent' : null;
  const hasKey =
    typeof deps.env?.[CURSOR_KEY_ENV] === 'string' &&
    deps.env[CURSOR_KEY_ENV].trim().length > 0;

  if (!detectedBin && !hasKey) {
    return [
      skippedPool(
        POOL_DEFS.cursor,
        SKIPPED.NOT_INSTALLED,
        now,
        `install Cursor CLI or set ${CURSOR_KEY_ENV} to enable`,
      ),
    ];
  }

  const note = describe(detectedBin, hasKey);

  return [
    makePool(POOL_DEFS.cursor, {
      now,
      ...(hasAgent ? {} : { canRun: [] }),
      meters: [],
      note,
    }),
  ];
}
