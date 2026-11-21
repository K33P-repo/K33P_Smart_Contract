import "dotenv/config";
import {
  Blockfrost,
  Constr,
  Data,
  Lucid,
  fromText,
  getAddressDetails,
  validatorToAddress,
  validatorToScriptHash,
  type Network,
  type Script,
  type UTxO,
} from "@lucid-evolution/lucid";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const depositLovelace = 2_000_000n;

function encodeAddress(address: string) {
  const details = getAddressDetails(address);
  if (!details.paymentCredential) throw new Error("Wallet address has no payment credential");

  const paymentCredential = new Constr(
    details.paymentCredential.type === "Key" ? 0 : 1,
    [details.paymentCredential.hash],
  );
  const stakeCredential = details.stakeCredential
    ? new Constr(0, [
        new Constr(0, [
          new Constr(details.stakeCredential.type === "Key" ? 0 : 1, [details.stakeCredential.hash]),
        ]),
      ])
    : new Constr(1, []);

  return new Constr(0, [paymentCredential, stakeCredential]);
}

function validateRefundUtxo(utxo: UTxO, walletAddress: string) {
  if (!utxo.datum || utxo.assets.lovelace !== depositLovelace) {
    throw new Error("Expected a 2 ADA inline-datum test deposit");
  }
  const datum = Data.from(utxo.datum);
  const identity = datum instanceof Constr && datum.index === 1 ? datum.fields[0] : undefined;
  const refund = identity instanceof Constr && identity.index === 1 ? identity.fields[0] : undefined;
  if (!(refund instanceof Constr) || refund.index !== 0 || refund.fields.length !== 4) {
    throw new Error("Existing deposit is not a RefundDatum escrow");
  }
  const [walletData, amountData, reasonData, timestampData] = refund.fields;
  if (
    walletData === undefined ||
    typeof amountData !== "bigint" ||
    reasonData === undefined ||
    typeof timestampData !== "bigint"
  ) {
    throw new Error("Existing deposit has malformed RefundDatum fields");
  }
  if (
    Data.to(walletData) !== Data.to(encodeAddress(walletAddress)) ||
    amountData !== depositLovelace ||
    Data.to(reasonData) !== Data.to(fromText("preprod integration test"))
  ) {
    throw new Error("Existing deposit does not belong to this test wallet or test datum");
  }
  return timestampData;
}

async function waitForRefundOutputs(
  lucid: Awaited<ReturnType<typeof Lucid>>,
  ownerAddress: string,
  scriptAddress: string,
  refundHash: string,
  depositHash: string,
  depositOutputIndex: number,
) {
  let ownerRefund: UTxO | undefined;
  let scriptUtxoUnspent = true;

  for (let attempt = 0; attempt < 30; attempt++) {
    const [ownerUtxos, scriptUtxos] = await Promise.all([
      lucid.utxosAt(ownerAddress),
      lucid.utxosAt(scriptAddress),
    ]);
    ownerRefund = ownerUtxos.find(
      (utxo) => utxo.txHash === refundHash && utxo.assets.lovelace === depositLovelace,
    );
    scriptUtxoUnspent = scriptUtxos.some(
      (utxo) => utxo.txHash === depositHash && utxo.outputIndex === depositOutputIndex,
    );
    if (ownerRefund && !scriptUtxoUnspent) return ownerRefund;
    if (attempt < 29) await new Promise((resolve) => setTimeout(resolve, 2_000));
  }

  if (!ownerRefund) throw new Error("Confirmed refund has no exact 2 ADA output to the owner after waiting for Blockfrost indexing");
  if (scriptUtxoUnspent) throw new Error("Refund transaction did not consume the original deposit UTxO");
  return ownerRefund;
}

function loadValidator(): Script {
  const blueprintPath = process.env.PLUTUS_JSON_PATH || path.resolve(__dirname, "..", "plutus.json");
  const sourcePath = path.resolve(path.dirname(blueprintPath), "validators", "combined_validator.ak");
  if (fs.existsSync(sourcePath) && fs.statSync(sourcePath).mtimeMs > fs.statSync(blueprintPath).mtimeMs) {
    throw new Error("Aiken source is newer than plutus.json; rebuild with `aiken build` before testing");
  }
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, "utf8"));
  if (String(blueprint.preamble?.plutusVersion).toLowerCase() !== "v3") {
    throw new Error("Expected a Plutus V3 Aiken blueprint; run aiken build first");
  }
  const entry = blueprint.validators?.find((item: { title?: string }) => item.title?.endsWith(".spend"))
    ?? blueprint.validators?.[0];
  if (!entry?.compiledCode || !entry?.hash) throw new Error("Blueprint is missing compiledCode/hash");

  const validator: Script = { type: "PlutusV3", script: entry.compiledCode };
  const actualHash = validatorToScriptHash(validator);
  if (actualHash.toLowerCase() !== String(entry.hash).toLowerCase()) {
    throw new Error(`Blueprint script hash mismatch: ${entry.hash} != ${actualHash}`);
  }
  return validator;
}

