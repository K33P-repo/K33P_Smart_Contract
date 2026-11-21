import dotenv from 'dotenv';
dotenv.config();

const networks = {
  Mainnet: { url: 'https://cardano-mainnet.blockfrost.io/api/v0', prefix: 'mainnet' },
  Preprod: { url: 'https://cardano-preprod.blockfrost.io/api/v0', prefix: 'preprod' },
  Preview: { url: 'https://cardano-preview.blockfrost.io/api/v0', prefix: 'preview' }
};
const network = process.env.NETWORK || 'Preprod';
const config = networks[network];
const projectId = process.env.BLOCKFROST_API_KEY?.trim();
const walletAddress = process.env.WALLET_ADDRESS?.trim();
if (!config) throw new Error(`Unsupported NETWORK: ${network}`);
if (!projectId?.startsWith(config.prefix)) throw new Error(`Set a ${network} BLOCKFROST_API_KEY`);
if (!walletAddress) throw new Error('Set WALLET_ADDRESS to the public address to inspect');

const response = await fetch(`${config.url}/addresses/${encodeURIComponent(walletAddress)}/utxos`, {
  headers: { project_id: projectId }
});
if (!response.ok) throw new Error(`Blockfrost returned HTTP ${response.status}`);
const utxos = await response.json();
const lovelace = utxos.reduce((total, utxo) => {
  const amount = utxo.amount?.find((asset) => asset.unit === 'lovelace');
  return total + BigInt(amount?.quantity || '0');
}, 0n);
console.log(`Network: ${network}`);
console.log(`Address: ${walletAddress}`);
console.log(`UTXOs: ${utxos.length}`);
console.log(`ADA: ${Number(lovelace) / 1_000_000}`);
