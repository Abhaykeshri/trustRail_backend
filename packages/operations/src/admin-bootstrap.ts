export const ADMIN_BOOTSTRAP_CONFIRMATION = 'ADMIN_BOOTSTRAP';

export function parseAdminBootstrapArgs(args: string[]) {
  const userIndex = args.indexOf('--privy-user-id');
  const confirmIndex = args.indexOf('--confirm');
  const privyUserId = userIndex >= 0 ? args[userIndex + 1] : undefined;
  const confirmation = confirmIndex >= 0 ? args[confirmIndex + 1] : undefined;
  if (!privyUserId || !/^did:privy:[A-Za-z0-9]+$/.test(privyUserId)) throw new Error('PRIVY_USER_ID_REQUIRED');
  if (confirmation !== ADMIN_BOOTSTRAP_CONFIRMATION) throw new Error('EXPLICIT_BOOTSTRAP_CONFIRMATION_REQUIRED');
  return { privyUserId, confirmation };
}
