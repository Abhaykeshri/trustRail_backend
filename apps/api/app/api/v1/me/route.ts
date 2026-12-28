import { requestId } from '@trustrail/observability';
import { authenticateRequest } from '@trustrail/auth/request-auth';
import { createDatabase, UserRepository, WalletRepository, KycRepository } from '@trustrail/db';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const id = requestId(req.headers);
  if (req.headers.has('x-user-id')) return Response.json({ code: 'FORBIDDEN', message: 'Caller identity is established by trusted authentication only', requestId: id }, { status: 403 });
  try {
    const actor = await authenticateRequest(req);
    const { db, pool } = createDatabase();
    try {
      const user = await new UserRepository(db).byId(actor.userId);
      if (!user) throw new Error('ACCOUNT_NOT_REGISTERED');
      const wallets = await new WalletRepository(db).forUser(actor.userId);
      const kyc = await new KycRepository(db).status(actor.userId);
      return Response.json({
        id: user.id,
        subject: user.privySubject,
        role: user.role,
        status: user.status,
        riskTier: user.riskTier,
        authVersion: user.authVersion,
        wallets: wallets.map((wallet: any) => ({ id: wallet.id, address: wallet.address, chainId: wallet.chainId, admissionStatus: wallet.admissionStatus, admissionEpoch: wallet.admissionEpoch?.toString() ?? null })),
        kyc: kyc ? { caseId: kyc.case.id, status: kyc.case.status, currentRevision: kyc.case.currentRevision, approvedRevision: kyc.case.approvedRevision } : null
      }, { headers: { 'x-request-id': id } });
    } finally { await pool.end(); }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'REQUEST_FAILED';
    const status = message === 'UNAUTHENTICATED' ? 401 : message === 'ACCOUNT_SUSPENDED' || message === 'FORBIDDEN' ? 403 : message.includes('CREDENTIAL') || message.includes('DATABASE_URL') ? 503 : 500;
    return Response.json({ code: message, message: status >= 500 ? 'Request could not be completed' : message, requestId: id }, { status });
  }
}
