import { readFile } from 'node:fs/promises';
import { createPublicClient, http, type Hash } from 'viem';
import { sepolia } from 'viem/chains';
import { loadEnvironment } from '@trustrail/config';

const env = loadEnvironment();
const manifestPath = `contracts/deployments/${env.CHAIN_ID}/${env.CHAIN_PROFILE}/manifest.json`;
const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { transactions: string[]; chainId: number; proxy: string; implementation: string };
const endpoints = [env.SEPOLIA_RPC_URL, env.SEPOLIA_RPC_URL_INDEPENDENT].filter(Boolean);
const reports: Array<Record<string, unknown>> = [];
for (const [index, endpoint] of endpoints.entries()) {
  const client = createPublicClient({ chain: sepolia, transport: http(endpoint) });
  const chainId = await client.getChainId();
  const receipts = await Promise.all(manifest.transactions.map((hash) => client.getTransactionReceipt({ hash: hash as Hash })));
  reports.push({ endpoint: index === 0 ? 'primary' : 'independent', chainId, receiptBlocks: receipts.map((receipt) => receipt.blockNumber.toString()), receiptStatuses: receipts.map((receipt) => receipt.status), firstDeploymentBlock: receipts.reduce((min, receipt) => receipt.blockNumber < min ? receipt.blockNumber : min, receipts[0].blockNumber).toString(), proxy: manifest.proxy, implementation: manifest.implementation });
}
const firstBlock = reports[0]?.firstDeploymentBlock;
const consistent = reports.every((report) => report.chainId === manifest.chainId && report.firstDeploymentBlock === firstBlock && (report.receiptStatuses as string[]).every((status) => status === 'success'));
console.log(JSON.stringify({ manifestPath, transactionCount: manifest.transactions.length, reports, verifiedStartBlock: firstBlock, independentRpcConfigured: Boolean(env.SEPOLIA_RPC_URL_INDEPENDENT), consistent }, null, 2));
if (!consistent) process.exitCode = 2;