async function runPreprodRefundTest() {
  if (process.env.NETWORK !== "Preprod") {
    throw new Error("This integration test is Preprod-only. Set NETWORK=Preprod explicitly.");
  }
  if (process.env.CONFIRM_PREPROD !== "submit") {
    throw new Error("This test submits irreversible Preprod transactions. Set CONFIRM_PREPROD=submit to proceed.");
  }

  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  const seedPhrase = process.env.SEED_PHRASE?.trim();
  if (!apiKey?.startsWith("preprod")) throw new Error("A Preprod Blockfrost project key is required");
  if (!seedPhrase) throw new Error("SEED_PHRASE for a funded Preprod test wallet is required");

  const network: Network = "Preprod";
  const lucid = await Lucid(
    new Blockfrost("https://cardano-preprod.blockfrost.io/api/v0", apiKey),
    network,
  );
  const validator = loadValidator();
  const scriptAddress = validatorToAddress(network, validator);
  lucid.selectWallet.fromSeed(seedPhrase);

  const walletAddress = await lucid.wallet().address();
  const initialWalletUtxos = await lucid.wallet().getUtxos();
  const initialBalance = initialWalletUtxos.reduce(
    (sum, utxo) => sum + (utxo.assets.lovelace ?? 0n),
    0n,
  );
  let depositHash = process.env.PREPROD_DEPOSIT_TX?.trim();
  if (depositHash && !/^[0-9a-f]{64}$/i.test(depositHash)) {
    throw new Error("PREPROD_DEPOSIT_TX must be a 64-character transaction hash");
  }
  if (!depositHash && initialBalance < 10_000_000n) {
    throw new Error(`A new round trip needs at least 10 ADA before deposit; found ${Number(initialBalance) / 1_000_000} ADA`);
  }
  if (!depositHash) {
    const existingDeposits = (await lucid.utxosAt(scriptAddress)).filter((utxo) => {
      try {
        validateRefundUtxo(utxo, walletAddress);
        return true;
      } catch {
        return false;
      }
    });
    if (existingDeposits.length > 0) {
      const refs = existingDeposits.map((utxo) => `${utxo.txHash}#${utxo.outputIndex}`).join(", ");
      throw new Error(`Found existing test deposits (${refs}); set PREPROD_DEPOSIT_TX to one of them to resume instead of depositing again`);
    }
  }

  if (!depositHash) {
    const timestamp = BigInt(Math.floor(Date.now() / 1000));
    const refundDatum = new Constr(0, [
      encodeAddress(walletAddress),
      depositLovelace,
      fromText("preprod integration test"),
      timestamp,
    ]);
    const datum = Data.to(new Constr(1, [new Constr(1, [refundDatum])]));
    const depositTx = await lucid
      .newTx()
      .pay.ToContract(scriptAddress, { kind: "inline", value: datum }, { lovelace: depositLovelace })
      .addSigner(walletAddress)
      .complete();
    const depositSigned = await depositTx.sign.withWallet().complete();
    depositHash = await depositSigned.submit();
    console.log(`Preprod deposit submitted: ${depositHash}`);
  } else {
    console.log(`Reusing existing Preprod deposit: ${depositHash}`);
  }
  await lucid.awaitTx(depositHash);

  const scriptUtxo = (await lucid.utxosAt(scriptAddress)).find((utxo) => utxo.txHash === depositHash);
  if (!scriptUtxo) throw new Error(`Could not find deposit UTxO ${depositHash} at ${scriptAddress}`);
  const datumTimestamp = validateRefundUtxo(scriptUtxo, walletAddress);
  const adaOnlyWalletUtxos = (await lucid.utxosAt(walletAddress)).filter(
    (utxo) => Object.keys(utxo.assets).every((unit) => unit === "lovelace"),
  );
  const feeUtxo = adaOnlyWalletUtxos.find((utxo) => (utxo.assets.lovelace ?? 0n) >= 3_000_000n);
  const collateralUtxo = adaOnlyWalletUtxos.find(
    (utxo) =>
      (utxo.assets.lovelace ?? 0n) >= 5_000_000n &&
      (!feeUtxo || utxo.txHash !== feeUtxo.txHash || utxo.outputIndex !== feeUtxo.outputIndex),
  );
  if (!feeUtxo || !collateralUtxo) {
    throw new Error("Refund needs two distinct ADA-only test-wallet UTxOs: at least 3 ADA for fees and 5 ADA for collateral. Request another faucet output, then resume with PREPROD_DEPOSIT_TX.");
  }

  const redeemer = Data.to(new Constr(1, [
    new Constr(1, [fromText("preprod integration test")]),
  ]));
  const now = Date.now();
  if (Number(datumTimestamp) * 1000 > now) {
    throw new Error("Deposit datum timestamp is ahead of the local clock; wait briefly and retry");
  }
  const validFrom = Math.max(now - 120_000, Number(datumTimestamp) * 1000);
  const refundTx = await lucid
    .newTx()
    .collectFrom([scriptUtxo], redeemer)
    .collectFrom([feeUtxo])
    .attach.SpendingValidator(validator)
    .pay.ToAddress(walletAddress, { lovelace: depositLovelace })
    .addSigner(walletAddress)
    .validFrom(validFrom)
    .validTo(now + 120_000)
    .complete({ presetWalletInputs: [collateralUtxo] });
  const refundSigned = await refundTx.sign.withWallet().complete();
  const refundHash = await refundSigned.submit();
  console.log(`Preprod refund submitted: ${refundHash}`);
  await lucid.awaitTx(refundHash);
  await waitForRefundOutputs(
    lucid,
    walletAddress,
    scriptAddress,
    refundHash,
    depositHash,
    scriptUtxo.outputIndex,
  );
  console.log(`Deposit/refund round trip confirmed on Preprod. Script address: ${scriptAddress}`);
}

runPreprodRefundTest().catch((error: unknown) => {
  console.error("Preprod V3 integration test failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
