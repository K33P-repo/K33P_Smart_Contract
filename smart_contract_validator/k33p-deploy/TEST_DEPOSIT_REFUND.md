# K33P Plutus V3 Preprod Test

Cardano spending validators are addressed by their script hash; they do not need
an EVM-style deployment transaction. The address command is offline:

```sh
NETWORK=Mainnet npm run deploy:address
```

That command only derives and verifies the address. It does not send ADA or
publish a reference script.

## Build the current validator

From `smart_contract_validator/`, run `aiken build` after changing
`validators/combined_validator.ak`. Use the newly generated `plutus.json`; any
validator source change changes the script hash and therefore the address.

## Preprod round-trip test

Run from `smart_contract_validator/k33p-deploy/` in WSL. Create `.env` from
`.env.example` and set a **Preprod-only** Blockfrost key and a funded Preprod
test-wallet mnemonic. A new round trip requires at least 10 test ADA. After
deposit, the refund requires two distinct ADA-only wallet UTxOs: at least 3 ADA
for fees and 5 ADA for collateral. If the faucet gives one large UTxO, request
another faucet output to the same wallet.

```sh
NETWORK=Preprod CONFIRM_PREPROD=submit npm run test:deposit-refund
```

This deliberately submits a 2 ADA test deposit and then spends it back to the
same wallet using the Plutus V3 validator. It refuses to run unless the network
is exactly Preprod and `CONFIRM_PREPROD=submit` is explicitly set. Never use a
Mainnet key or Mainnet wallet for this test.

If the deposit is confirmed but refund submission fails, reuse that deposit
instead of depositing another 2 ADA. Set `PREPROD_DEPOSIT_TX` to the printed
deposit transaction hash when rerunning the same command; the script verifies
the inline datum belongs to the configured test wallet and will not create a
new deposit while a matching test UTxO remains unspent.

The test deposit uses the refundable escrow datum, not `SignupDatum`; it does
not prove or register a K33P identity and does not verify a ZK proof. The app's
Cardano deposit flag must remain false until this complete round trip passes.

## Mainnet readiness

The current artifact is Plutus V3, hash
`c9121fbe65082a02e7267fe2bf3d1f4d51bfbe84bd8505c70d3b6f91`, 2,204 bytes.
Its Mainnet address is
`addr1w8y3y8a7v5yz5qh8yel790earax4r0a7sj7c2pw8p5aklyg84uu0s`.
`NETWORK=Mainnet npm run deploy:address` verifies these values offline; it does
not publish a reference script or submit a Mainnet transaction.

The CLI Preprod escrow round trip has passed for this artifact. Before enabling
Mainnet deposits, the team must still rotate credentials previously exposed in
the repository, test the app's browser/CIP-30 flow on an isolated Preprod
service, and decide how identity/ZK proofs are actually verified. The current
escrow datum is not an identity signup and the validator only checks proof
length; it does not cryptographically verify a proof. Keep
`ENABLE_CARDANO_DEPOSITS=false` in Mainnet until those gates are complete.
Operator-only and automatic refunds remain disabled; the owner must sign a
refund with CIP-30.
