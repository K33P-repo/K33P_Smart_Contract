// backend/src/utils/lucid.js

import {
  Lucid,
  Blockfrost,
  Constr,
  addressFromHexOrBech32,
  Data,
  fromText,
  getAddressDetails,
  validatorToAddress,
  validatorToScriptHash,
} from "@lucid-evolution/lucid";
import { BlockFrostAPI } from "@blockfrost/blockfrost-js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const ownerDepositLovelace = 2_000_000n;
const ownerDepositReason = "owner-authorized-deposit";

/* ----------------------------- LUCID INITIALIZER ----------------------------- */
export const initLucid = async () => {
  const network = process.env.NETWORK || "Mainnet";
  const endpoints = {
    Mainnet: "https://cardano-mainnet.blockfrost.io/api/v0",
    Preprod: "https://cardano-preprod.blockfrost.io/api/v0",
    Preview: "https://cardano-preview.blockfrost.io/api/v0",
  };
  const keyPrefixes = { Mainnet: "mainnet", Preprod: "preprod", Preview: "preview" };
  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  if (!endpoints[network]) throw new Error(`Unsupported Cardano NETWORK: ${network}`);
  if (!apiKey?.startsWith(keyPrefixes[network])) {
    throw new Error(`BLOCKFROST_API_KEY must be a ${network} project key`);
  }
  return await Lucid(
    new Blockfrost(
      process.env.BLOCKFROST_URL || endpoints[network],
      apiKey
    ),
    network
  );
};

/* ----------------------------- LOAD PLUTUS VALIDATOR ----------------------------- */
function loadValidator() {
  const filePath = path.resolve(moduleDir, "../../../smart_contract_validator/plutus.json");
  const sourcePath = path.resolve(moduleDir, "../../../smart_contract_validator/validators/combined_validator.ak");
  if (!fs.existsSync(filePath)) {
    throw new Error(`Aiken blueprint not found at ${filePath}; run aiken build first`);
  }
  if (fs.existsSync(sourcePath) && fs.statSync(sourcePath).mtimeMs > fs.statSync(filePath).mtimeMs) {
    throw new Error("Aiken source is newer than plutus.json; rebuild with `aiken build` before using the validator");
  }
  const plutus = JSON.parse(fs.readFileSync(filePath, "utf8"));

  if (String(plutus.preamble?.plutusVersion).toLowerCase() !== "v3") {
    throw new Error("The Cardano backend requires the Aiken Plutus V3 blueprint");
  }
  const entry = plutus.validators?.find((item) => item.title?.endsWith(".spend")) ?? plutus.validators?.[0];
  if (!entry?.compiledCode || !entry?.hash) throw new Error("compiledCode/hash missing in plutus.json");

  const validator = { type: "PlutusV3", script: entry.compiledCode };
  const computedHash = validatorToScriptHash(validator);
  if (computedHash.toLowerCase() !== String(entry.hash).toLowerCase()) {
    throw new Error(`Blueprint script hash mismatch: ${entry.hash} != ${computedHash}`);
  }
  return { validator, scriptHash: computedHash };
}

/* ----------------------------- GET SCRIPT ADDRESS ----------------------------- */
export async function getScriptAddress() {
  const network = process.env.NETWORK || "Mainnet";
  const { validator } = loadValidator();
  return validatorToAddress(network, validator);
}

export function normalizeCardanoAddress(address) {
  return addressFromHexOrBech32(address).to_bech32();
}

export async function prepareOwnerDepositTx(ownerAddressInput) {
  const lucid = await initLucid();
  const network = process.env.NETWORK || "Mainnet";
  const { validator } = loadValidator();
  const ownerAddress = normalizeCardanoAddress(ownerAddressInput);
  const scriptAddress = validatorToAddress(network, validator);
  const timestamp = BigInt(Math.floor(Date.now() / 1000));
  const refundDatum = new Constr(1, [
    encodeAddress(ownerAddress),
    ownerDepositLovelace,
    fromText(ownerDepositReason),
    timestamp,
  ]);
  const inlineDatum = Data.to(new Constr(1, [new Constr(1, [refundDatum])]));
  const tx = await lucid
    .newTx()
    .pay.ToContract(scriptAddress, { kind: "inline", value: inlineDatum }, {
      lovelace: ownerDepositLovelace,
    })
    .addSigner(ownerAddress)
    .complete();

  return {
    txCbor: tx.toCBOR(),
    ownerAddress,
    network,
    depositLovelace: ownerDepositLovelace.toString(),
  };
}

