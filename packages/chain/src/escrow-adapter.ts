import type { Address } from 'viem';
import type { PublicClient } from 'viem';
import { escrowAbi } from './index';
export type ChainOrder = { orderId: string; state: string; buyer: Address; seller: Address; asset: Address; netRaw: bigint; grossRaw: bigint; deadline: bigint };
export interface EscrowReadAdapter { getOrder(orderId: `0x${string}`): Promise<ChainOrder>; getBalance(wallet: Address, asset: Address): Promise<{ available: bigint; reserved: bigint }>; getAdmission(wallet: Address): Promise<{ approved: boolean; epoch: bigint }>; }
export interface EscrowWriteAdapter { lock(input: unknown): Promise<{ intentId: string }>; markPayment(orderId: `0x${string}`): Promise<{ intentId: string }>; release(orderId: `0x${string}`, authorization: unknown): Promise<{ intentId: string }>; cancel(orderId: `0x${string}`): Promise<{ intentId: string }>; openDispute(orderId: `0x${string}`, caseId: `0x${string}`): Promise<{ intentId: string }>; }
export class ViemEscrowReadAdapter implements EscrowReadAdapter {
  constructor(private readonly client: PublicClient, private readonly proxy: Address) {}
  async getOrder(orderId: `0x${string}`): Promise<ChainOrder> {
    const value = await this.client.readContract({ address: this.proxy, abi: escrowAbi as any, functionName: 'getOrder', args: [orderId] } as any) as any;
    return { orderId, buyer: value.buyer, seller: value.seller, asset: value.asset, netRaw: value.netAmount, grossRaw: value.grossAmount, deadline: value.deadline, state: String(value.state) };
  }
  async getBalance(wallet: Address, asset: Address) { const value = await this.client.readContract({ address: this.proxy, abi: escrowAbi as any, functionName: 'getBalance', args: [wallet, asset] } as any) as any; return { available: value[0], reserved: value[1] }; }
  async getAdmission(_wallet: Address): Promise<{ approved: boolean; epoch: bigint }> { throw new Error('ADMISSION_READ_NOT_EXPOSED_BY_VERIFIED_ABI'); }
}
export class DisabledEscrowWriter implements EscrowWriteAdapter { private disabled(): never { throw new Error('CHAIN_BROADCAST_DISABLED'); } lock(): never { return this.disabled(); } markPayment(): never { return this.disabled(); } release(): never { return this.disabled(); } cancel(): never { return this.disabled(); } openDispute(): never { return this.disabled(); } }
