import { UsageError } from './args.mjs';
import { shownValue } from './disclose.mjs';
import { safeText } from './safe-text.mjs';

/** The pools a --pool flag selects; an unknown id is a usage error listing the known pools. */
export function onlyPool(allPools, poolId, command) {
  const pools = poolId ? allPools.filter((pool) => pool.id === poolId) : allPools;
  if (poolId && pools.length === 0) throw new UsageError(`unknown pool ${shownValue(poolId)} (known pools: ${allPools.map((pool) => safeText(pool.id)).join(', ') || 'none'})`, command);
  return pools;
}
