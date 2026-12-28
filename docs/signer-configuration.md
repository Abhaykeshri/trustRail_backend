# Sepolia signer configuration

The adapter uses two distinct encrypted Ethereum JSON keystores and `ethers` for decryption. It is Sepolia-only, refuses to load when trading or broadcast is enabled, and never logs passwords or private keys. `ADMISSION_SIGNER_REF` and `RELAYER_SIGNER_REF` are filesystem paths to encrypted keystore files; their passwords are separate server-side secrets.

The Admission wallet is checked against the deployed proxy’s `ADMISSION_ROLE`. The Relayer wallet must be different from the Admission wallet and must not equal the existing Safe/multisig owner in `SEPOLIA_MULTISIG`. No role is changed automatically.

## Local Windows setup

Create two encrypted JSON keystores using approved wallet tooling. The keystore file and unlock password must be kept separate. A PowerShell process-local example is:

```powershell
New-Item -ItemType Directory -Force .\secrets | Out-Null
$secure = Read-Host 'Keystore password' -AsSecureString
$env:KEYSTORE_PASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
node -e "const {Wallet}=require('ethers'); const fs=require('fs'); (async()=>{const w=Wallet.createRandom(); fs.writeFileSync('secrets/admission-sepolia.json',await w.encrypt(process.env.KEYSTORE_PASSWORD),{flag:'wx'}); console.log('encrypted keystore created')})()"
Remove-Item Env:KEYSTORE_PASSWORD
```

Repeat for the Relayer file with a different wallet and separate password. Set paths and passwords only through the current process or Windows secret management:

```powershell
$env:ADMISSION_SIGNER_REF = (Resolve-Path .\secrets\admission-sepolia.json).Path
$env:RELAYER_SIGNER_REF = (Resolve-Path .\secrets\relayer-sepolia.json).Path
$env:ADMISSION_SIGNER_PASSWORD = '<set as a protected process secret>'
$env:RELAYER_SIGNER_PASSWORD = '<set as a protected process secret>'
pnpm chain:verify-signers
Remove-Item Env:ADMISSION_SIGNER_PASSWORD,Env:RELAYER_SIGNER_PASSWORD
```

The command performs read-only checks: Sepolia chain ID, encrypted-keystore decryption, distinct addresses, Relayer != `SEPOLIA_MULTISIG`, and Admission `ADMISSION_ROLE` on the deployed proxy. It never sends a transaction. Add `secrets/` to `.gitignore`.

## Render deployment

Create these Render Secret Files:

```text
/etc/secrets/trustrail-admission-sepolia.json
/etc/secrets/trustrail-relayer-sepolia.json
```

Paste only encrypted JSON keystore contents into those files. Add protected Render environment variables:

```text
ADMISSION_SIGNER_REF=/etc/secrets/trustrail-admission-sepolia.json
RELAYER_SIGNER_REF=/etc/secrets/trustrail-relayer-sepolia.json
ADMISSION_SIGNER_PASSWORD=<Render protected secret>
RELAYER_SIGNER_PASSWORD=<Render protected secret>
CHAIN_ID=11155111
CHAIN_TRADING_ENABLED=false
CHAIN_BROADCAST_ENABLED=false
```

Run `pnpm chain:verify-signers` in a one-off Render shell. It must report `broadcast: DISABLED`. Keep signer secrets out of API responses, frontend builds, logs, and public storage. Use separate Render environment scopes/service access for Admission and Relayer secrets.

## Governance rotation

The verified ABI exposes `ADMISSION_ROLE`, `hasRole`, `grantRole`, `revokeRole`, and `setAdmissionSigner`. Inspect the current Safe/timelock governance policy and prepare a role-rotation proposal there. Do not call these methods automatically. Require explicit governance approval, simulation, and independent verification before any future broadcast approval.

### Admission rotation preparation

The read-only `pnpm chain:prepare-admission-rotation` command prepares a two-call Timelock batch. Set `NEW_ADMISSION_ADDRESS` only in the local process environment, then run:

```powershell
$env:NEW_ADMISSION_ADDRESS = '0x<new-admission-wallet-address>'
pnpm chain:prepare-admission-rotation
Remove-Item Env:NEW_ADMISSION_ADDRESS
```

The command discovers the current active `ADMISSION_ROLE` holder from on-chain role events, encodes `grantRole(ADMISSION_ROLE,new)` followed by `revokeRole(ADMISSION_ROLE,old)`, wraps both calls in `scheduleBatch`/`executeBatch`, computes the two Safe transaction hashes, and performs read-only simulations. The role changes are atomic only when the delayed `executeBatch` executes; Safe approval and Timelock scheduling remain separate steps. Current deployment inspection showed a 2-of-3 Safe, Safe as Timelock proposer/executor, and a 172800-second (48-hour) minimum delay. No signatures, private keys or broadcasts are accepted by this command.

The repository remains read-only for blockchain writes by default. No contract, role, or signer configuration is changed automatically.

## Demo-only environment private-key mode

For a local Windows demo only, set `SIGNER_MODE=private_key` and provide two different `0x`-prefixed 32-byte keys through the process environment:

```powershell
$env:SIGNER_MODE = 'private_key'
$env:ADMISSION_PRIVATE_KEY = '<0x-64-hex-demo-key>'
$env:RELAYER_PRIVATE_KEY = '<0x-64-hex-demo-key>'
$env:CHAIN_ID = '11155111'
$env:APP_ENV = 'development'
$env:CHAIN_TRADING_ENABLED = 'false'
$env:CHAIN_BROADCAST_ENABLED = 'false'
pnpm chain:verify-signers
Remove-Item Env:ADMISSION_PRIVATE_KEY,Env:RELAYER_PRIVATE_KEY
```

Private-key mode is rejected for staging and production, for non-Sepolia chain IDs, and whenever either trading or broadcast flag is enabled. Do not put these values in `.env`, source control, Render Secret Files, `NEXT_PUBLIC_*`, logs, or frontend configuration. Hosted Render must use the encrypted-keystore mode above.

The adapter also exposes read-only `signAdmissionPermit` and `prepareAuthorizedRelayerTransaction` operations. Admission signatures use the deployed proxy’s live EIP-712 domain and exact `AdmissionPermit` ABI fields. Relayer preparation accepts only the escrow settlement allowlist, simulates the call, estimates gas, enforces `RELAYER_MAX_GAS`/`RELAYER_MAX_FEE_GWEI`, obtains a pending nonce, and requires an idempotency key. It never broadcasts. Receipt verification requires destination equality, successful status, and configured confirmations.
