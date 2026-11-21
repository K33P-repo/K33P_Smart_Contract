// Cardano validators are addressed by their script hash; they do not need an
// EVM-style deployment transaction. This command only derives and verifies the
// address. Publishing a reference script is a separate, optional operation.
import "dotenv/config";
import {
  validatorToAddress,
  validatorToScriptHash,
  type Network,
  type Script,
} from "@lucid-evolution/lucid";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const supportedNetworks = ["Mainnet", "Preprod", "Preview"] as const;
type SupportedNetwork = (typeof supportedNetworks)[number];

function getNetwork(): SupportedNetwork {
  const value = process.env.NETWORK || "Preprod";
  if (!supportedNetworks.includes(value as SupportedNetwork)) {
    throw new Error(`Unsupported NETWORK "${value}". Use Mainnet, Preprod, or Preview.`);
  }
  return value as SupportedNetwork;
}

function loadValidator(): { validator: Script; expectedHash: string; scriptBytes: number } {
  const blueprintPath = process.env.PLUTUS_JSON_PATH || path.resolve(__dirname, "..", "plutus.json");
  if (!fs.existsSync(blueprintPath)) {
    throw new Error(`Aiken blueprint not found at ${blueprintPath}; run aiken build first.`);
  }
  const sourcePath = path.resolve(path.dirname(blueprintPath), "validators", "combined_validator.ak");
  if (fs.existsSync(sourcePath) && fs.statSync(sourcePath).mtimeMs > fs.statSync(blueprintPath).mtimeMs) {
    throw new Error("Aiken source is newer than plutus.json; rebuild with `aiken build` before deriving an address.");
  }

  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, "utf8"));
  if (String(blueprint.preamble?.plutusVersion).toLowerCase() !== "v3") {
    throw new Error(`Expected a Plutus V3 blueprint; found ${blueprint.preamble?.plutusVersion ?? "unknown"}.`);
  }

  const entry = blueprint.validators?.find((item: { title?: string }) => item.title?.endsWith(".spend"))
    ?? blueprint.validators?.[0];
  if (!entry?.compiledCode || !entry?.hash) {
    throw new Error("Blueprint validator must include compiledCode and hash.");
  }

  const validator: Script = { type: "PlutusV3", script: entry.compiledCode };
  const computedHash = validatorToScriptHash(validator);
  if (computedHash.toLowerCase() !== String(entry.hash).toLowerCase()) {
    throw new Error(`Blueprint hash mismatch: expected ${entry.hash}, SDK computed ${computedHash}.`);
  }

  return {
    validator,
    expectedHash: computedHash,
    scriptBytes: entry.compiledCode.length / 2,
  };
}

export function getDeploymentDetails(network = getNetwork()) {
  const { validator, expectedHash, scriptBytes } = loadValidator();
  return {
    network: network as Network,
    scriptHash: expectedHash,
    scriptAddress: validatorToAddress(network, validator),
    plutusVersion: validator.type,
    scriptBytes,
  };
}

function main() {
  try {
    const details = getDeploymentDetails();
    const expectedPrefix = details.network === "Mainnet" ? "addr1" : "addr_test1";
    if (!details.scriptAddress.startsWith(expectedPrefix)) {
      throw new Error(`Derived address does not match ${details.network} (${expectedPrefix} expected).`);
    }

    console.log(`Network: ${details.network}`);
    console.log(`Validator: ${details.plutusVersion}, hash ${details.scriptHash}, ${details.scriptBytes} bytes`);
    console.log(`Script address: ${details.scriptAddress}`);
    console.log(`\nBackend env for ${details.network}:`);
    console.log(`  SCRIPT_ADDRESS=${details.scriptAddress}`);
    console.log(`  DEPOSIT_ADDRESS=${details.scriptAddress}`);
    console.log("\nNo transaction was submitted. A spending validator's address is derived from its script.");
  } catch (error) {
    console.error("Address derivation failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