export async function confirmOwnerDepositTx(txHash, ownerAddressInput) {
  if (!/^[0-9a-f]{64}$/i.test(txHash || "")) throw new Error("Invalid deposit transaction hash");
  const lucid = await initLucid();
  const network = process.env.NETWORK || "Mainnet";
  const ownerAddress = normalizeCardanoAddress(ownerAddressInput);
  const scriptAddress = await getScriptAddress();
  const confirmed = await lucid.awaitTx(txHash);
  if (!confirmed) throw new Error("Deposit transaction is not confirmed yet");

  const blockfrost = new BlockFrostAPI({
    projectId: process.env.BLOCKFROST_API_KEY.trim(),
    network: network.toLowerCase(),
  });
  const tx = await blockfrost.txsUtxos(txHash);
  const output = tx.outputs?.find((candidate) => {
    if (candidate.address !== scriptAddress || !candidate.inline_datum) return false;
    const lovelace = BigInt(
      candidate.amount?.find((asset) => asset.unit === "lovelace")?.quantity ?? "0",
    );
    if (lovelace !== ownerDepositLovelace) return false;

    try {
      const datum = decodeIdentityDatum(candidate.inline_datum);
      return datum.variant === 1 &&
        Data.to(datum.fields[0]) === Data.to(encodeAddress(ownerAddress)) &&
        BigInt(datum.fields[1]) === ownerDepositLovelace &&
        Data.to(datum.fields[2]) === Data.to(fromText(ownerDepositReason));
    } catch {
      return false;
    }
  });
  if (!output) {
    throw new Error("Confirmed transaction has no matching 2 ADA owner-refundable inline-datum output");
  }

  const outputIndex = Number(output.output_index);
  const [liveOutput] = await lucid.utxosByOutRef([{ txHash, outputIndex }]);
  if (!liveOutput || liveOutput.address !== scriptAddress || !liveOutput.datum) {
    throw new Error("The confirmed deposit output is no longer an unspent inline-datum UTxO");
  }

  return { txHash, outputIndex, lovelace: ownerDepositLovelace.toString() };
}

function decodeIdentityDatum(cbor) {
  const datum = Data.from(cbor);
  if (!(datum instanceof Constr) || datum.index !== 1 || !(datum.fields[0] instanceof Constr)) {
    throw new Error("Expected K33p IdentityDatum");
  }
  const identity = datum.fields[0];
  if (!(identity.fields[0] instanceof Constr)) throw new Error("Invalid IdentityDatum payload");
  return { variant: identity.index, fields: identity.fields[0].fields };
}

export async function fetchOwnerUtxos(ownerAddressInput) {
  const lucid = await initLucid();
  const ownerAddress = normalizeCardanoAddress(ownerAddressInput);
  const ownerAddressData = encodeAddress(ownerAddress);
  const scriptAddress = await getScriptAddress();
  const utxos = await lucid.utxosAt(scriptAddress);

  return utxos.flatMap((utxo) => {
    try {
      if (!utxo.datum) return [];
      const datum = decodeIdentityDatum(utxo.datum);
      if ((datum.variant !== 0 && datum.variant !== 1) ||
          Data.to(datum.fields[0]) !== Data.to(ownerAddressData)) return [];
      const lovelace = utxo.assets.lovelace ?? 0n;
      return [{
        txHash: utxo.txHash,
        outputIndex: utxo.outputIndex,
        lovelace: lovelace.toString(),
        amount: Number(lovelace) / 1_000_000,
        refunded: false,
      }];
    } catch {
      return [];
    }
  });
}

