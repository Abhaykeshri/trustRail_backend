import { verifyAdmissionSigner } from '@trustrail/chain';

try {
  const result = await verifyAdmissionSigner();
  console.log(JSON.stringify({ signerVerification: result, broadcast: 'DISABLED' }));
  if (!result.admissionRoleGranted) { console.error(JSON.stringify({ signerVerification: 'BLOCKED', reason: 'ADMISSION_ROLE_NOT_GRANTED', governance: 'Prepare a Safe/timelock grant or signer-rotation proposal; no automatic role change was attempted.' })); process.exitCode = 1; }
} catch (error) {
  console.error(JSON.stringify({ signerVerification: 'BLOCKED', reason: error instanceof Error ? error.message : 'SIGNER_VERIFICATION_FAILED', broadcast: 'DISABLED' }));
  process.exitCode = 1;
}
