import { Interface } from 'ethers';
import { TxIntentRepository } from '@trustrail/db';
import { escrowAbi } from './index';
import { executeAuthorizedRelayerTransaction, prepareAuthorizedRelayerTransaction } from './keystore-signer';

const ACTIONS: Record<string, string> = {
  LOCK_ORDER: 'lockOrder', MARK_PAYMENT_SENT: 'markPaymentSent', CANCEL_UNPAID: 'cancelUnpaid',
  EXPIRE_ORDER: 'expireOrder', DISPUTE_RELEASE: 'resolveDispute', DISPUTE_REFUND: 'resolveDispute'
};

export function encodeIntentCalldata(action: string, payload: Record<string, unknown>) {
  const functionName = String(payload.functionName ?? ACTIONS[action] ?? '');
  const args = payload.args;
  if (!functionName || !Array.isArray(args)) throw new Error('TX_INTENT_EXACT_ABI_ARGS_REQUIRED');
  if (!Object.values(ACTIONS).includes(functionName)) throw new Error('TX_INTENT_FUNCTION_NOT_ALLOWED');
  try { return { functionName, args, data: new Interface(escrowAbi as any).encodeFunctionData(functionName, args) }; }
  catch { throw new Error('TX_INTENT_ABI_ENCODING_FAILED'); }
}

export async function processTransactionIntents(db: any, approval: string, source: NodeJS.ProcessEnv = process.env, signal?: AbortSignal) {
  const repository = new TxIntentRepository(db); const claimed = await repository.claim(); let processed = 0;
  for (const intent of claimed as any[]) {
    if (signal?.aborted) break;
    try {
      const encoded = encodeIntentCalldata(String(intent.action), intent.payload as Record<string, unknown>);
      const prepared = await prepareAuthorizedRelayerTransaction(encoded.functionName, encoded.args, `intent:${intent.id}:${intent.fence}`, source);
      const result = await executeAuthorizedRelayerTransaction(prepared, approval, source);
      const submitted = await repository.markSubmitted(intent.id, Number(intent.fence), result.hash);
      if (!submitted) throw new Error('TX_INTENT_FENCE_LOST');
      await repository.markConfirmed(intent.id, Number(intent.fence));
      processed++;
    } catch {
      const attempts = Number(intent.attempts ?? 0);
      await repository.markFailed(intent.id, Number(intent.fence), new Date(Date.now() + Math.min(300_000, 2 ** attempts * 1000)), attempts >= 5);
    }
  }
  return { claimed: claimed.length, processed };
}
