import { createHash } from 'node:crypto';
export type UserStatus = 'PENDING'|'APPROVED'|'SUSPENDED'|'REJECTED';
export type Role = 'USER'|'ADMIN'|'REVIEWER'|'SUPPORT';
export type Actor = { userId: string; subject: string; role: Role; status: UserStatus; authVersion: number; wallet?: string };
export interface PrivyVerifier {
  verifyAccessToken(token: string): Promise<{ subject: string; appId: string; expiresAt: number; email?: string; wallet?: string }>;
  getUser?(subject: string): Promise<{ email?: string; wallet?: string; walletChainType?: string }>;
}
export function authorize(actor: Actor | null, allowed: Role[], requireApproved = false): Actor { if (!actor) throw new Error('UNAUTHENTICATED'); if (actor.status === 'SUSPENDED') throw new Error('ACCOUNT_SUSPENDED'); if (!allowed.includes(actor.role)) throw new Error('FORBIDDEN'); if (requireApproved && actor.status !== 'APPROVED') throw new Error('KYC_APPROVAL_REQUIRED'); return actor; }
export function assertObjectOwner(actor: Actor, ownerId: string) { if (actor.userId !== ownerId && actor.role !== 'ADMIN' && actor.role !== 'REVIEWER') throw new Error('FORBIDDEN'); }
export function fingerprint(value: string, secret: string) { if (!secret) throw new Error('PII_FINGERPRINT_KEY_REQUIRED'); return createHash('sha256').update(secret).update('\0').update(value.trim().toLowerCase()).digest('hex'); }
export function suspend(actor: Actor): Actor { return { ...actor, status: 'SUSPENDED', authVersion: actor.authVersion + 1 }; }
