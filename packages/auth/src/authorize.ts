export type Actor = { userId: string; role: 'USER'|'ADMIN'|'REVIEWER'|'SUPPORT'; status: string; authVersion: number };
export function requireRole(actor: Actor | null, roles: Actor['role'][]) { if (!actor) throw new Error('UNAUTHENTICATED'); if (actor.status === 'SUSPENDED') throw new Error('ACCOUNT_SUSPENDED'); if (!roles.includes(actor.role)) throw new Error('FORBIDDEN'); return actor; }
export function requireApproved(actor: Actor | null) { if (!actor) throw new Error('UNAUTHENTICATED'); if (actor.status !== 'APPROVED') throw new Error('KYC_APPROVAL_REQUIRED'); return actor; }
