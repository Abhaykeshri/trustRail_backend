import { verifyAdmissionSigner } from '@trustrail/chain';

try {
  const result = await verifyAdmissionSigner();
  console.log(JSON.stringify({ signerVerification: result, broadcast: 'DISABLED' }));
  if (!result.admissionRoleGranted || !result.admissionSignerMatchesPermitWallet) {
    const reason = !result.admissionRoleGranted ? 'ADMISSION_ROLE_NOT_GRANTED' : 'STORED_ADMISSION_SIGNER_MISMATCH';
    console.error(JSON.stringify({ signerVerification: 'BLOCKED', reason, governance: 'Prepare a Safe/timelock configuration proposal; no automatic role or stored signer change was attempted.' }));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(JSON.stringify({ signerVerification: 'BLOCKED', reason: error instanceof Error ? error.message : 'SIGNER_VERIFICATION_FAILED', broadcast: 'DISABLED' }));
  process.exitCode = 1;
}
