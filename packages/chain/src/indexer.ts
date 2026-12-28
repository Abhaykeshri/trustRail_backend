export type IndexedLog = { blockNumber: bigint; blockHash: string; parentHash: string; transactionHash: string; logIndex: number; eventName: string; payload: Record<string, unknown> };
export type Checkpoint = { blockNumber: bigint; blockHash: string; parentHash: string };
export function isContinuation(previous: Checkpoint, next: IndexedLog) { return previous.blockNumber + 1n === next.blockNumber && previous.blockHash.toLowerCase() === next.parentHash.toLowerCase(); }
export function findReorgPoint(checkpoints: Checkpoint[], canonicalHashes: Map<bigint,string>) { for (let i = checkpoints.length - 1; i >= 0; i--) { if (canonicalHashes.get(checkpoints[i].blockNumber)?.toLowerCase() === checkpoints[i].blockHash.toLowerCase()) return checkpoints[i]; } return undefined; }
export const indexedEventNames = ['Deposit','Withdrawal','OrderLocked','PaymentMarked','OrderCancelled','OrderExpired','Released','DisputeOpened','DisputeResolved','FeeUpdated','TreasuryUpdated','Upgraded'];
