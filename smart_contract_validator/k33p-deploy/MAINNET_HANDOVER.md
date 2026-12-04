# K33P Cardano Mainnet handover

## Status and scope

The K33P **Cardano Plutus V3 spending validator** has completed one real,
owner-signed 2 ADA deposit and refund on Mainnet. The script address is derived
from its compiled hash: unlike an EVM contract, it needs no deployment
transaction or reference-script publication to accept a correctly constructed
output. The successful test proves this escrow path, **not** the production
backend, application signup, Midnight integration, or public deposit flow.

This record describes the tested feature worktree. This documentation-only PR
does not ship the transaction builder, wallet UI, or Render configuration.
Review and merge the corresponding application/backend changes and the
matching `smart_contract_validator/plutus.json` separately before deploying.
Do not assume that a local self-check deployed a Render service.

| Contract setting | Mainnet value |
| --- | --- |
| Validator | `combined_validator.k33p_validator.spend` (Plutus V3) |
| Reviewed script hash | `c9121fbe65082a02e7267fe2bf3d1f4d51bfbe84bd8505c70d3b6f91` |
| `SCRIPT_ADDRESS` and `DEPOSIT_ADDRESS` | `addr1w8y3y8a7v5yz5qh8yel790earax4r0a7sj7c2pw8p5aklyg84uu0s` |
| Artifact to ship with backend | `smart_contract_validator/plutus.json` |

Those two environment addresses must **both** point to the Mainnet address in
the table. Do not use the Preprod address, an old Plutus V2 address, a wallet
address, or a Midnight contract address. If the validator is rebuilt with
different compiled bytes, re-derive and review its hash/address before changing
the application configuration. Users must **not** manually transfer ADA to
the script address: the deposit transaction needs an owner-bound inline datum.

## On-chain acceptance test

The operator used a dedicated Mainnet Lace wallet (public address ending
`fxa3d`) through a short-lived localhost signer. The signer constructed
unsigned transactions using public chain data; the owner explicitly signed
and submitted each transaction in Lace. No recovery phrase was needed by the
signer or backend.

