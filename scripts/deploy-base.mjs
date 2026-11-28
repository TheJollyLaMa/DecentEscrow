// Deploys the V1 default contract to Base mainnet and points default/config.json at it.
// Dry run (default): simulates the deployment against live Base state; nothing is sent.
// Broadcast: DEPLOYER_PRIVATE_KEY=... node scripts/deploy-base.mjs --broadcast
import fs from 'node:fs';
import { JsonRpcProvider, Wallet, Contract, keccak256, formatEther } from 'ethers';
import { compile } from './compile.mjs';

const CHAIN_ID = 8453;
const RECORD = 'default/deployment.json';
const broadcast = process.argv.includes('--broadcast');
const rpc = process.env.BASE_RPC_URL || 'https://mainnet.base.org';
const provider = new JsonRpcProvider(rpc, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
provider.pollingInterval = 3000;

compile();
const config = JSON.parse(fs.readFileSync('default/config.json'));
const artifact = JSON.parse(fs.readFileSync(`build/${config.contractName}.json`));
if (!process.env.DEPLOYER_PRIVATE_KEY) throw Error('DEPLOYER_PRIVATE_KEY is required (never commit it).');
const wallet = new Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider);

if (fs.existsSync(RECORD)) {
  const record = JSON.parse(fs.readFileSync(RECORD));
  if (record.address && await provider.getCode(record.address) !== '0x') {
    console.log(`Already deployed at ${record.address}; nothing to do.`);
    process.exit(0);
  }
}

const tx = { from: wallet.address, data: artifact.bytecode };
const runtime = await provider.call(tx);
if (runtime === '0x') throw Error('Simulated deployment returned no runtime code.');
const gas = await provider.estimateGas(tx);
const fees = await provider.getFeeData();
const balance = await provider.getBalance(wallet.address);
const cost = gas * (fees.maxFeePerGas ?? fees.gasPrice);
console.log(JSON.stringify({ contract: config.contractName, deployer: wallet.address, gas: String(gas),
  maxCostEth: formatEther(cost), balanceEth: formatEther(balance), runtimeCodeHash: keccak256(runtime) }, null, 2));
if (balance < cost) throw Error('Deployer balance is below the estimated maximum cost.');
if (!broadcast) {
  console.log('Dry run only. Re-run with --broadcast to deploy.');
  process.exit(0);
}

const sent = await wallet.sendTransaction({ data: artifact.bytecode, gasLimit: gas * 12n / 10n });
console.log(`Submitted ${sent.hash}`);
const receipt = await sent.wait(2);
if (receipt.status !== 1 || !receipt.contractAddress) throw Error(`Deployment failed: ${sent.hash}`);
const address = receipt.contractAddress;
const onchain = await provider.getCode(address);
if (keccak256(onchain) !== keccak256(runtime)) throw Error('On-chain runtime code differs from the simulation.');
const abiNames = artifact.abi.map(entry => entry.name);
let owner = null;
if (abiNames.includes('owner')) {
  owner = await new Contract(address, artifact.abi, provider).owner();
  if (owner.toLowerCase() !== wallet.address.toLowerCase()) throw Error('Unexpected owner after deployment.');
}

fs.writeFileSync(RECORD, `${JSON.stringify({
  format: 'decent-default-deployment-v1', contractName: config.contractName, chainId: CHAIN_ID, address,
  owner, deployer: wallet.address, transactionHash: sent.hash, blockNumber: receipt.blockNumber,
  compiler: artifact.compiler, runtimeCodeHash: keccak256(onchain)
}, null, 2)}\n`);
fs.writeFileSync('default/config.json', `${JSON.stringify({ ...config, mode: 'wallet', chainId: CHAIN_ID, address }, null, 2)}\n`);
console.log(`Deployed ${config.contractName} at ${address} (block ${receipt.blockNumber}).`);
provider.destroy();
