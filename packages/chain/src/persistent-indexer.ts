import { decodeEventLog, type PublicClient } from 'viem';
import { createChainClient, escrowAbi } from './index';
import { ChainRepository } from '@trustrail/db';

const jsonSafe = (value: unknown): unknown => typeof value === 'bigint' ? value.toString() : Array.isArray(value) ? value.map(jsonSafe) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)])) : value;
const timelockAbi = [{ type: 'event', name: 'CallExecuted', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'index', type: 'uint256', indexed: true }, { name: 'target', type: 'address', indexed: false }, { name: 'value', type: 'uint256', indexed: false }, { name: 'data', type: 'bytes', indexed: false }], anonymous: false }] as const;

export type IndexerRun = { fromBlock: bigint; toBlock: bigint; events: number; reorg: boolean };
export class PersistentIndexer {
  constructor(private readonly db: any, private readonly client: PublicClient, private readonly chainId: number, private readonly profile: string, private readonly proxy: `0x${string}`, private readonly confirmations: number, private readonly startBlock?: bigint, private readonly timelock?: `0x${string}`) {}
  async scanOnce(fromOverride?: bigint): Promise<IndexerRun> {
    const repo = new ChainRepository(this.db); const head = await this.client.getBlockNumber(); const finalized = head - BigInt(this.confirmations); if (finalized < 0n) return { fromBlock: head, toBlock: finalized, events: 0, reorg: false };
    const checkpoint = await repo.checkpoint(this.chainId, this.profile); let from = fromOverride ?? (checkpoint ? checkpoint.scanCursor + 1n : this.startBlock ?? finalized); let reorg = false;
    if (checkpoint) { const block = await this.client.getBlock({ blockNumber: checkpoint.blockNumber }); if (block.hash.toLowerCase() !== checkpoint.blockHash.toLowerCase()) { reorg = true; let commonAncestor: bigint | undefined; for (let candidate = checkpoint.blockNumber - 1n; candidate >= (this.startBlock ?? 0n); candidate -= 1n) { const stored = await repo.checkpointAt(this.chainId, this.profile, candidate); if (!stored) continue; const canonical = await this.client.getBlock({ blockNumber: candidate }); if (canonical.hash.toLowerCase() === stored.blockHash.toLowerCase()) { commonAncestor = candidate; break; } } const rollbackFrom = commonAncestor === undefined ? (this.startBlock ?? 0n) : commonAncestor + 1n; await repo.markNonCanonical(this.chainId, this.profile, rollbackFrom); from = rollbackFrom; } }
    if (from > finalized) return { fromBlock: from, toBlock: finalized, events: 0, reorg };
    const proxyLogs = await this.client.getLogs({ address: this.proxy, fromBlock: from, toBlock: finalized });
    const governanceLogs = this.timelock ? await this.client.getLogs({ address: this.timelock, fromBlock: from, toBlock: finalized }) : [];
    const logs = [...proxyLogs, ...governanceLogs].sort((a: any, b: any) => Number(a.blockNumber - b.blockNumber) || Number(a.logIndex - b.logIndex)); let events = 0;
    for (const rawLog of logs) {
      const log = rawLog as any;
      if (log.blockNumber === null || log.blockHash === null || log.transactionHash === null || log.logIndex === null) continue;
      let decoded: any;
      try { decoded = decodeEventLog({ abi: log.address.toLowerCase() === this.proxy.toLowerCase() ? escrowAbi as any : timelockAbi as any, data: log.data, topics: log.topics }); } catch { continue; }
      const block = await this.client.getBlock({ blockNumber: log.blockNumber });
      const eventName = decoded.eventName === 'CallExecuted' ? 'TimelockCallExecuted' : String(decoded.eventName);
      if (eventName === 'TimelockCallExecuted' && decoded.args && typeof decoded.args === 'object') decoded.args.operationId = decoded.args.id;
      const orderId = typeof decoded.args === 'object' && decoded.args && 'orderId' in decoded.args ? String(decoded.args.orderId) : undefined;
      const inserted = await repo.insertEventAndReconcile({ chainId: this.chainId, profile: this.profile, blockNumber: log.blockNumber as bigint, blockHash: log.blockHash ?? block.hash, transactionHash: log.transactionHash, logIndex: log.logIndex, eventName, payload: jsonSafe(decoded.args ?? {}) as Record<string, unknown>, orderId, canonical: true, finalized: log.blockNumber <= finalized } as any);
      if (inserted && eventName === 'AdmissionUpdated') {
        const args = decoded.args as any;
        await repo.reconcileAdmission(String(args.wallet), Boolean(args.approved), BigInt(args.epoch), BigInt(log.blockNumber));
      }
      if (inserted) events++;
    }
    const endBlock = await this.client.getBlock({ blockNumber: finalized }); await repo.saveCheckpoint({ chainId: this.chainId, profile: this.profile, blockNumber: finalized, blockHash: endBlock.hash, parentHash: endBlock.parentHash, scanCursor: finalized, finalized: true }); return { fromBlock: from, toBlock: finalized, events, reorg };
  }
}
export function createPersistentIndexer(db: any) { const { client, profile } = createChainClient(); return new PersistentIndexer(db, client, profile.chainId, profile.profile, profile.proxy, profile.confirmations, profile.startBlock, profile.timelock); }