| Step | On-chain evidence |
| --- | --- |
| Deposit | [`a87bd40a7dea0f626738d6fc61fbb44cb5b812521872b3f592a081ffbf3282ce`](https://cardanoscan.io/transaction/a87bd40a7dea0f626738d6fc61fbb44cb5b812521872b3f592a081ffbf3282ce), script output `#0`: exactly 2 ADA at the address above with an inline datum committing to the owner wallet and the expected refund reason. Owner-wallet self-outputs of 3.5 and 5.5 ADA, plus change, provided refund funding. Deposit fee: 0.180637 ADA. |
| Refund | [`733b360bddbc973070d5db32947ac0c222e50e4dc59b47da4b288670c981cb2b`](https://cardanoscan.io/transaction/733b360bddbc973070d5db32947ac0c222e50e4dc59b47da4b288670c981cb2b) spends deposit `#0`; refund output `#0` returns exactly 2 ADA to the same owner wallet. Fee: 0.294118 ADA. |

Read-only Koios verification found the refund transaction confirmed at block
height `14269356`, with deposit `#0` among its inputs, a 2,000,000-lovelace
owner output, and **no remaining unspent UTxO at the script address** after
the refund. Its collateral input was distinct from its spending inputs.
The 2 ADA was recovered; network fees were spent. These public transaction
hashes are the reproducible evidence, not a claim that the backend database
recorded the test: the standalone signer did not call the app API.

## Production configuration and read-only checks

Confirm which Render blueprint the **actual** service uses: the repository
contains both `render.yaml` and `backend/render.yaml`. Configure the running
backend with:

| Setting | Release value |
| --- | --- |
| `NETWORK` | `Mainnet` |
| `BLOCKFROST_URL` | `https://cardano-mainnet.blockfrost.io/api/v0` |
| `BLOCKFROST_API_KEY` | A rotated Mainnet project key, supplied in the deployment secret manager only |
| `SCRIPT_ADDRESS` | `addr1w8y3y8a7v5yz5qh8yel790earax4r0a7sj7c2pw8p5aklyg84uu0s` |
| `DEPOSIT_ADDRESS` | Same address as `SCRIPT_ADDRESS` |
| `ENABLE_CARDANO_DEPOSITS` | `false` until the app and security gates below pass |
| `AUTO_REFUND_ENABLED` | `false`; refunds require the datum owner's wallet signature |

Do not place `SEED_PHRASE`, a wallet recovery phrase, or a private signing key
in Render, this repo, a chat, or an example command. Rotate any credential
previously exposed in files or Git history. The Cardano settings above are
separate from Midnight's deployment and credentials.

In a checkout containing the reviewed artifact, run the **offline** artifact
check from `smart_contract_validator/k33p-deploy/`:

```sh
npm run smoke:mainnet
```

In the backend's local runtime, `node cardano-selfcheck.mjs --connect` checks
network/address configuration and makes a read-only Blockfrost request using
an already configured environment. Do not paste the key into a command or
share its output if it contains secrets. The operator reported all checks
passing locally before the live test. After deployment, independently check
the deployed artifact/configuration, `GET /api/health`, and a read-only
provider lookup. `/api/health` alone proves only HTTP availability. No Render
deployment or production health check is established by this handover.

## Application release checklist

Keep public deposits disabled until the release owner verifies each item:

1. **Merge and deploy matching code and artifact.** Review the validator
   blueprint, owner-signed deposit/refund builders (including the Koios inline
   datum lookup fallback and disjoint collateral handling), transaction
   assembly, authenticated API routes, and frontend wallet flow together.
   Build the deployed backend with access to `plutus.json`; confirm its
   derived Mainnet hash and address match this record.
2. **Provision and verify production services.** Identify the actual Render
   blueprint, configure the backend's Mainnet Blockfrost key in its secret
   manager, configure the frontend API origin (`REACT_APP_API_URL_PROD`), and
   check database/authentication, CORS, service health, and provider access.
   Avoid relying on a frontend fallback URL or a local `.env` as proof of
   production configuration.
3. **Run the authenticated wallet flow end to end.** On isolated Preprod,
   then with an approved small Mainnet test, register the user's public wallet
   address, connect Lace or another CIP-30 wallet on the right network,
   prepare a 2 ADA owner-bound **inline-datum** deposit via
   `POST /api/utxo/deposit/prepare`, assemble its CIP-30 witness using
   `POST /api/utxo/assemble`, submit **through the wallet**, and confirm it
   via `POST /api/utxo/deposit/confirm`. Persist the confirmed transaction
   hash and actual output index. Prepare an owner-signed refund using
   `POST /api/utxo/refund` and confirm via
   `POST /api/utxo/refund/confirm`. These app/API steps were **not** exercised
   by the standalone Mainnet smoke test.
4. **Test failure and recovery paths.** Verify registered-wallet matching,
   wrong-network rejection, invalid/expired unsigned transactions, missing
   inline datum, insufficient fee/collateral UTxOs, and separate spending and
   collateral inputs. A witness set is **not** a complete transaction. If
   submission or confirmation is ambiguous, look up the transaction and
   script output on-chain **before** retrying; never blindly send a second
   deposit or refund. Keep a way for the owner to recover by output reference.
5. **Resolve the product/security policy.** This refundable Cardano escrow is
   not an on-chain identity registration or cryptographic ZK proof check. The
   validator's signup proof field is length-checked, and the Midnight identity
   path is separate. Agree on proof verification, account/deposit binding,
   privacy messaging, monitoring, support, and refund ownership before
   presenting a deposit as verified identity or opening deposits to users.
6. **Approve enablement deliberately.** After review of app tests,
   credentials, monitoring, and recovery, a release owner may change
   `ENABLE_CARDANO_DEPOSITS=true` for the deployed backend. Keep
   `AUTO_REFUND_ENABLED=false`. To halt new deposits, return the deposit flag
   to `false`; preserve authenticated owner refunds and on-chain recovery.

The backend deposit builder expects enough ADA for a 2 ADA script output,
wallet-paid fees, and distinct ADA-only fee/collateral UTxOs (currently at
least 3 ADA and 5 ADA respectively). The tested deposit also created 3.5 and
5.5 ADA self-outputs; with a sufficiently funded wallet the refund used a
larger change UTxO for fees. Do not present 3.5 + 5.5 ADA alone as a
guaranteed refund budget: transaction balancing and minimum change/collateral
rules vary. Collateral is not a normal payment but can be at risk on script
failure; require the wallet to show the actual transaction before approval.

The legacy manual-transfer, backend-signed, and simulated-deposit endpoints
are not substitutes for this owner-signed flow. The existing CLI integration
test remains Preprod-only; do not remove its Mainnet guard.
