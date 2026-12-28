export const TOKEN_SCALE = 1_000_000n;
export function feeRaw(netRaw: bigint, feeBps: bigint): bigint { if (netRaw < 0n || feeBps < 0n) throw new Error('negative amount'); return (netRaw * feeBps) / 10_000n; }
export function grossRaw(netRaw: bigint, feeBps: bigint): bigint { return netRaw + feeRaw(netRaw, feeBps); }
export function fiatMinorUnits(netRaw: bigint, numerator: bigint, denominator: bigint, decimals = 6n): bigint { if (netRaw < 0n || numerator <= 0n || denominator <= 0n) throw new Error('invalid quote'); const divisor = 10n ** decimals * denominator; return (netRaw * numerator + divisor - 1n) / divisor; }
