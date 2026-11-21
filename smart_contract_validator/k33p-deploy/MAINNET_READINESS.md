# Cardano Mainnet Readiness Handoff

This document summarizes the current Cardano L1 Plutus V3 implementation, what
has been validated, and the remaining gates before a Mainnet release. It is
about the Cardano contract only; the Midnight/Compact contract is separate.

## Current Status

- The current Aiken validator builds as Plutus V3. Its script hash is
  `c9121fbe65082a02e7267fe2bf3d1f4d51bfbe84bd8505c70d3b6f91` and its size is
  2,204 bytes.
- The current Mainnet address is
  `addr1w8y3y8a7v5yz5qh8yel790earax4r0a7sj7c2pw8p5aklyg84uu0s`.
- The corresponding Preprod address is
  `addr_test1wry3y8a7v5yz5qh8yel790earax4r0a7sj7c2pw8p5aklyguagqq4`.
- These addresses are derived from the script. A spending validator does not
  need an EVM-style deployment transaction. Publishing a reference script is
  optional and has not been done.
- No Mainnet transaction has been submitted. Mainnet deposits remain disabled
  in `backend/render.yaml`.

## Changes in This Implementation

- Rebuilt the Aiken validator and blueprint as Plutus V3. Address derivation
  verifies that the blueprint hash matches the compiled script.
- Added a refundable 2 ADA escrow path using an inline datum that commits to the
  owner's Cardano address. The owner wallet signs deposits and refunds through
  CIP-30; the backend prepares transactions and confirms on-chain results but
  does not hold or use an owner signing key.
- Refund validation checks the referenced script input, owner authorization,
  timing, and exact value returned to the committed owner. Fee and collateral
  inputs are selected separately.
- Disabled legacy plain-ADA and simulated deposit paths. Deposit preparation
  and confirmation require `ENABLE_CARDANO_DEPOSITS=true`; the Render Mainnet
  configuration keeps this false.
- Kept network settings explicit: local environment examples use Preprod,
  while Render specifies Mainnet and the current Mainnet script/deposit address.
- Removed tracked signing-key and local environment files from the current
  branch tip and added ignore rules. This does not remove their contents from
  prior Git history; exposed credentials still need rotation.

## Validation Completed

- `aiken check`: 4 of 4 validator tests passed.
- `aiken build`: generated the current Plutus blueprint.
- Deployment address checks passed for both Mainnet and Preprod with the same
  script hash; these checks were offline and submitted no transactions.
- Backend TypeScript and JavaScript syntax checks passed.
- Deployment-package TypeScript check passed.
- Frontend production build passed with the repository's existing ESLint plugin
  workaround (`DISABLE_ESLINT_PLUGIN=true`).
- The owner-signed Preprod CLI escrow deposit/refund round trip was confirmed.
  Latest recorded deposit transaction:
  `efa39d6b86edfec9380584b55100d359a4cbcbc577f6c5be2cd6dd83af7f6438`;
  refund transaction:
  `e9d8248fe8d62273a6dd1ea3907f4c6f098f6f9d7c16a98848ba45a6c547a265`.

The CLI test validates the validator's refundable escrow path. It does not
validate the browser application or establish identity signup.

## Security and Product Boundaries

- The test datum is a refundable escrow datum, not a K33P identity registration.
- The `zk_proof` field is checked for its expected length; the Plutus validator
  does not cryptographically verify the proof. A proof-verification policy must
  be selected and implemented before treating deposits as identity signup.
- `AuthDatum` spending is deliberately rejected because that datum does not
  contain an owner credential. Do not use that branch without redesigning its
  authorization model.
- Automatic and operator-only refunds remain disabled. Refunds require the
  datum owner to sign with the connected Cardano wallet.
- Never put a recovery phrase or private key in Render or a tracked file.
  `Contract/.env` belongs to Midnight and is not Cardano configuration.

## Required Before Mainnet Deposits

1. **Rotate credentials.** Revoke and replace Blockfrost credentials and any
   wallet signing material that appeared in repository files or history. Use a
   dedicated Mainnet wallet. Removing files from the current branch does not
   purge Git history; coordinate any history cleanup separately.
2. **Test the application on isolated Preprod.** The CLI round trip passed, but
   the app-level browser/CIP-30 flow is still unverified. Test wallet
   connection, registered-owner matching, inline-datum deposit preparation,
   owner signing/submission, backend confirmation, and owner-signed refund.
   Use a Preprod Blockfrost key and a dedicated test account/wallet.
3. **Resolve proof semantics.** Decide whether identity proofs are verified
   cryptographically on-chain or by a clearly documented trusted verifier.
   Keep refundable escrow separate from identity signup until this is done.
4. **Rebuild and verify the release artifact.** With Aiken `v1.1.17`, run
   `aiken check` and `aiken build`; verify the blueprint hash and both network
   addresses. Any validator source change creates a new hash and new addresses.
5. **Configure Mainnet fail-closed.** Set `NETWORK=Mainnet`, the Mainnet
   Blockfrost URL and a fresh Mainnet project key, and confirm the configured
   script address matches the release artifact. Keep
   `ENABLE_CARDANO_DEPOSITS=false` until the team approves the preceding gates.
6. **Authorize a controlled smoke test.** Only after all gates pass, an owner
   may submit a small Mainnet escrow deposit and refund, verify both on-chain,
   and review the results before any user deposits are enabled.

## Team Commands

From `smart_contract_validator/`, build and test the validator:

```sh
aiken check
aiken build
```

From `smart_contract_validator/k33p-deploy/`, derive the address without
submitting a transaction:

```sh
NETWORK=Preprod npm run deploy:address
NETWORK=Mainnet npm run deploy:address
```

For the guarded Preprod transaction test and recovery procedure, see
[`TEST_DEPOSIT_REFUND.md`](./TEST_DEPOSIT_REFUND.md). The test is Preprod-only
and requires `CONFIRM_PREPROD=submit`; never adapt it to Mainnet.

## Configuration References

- [Cardano backend environment template](../../backend/.env.example)
- [Mainnet Render configuration](../../backend/render.yaml)
- [Validator source](../validators/combined_validator.ak)
- [Compiled blueprint](../plutus.json)
- [Owner-signed deposit UI](../../temp_frontend/src/pages/Deposit.js)
