import { Interface } from 'ethers';
import { TxIntentRepository } from '@trustrail/db';
import { escrowAbi } from './index';
import { broadcastSignedAdmissionRoleTransaction, broadcastSignedRelayerTransaction, inspectRelayerTransaction, prepareAdmissionRoleTransaction, prepareAuthorizedRelayerTransaction, signAdmissionRoleTransaction, signAuthorizedRelayerTransaction } from './keystore-signer';

const ACTIONS: Record<string, string> = {
  LOCK_ORDER: 'lockOrder', EXPIRE_ORDER: 'expireOrder', RELEASE_ORDER: 'releaseOrder',
  DISPUTE_RELEASE: 'resolveDispute', DISPUTE_REFUND: 'resolveDispute'
};
const ALLOWED_INTENT_FUNCTIONS = new Set(['deposit', 'withdraw', 'lockOrder', 'markPaymentSent', 'cancelUnpaid', 'expireOrder', 'raiseDispute', 'releaseOrder', 'resolveDispute', 'setAdmission']);
export function normalizedTxHashes(intent: { txHashes?: unknown; tx_hashes?: unknown }) {
  const value = Array.isArray(intent.txHashes) ? intent.txHashes : intent.tx_hashes;
  return Array.isArray(value) ? value.filter((hash): hash is string => typeof hash === 'string') : [];
}
export function isUnknownTransactionOutcome(error: unknown) { return error instanceof Error && error.message === 'TX_INTENT_OUTCOME_UNKNOWN_NO_RESIGN'; }

export function encodeIntentCalldata(action: string, payload: Record<string, unknown>) {
  const functionName = String(payload.functionName ?? ACTIONS[action] ?? '');
  const args = payload.args;
  if (!functionName || !Array.isArray(args)) throw new Error('TX_INTENT_EXACT_ABI_ARGS_REQUIRED');
  if (!ALLOWED_INTENT_FUNCTIONS.has(functionName)) throw new Error('TX_INTENT_FUNCTION_NOT_ALLOWED');
  try { return { functionName, args, data: new Interface(escrowAbi as any).encodeFunctionData(functionName, args) }; }
  catch { throw new Error('TX_INTENT_ABI_ENCODING_FAILED'); }
}

export async function processTransactionIntents(db: any, approval: string, source: NodeJS.ProcessEnv = process.env, signal?: AbortSignal) {
  const repository = new TxIntentRepository(db); const claimed = await repository.claim(); let processed = 0;
  for (const intent of claimed as any[]) {
    if (signal?.aborted) break;
    try {
      // pg returns raw SQL column names from execute(); Drizzle rows may use
      // camelCase. Accept both, but never treat a missing history as safe to
      // re-sign when a durable signed payload exists.
      const hashes = normalizedTxHashes(intent);
      const previousHash = hashes.at(-1);
      const isAdmission = (intent.payload as Record<string, unknown>)?.execution === 'ADMISSION_ROLE';
      if (isAdmission && !(await repository.admissionIntentAuthorized(intent))) {
        await repository.markFailed(intent.id, Number(intent.fence), new Date(), true);
        continue;
      }
      if (typeof previousHash === 'string') {
        const recovered = await inspectRelayerTransaction(previousHash, source);
        if (recovered.status === 'CONFIRMED') {
          await repository.markRecoveredConfirmed(intent.id, Number(intent.fence));
          processed++;
          continue;
        }
        if (recovered.status === 'FAILED') { await repository.markReverted(intent.id, Number(intent.fence)); processed++; continue; }
        if (recovered.status === 'PENDING') {
          await repository.markRecoveredSubmitted(intent.id, Number(intent.fence));
          continue;
        }
        if (recovered.status === 'UNKNOWN' && typeof intent.signedTransaction === 'string') {
          const result = isAdmission ? await broadcastSignedAdmissionRoleTransaction(intent.signedTransaction, approval, source) : await broadcastSignedRelayerTransaction(intent.signedTransaction, approval, source);
          const submitted = await repository.markSubmitted(intent.id, Number(intent.fence), result.hash);
          if (!submitted) throw new Error('TX_INTENT_FENCE_LOST');
          await repository.markConfirmed(intent.id, Number(intent.fence));
          processed++;
          continue;
        }
        // An absent receipt is not proof that a prior broadcast failed. Do
        // not create a second transaction with the same business intent.
        if (recovered.status === 'UNKNOWN') throw new Error('TX_INTENT_OUTCOME_UNKNOWN_NO_RESIGN');
      }
      if (typeof intent.signed_transaction === 'string') {
        const result = isAdmission ? await broadcastSignedAdmissionRoleTransaction(intent.signed_transaction, approval, source) : await broadcastSignedRelayerTransaction(intent.signed_transaction, approval, source);
        const submitted = await repository.markSubmitted(intent.id, Number(intent.fence), result.hash);
        if (!submitted) throw new Error('TX_INTENT_FENCE_LOST');
        await repository.markConfirmed(intent.id, Number(intent.fence));
        processed++;
        continue;
      }
      const encoded = encodeIntentCalldata(String(intent.action), intent.payload as Record<string, unknown>);
      const prepared = isAdmission ? await prepareAdmissionRoleTransaction(String(encoded.args[0]), Boolean(encoded.args[1]), `intent:${intent.id}:${intent.fence}`, source) : await prepareAuthorizedRelayerTransaction(encoded.functionName, encoded.args, `intent:${intent.id}:${intent.fence}`, source);
      const signerRef = isAdmission ? 'ADMISSION_ROLE' : 'RELAYER';
      if (!await repository.reserveNonce(intent.id, Number(intent.fence), prepared.nonce, signerRef)) throw new Error('TX_INTENT_NONCE_ALREADY_RESERVED');
      const signed = isAdmission ? await signAdmissionRoleTransaction(prepared, approval, source) : await signAuthorizedRelayerTransaction(prepared, approval, source);
      const signedRecord = await repository.markSigned(intent.id, Number(intent.fence), signed.hash, signed.rawTransaction, prepared.nonce);
      if (!signedRecord) throw new Error('TX_INTENT_FENCE_LOST');
      const result = isAdmission ? await broadcastSignedAdmissionRoleTransaction(signed.rawTransaction, approval, source) : await broadcastSignedRelayerTransaction(signed.rawTransaction, approval, source);
      const submitted = await repository.markSubmitted(intent.id, Number(intent.fence), result.hash);
      if (!submitted) throw new Error('TX_INTENT_FENCE_LOST');
      await repository.markConfirmed(intent.id, Number(intent.fence));
      processed++;
    } catch (error) {
      const attempts = Number(intent.attempts ?? 0);
      const nextRunAt = new Date(Date.now() + Math.min(300_000, 2 ** attempts * 1000));
      // Once a hash has been persisted, every non-terminal probe/broadcast
      // error is an unknown chain outcome. Keep the intent submitted and
      // retry the same hash; never roll the order back merely because the RPC
      // or worker crashed while the transaction may still be mined.
      if (isUnknownTransactionOutcome(error) || typeof normalizedTxHashes(intent).at(-1) === 'string') await repository.deferUnknown(intent.id, Number(intent.fence), nextRunAt);
      else await repository.markFailed(intent.id, Number(intent.fence), nextRunAt, attempts >= 5);
    }
  }
  return { claimed: claimed.length, processed };
}