/* ----------------------------- REFUND TRANSACTION ----------------------------- */
/** @returns {Promise<string>} */
export async function prepareRefundTx(ownerAddressInput, outRef) {
  const lucid = await initLucid();
  const network = process.env.NETWORK || "Mainnet";
  const { validator } = loadValidator();
  const ownerAddress = addressFromHexOrBech32(ownerAddressInput).to_bech32();
  const ownerAddressData = encodeAddress(ownerAddress);

  const ref = { txHash: outRef?.txHash, outputIndex: Number(outRef?.outputIndex) };
  if (!/^[0-9a-f]{64}$/i.test(ref.txHash || "") || !Number.isInteger(ref.outputIndex) || ref.outputIndex < 0) {
    throw new Error("Invalid script UTxO reference");
  }

  const scriptAddress = validatorToAddress(network, validator);
  const [scriptUtxo] = await lucid.utxosByOutRef([ref]);
  if (!scriptUtxo || scriptUtxo.address !== scriptAddress || !scriptUtxo.datum) {
    throw new Error("The referenced UTxO is not an unspent inline-datum output at the K33P script address");
  }

  const decodedDatum = decodeIdentityDatum(scriptUtxo.datum);
  const ownerUtxos = await lucid.utxosAt(ownerAddress);
  const adaOnlyOwnerUtxos = ownerUtxos.filter((utxo) =>
    Object.keys(utxo.assets).every((unit) => unit === "lovelace")
  );
  const ownerFeeUtxo = adaOnlyOwnerUtxos.find((utxo) => utxo.assets.lovelace >= 3_000_000n);
  const collateralUtxo = adaOnlyOwnerUtxos.find(
    (utxo) =>
      utxo.assets.lovelace >= 5_000_000n &&
      (!ownerFeeUtxo || utxo.txHash !== ownerFeeUtxo.txHash || utxo.outputIndex !== ownerFeeUtxo.outputIndex),
  );
  if (!ownerFeeUtxo || !collateralUtxo) {
    throw new Error("Refund wallet needs two distinct ADA-only UTxOs: at least 3 ADA for fees and 5 ADA for collateral");
  }
  lucid.selectWallet.fromAddress(ownerAddress, [collateralUtxo]);

  let redeemerName;
  let refundLovelace;

  if (decodedDatum.variant === 0) {
    redeemerName = "ProcessSignup";
    refundLovelace = 2_000_000n;
    if (scriptUtxo.assets.lovelace !== refundLovelace) {
      throw new Error("Signup refund requires an exact 2 ADA script output");
    }
  } else if (decodedDatum.variant === 1) {
    redeemerName = "ProcessRefund";
    refundLovelace = BigInt(decodedDatum.fields[1]);
    if (refundLovelace !== scriptUtxo.assets.lovelace || refundLovelace < 2_000_000n) {
      throw new Error("Refund datum amount must equal the script UTxO value and be at least 2 ADA");
    }
  } else {
    throw new Error("This script UTxO does not contain a refundable IdentityDatum");
  }

  if (Data.to(decodedDatum.fields[0]) !== Data.to(ownerAddressData)) {
    throw new Error("Connected owner wallet does not match the wallet committed in the script datum");
  }

  const redeemerIndex = redeemerName === "ProcessSignup" ? 0 : 1;
  const redeemer = Data.to(new Constr(1, [
    new Constr(redeemerIndex, [fromText("owner-authorized-refund")]),
  ]));
  let builder = lucid
    .newTx()
    .collectFrom([scriptUtxo], redeemer)
    .attach.SpendingValidator(validator);
  builder = builder.collectFrom([ownerFeeUtxo]);

  const now = Date.now();
  const datumTimestamp = Number(decodedDatum.fields[3]);
  if (!Number.isSafeInteger(datumTimestamp) || datumTimestamp <= 0 || datumTimestamp * 1000 > now) {
    throw new Error("The datum timestamp is ahead of the local clock; retry after the network time catches up");
  }
  const validFrom = Math.max(now - 120_000, datumTimestamp * 1000);
  builder = builder
    .pay.ToAddress(ownerAddress, scriptUtxo.assets)
    .addSigner(ownerAddress)
    .validFrom(validFrom)
    .validTo(now + 5 * 60_000);

  const tx = await builder.complete({ presetWalletInputs: [collateralUtxo] });
  return {
    txCbor: tx.toCBOR(),
    ownerAddress,
    network,
    refundLovelace: refundLovelace.toString(),
    expiresAt: now + 5 * 60_000,
  };
}

