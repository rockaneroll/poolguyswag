// Gemini probe: detects the gemini CLI and/or GEMINI_API_KEY presence.
// No local quota endpoint exists, so meters stay empty; the key value is
// never read beyond a presence check and never appears in any output.

import { SKIPPED } from '../model.mjs';
import { POOL_DEFS, makePool, skippedPool } from './common.mjs';

export const GEMINI_BIN = 'gemini';
export const GEMINI_KEY_ENV = 'GEMINI_API_KEY';

const SUFFIX = 'quota not exposed locally (track via manual pool)';

function describe(bin, hasKey) {
  if (bin && hasKey) return `${GEMINI_BIN} CLI and ${GEMINI_KEY_ENV} detected; ${SUFFIX}`;
  if (bin) return `${GEMINI_BIN} CLI detected; ${SUFFIX}`;
  return `${GEMINI_KEY_ENV} set; ${SUFFIX}`;
}

export async function probeGemini({ deps }) {
  const now = typeof deps.now === 'function' ? deps.now() : new Date();
  const bin = await deps.which(GEMINI_BIN);
  const hasKey =
    typeof deps.env?.[GEMINI_KEY_ENV] === 'string' &&
    deps.env[GEMINI_KEY_ENV].trim().length > 0;

  if (!bin && !hasKey) {
    return [
      skippedPool(
        POOL_DEFS.gemini,
        SKIPPED.NOT_INSTALLED,
        now,
        `install ${GEMINI_BIN} CLI or set ${GEMINI_KEY_ENV} to enable`,
      ),
    ];
  }

  const note = describe(Boolean(bin), hasKey);

  return [
    makePool(POOL_DEFS.gemini, {
      now,
      ...(bin ? {} : { kind: 'payg', canRun: [] }),
      meters: [],
      note,
    }),
  ];
}