export async function confirmRefundTx(txHash, ownerAddressInput, outRef) {
  if (!/^[0-9a-f]{64}$/i.test(txHash || "")) throw new Error("Invalid refund transaction hash");
  if (!/^[0-9a-f]{64}$/i.test(outRef?.txHash || "") || !Number.isInteger(Number(outRef?.outputIndex))) {
    throw new Error("Invalid script UTxO reference");
  }
  const lucid = await initLucid();
  const network = process.env.NETWORK || "Mainnet";
  const ownerAddress = addressFromHexOrBech32(ownerAddressInput).to_bech32();
  const scriptAddress = await getScriptAddress();
  const blockfrost = new BlockFrostAPI({
    projectId: process.env.BLOCKFROST_API_KEY.trim(),
    network: network.toLowerCase(),
  });

  const confirmed = await lucid.awaitTx(txHash);
  if (!confirmed) throw new Error("Refund transaction is not confirmed yet");
  const tx = await blockfrost.txsUtxos(txHash);
  const originTx = await blockfrost.txsUtxos(outRef.txHash);
  const originOutput = originTx.outputs?.find(
    (output) => Number(output.output_index) === Number(outRef.outputIndex),
  );
  if (!originOutput || originOutput.address !== scriptAddress || !originOutput.inline_datum) {
    throw new Error("The referenced output is not an inline-datum UTxO at the current K33P script address");
  }
  const originDatum = decodeIdentityDatum(originOutput.inline_datum);
  if (originDatum.variant !== 0 && originDatum.variant !== 1) {
    throw new Error("The referenced script datum is not refundable");
  }
  if (Data.to(originDatum.fields[0]) !== Data.to(encodeAddress(ownerAddress))) {
    throw new Error("Owner address does not match the wallet committed in the original script datum");
  }
  const originLovelace = BigInt(
    originOutput.amount?.find((asset) => asset.unit === "lovelace")?.quantity ?? "0",
  );
  const expectedRefund = originDatum.variant === 0 ? 2_000_000n : BigInt(originDatum.fields[1]);
  if (originLovelace !== expectedRefund || expectedRefund < 2_000_000n) {
    throw new Error("Original script output does not match its datum refund amount");
  }

  const spendsUtxo = tx.inputs?.some(
    (input) => input.tx_hash === outRef.txHash && Number(input.output_index) === Number(outRef.outputIndex),
  );
  const refundsOwner = tx.outputs?.some((output) =>
    output.address === ownerAddress &&
    BigInt(output.amount?.find((asset) => asset.unit === "lovelace")?.quantity ?? "0") === expectedRefund &&
    (originOutput.amount || []).every((asset) =>
      BigInt(output.amount?.find((returned) => returned.unit === asset.unit)?.quantity ?? "0") >= BigInt(asset.quantity)
    )
  );
  if (!spendsUtxo || !refundsOwner) {
    throw new Error("Confirmed transaction does not spend the requested script UTxO and refund its committed owner");
  }
  return true;
}

/** @returns {Promise<string>} */
export async function refundTx(_ownerAddress, _utxo) {
  throw new Error(
    "A backend-only refund is disabled. Use the owner-signed prepare/submit/confirm flow at POST /utxo/refund."
  );
}

/* ----------------------------- FETCH UTXOs BY PHONE HASH ----------------------------- */
export async function fetchUtxos(phoneHashHex) {
  const lucid = await initLucid();
  const scriptAddress = await getScriptAddress();

  const utxos = await lucid.utxosAt(scriptAddress);

  // Example filter (depending on how phone_hash is stored)
  return utxos.filter((u) => {
    try {
      const decoded = decodeIdentityDatum(u.datum);
      const userIdHex = decoded.variant === 0 ? String(decoded.fields[1]) : "";
      return userIdHex === String(phoneHashHex).replace(/^0x/i, "").toLowerCase();
    } catch (err) {
      console.error("Error parsing UTXO datum:", err);
      return false;
    }
  });
}

function encodeAddress(address) {
  const details = getAddressDetails(address);
  if (!details.paymentCredential) throw new Error("Aiken datum wallet must be a Shelley address with a payment credential");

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
