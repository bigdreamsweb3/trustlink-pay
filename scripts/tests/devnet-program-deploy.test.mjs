import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(root, 'scripts/devnet-program-deploy.mjs');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'devnet-deploy-test-'));
const preload = path.join(temporary, 'mock-cli.mjs');
const primary = 'https://primary.invalid/';
const backup = 'https://backup.invalid/';
const publicDevnet = 'https://api.devnet.solana.com';
const mockBufferAddress = '11111111111111111111111111111112';
let runId = 0;

// Every child command is intercepted before the wrapper imports named builtins.
// Fixture files are the only real files the wrapper reads. Neither Solana tools,
// network requests, wallet operations nor checkout mutations occur in this suite.
fs.writeFileSync(preload, String.raw`
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const originalExists = fs.existsSync;
fs.existsSync = (filename) => {
  const file = String(filename);
  return file.startsWith(process.env.TRUSTLINK_AGAVE_BIN + path.sep)
    || file.startsWith(process.env.TRUSTLINK_AGAVE_DEPLOY_BIN + path.sep)
    || (file.includes(path.sep + 'v999.1' + path.sep) && /(?:rustc|cargo)(?:\.exe)?$|Cargo\.lock$/.test(file))
    || originalExists(filename);
};
fs.symlinkSync = (source, destination) => fs.copyFileSync(source, destination);
const realSetTimeout = globalThis.setTimeout;
let uploaderRunning = false;
globalThis.setTimeout = (callback, delay, ...args) =>
  realSetTimeout(callback, uploaderRunning ? delay : 0, ...args);
Atomics.wait = () => 'timed-out';


const scenario = process.env.DEPLOY_TEST_SCENARIO || 'success';
const attempts = new Map();
let uploads = 0;
const goodGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const bufferAddress = '${mockBufferAddress}';
const option = (args, name) => args[args.indexOf(name) + 1];
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const fail = (stderr) => ({ status: 1, stdout: '', stderr });
const transient = (kind, rpc) => ({
  dns: 'Error: RPC request error: cluster version query failed: error sending request for url (' + rpc + '): dns error: failed to lookup address information: Name or service not known',
  rate: 'Error: RPC request error: HTTP status client error (429 Too Many Requests) for url (' + rpc + ')',
  server: 'Error: RPC request error: HTTP status server error (503 Service Unavailable) for url (' + rpc + ')',
  timeout: 'Error: RPC request error: operation timed out while sending request to ' + rpc,
})[kind];

globalThis.fetch = async (endpoint, options) => {
  const { method, params } = JSON.parse(options.body);
  if (!uploaderRunning || method !== 'getAccountInfo' || params[0] !== bufferAddress) {
    throw new Error('Unexpected network access in offline deployment test');
  }
  fs.appendFileSync(process.env.DEPLOY_TEST_RECORD, JSON.stringify({
    command: 'getAccountInfo', args: params, endpoint, upload: uploads,
  }) + '\n');
  const context = { slot: 500 + uploads };
  if (scenario !== 'recover_upload') return { ok: true, json: async () => ({ result: { context, value: null } }) };
  const artifact = fs.readFileSync('tsn-protocol/programs/tcap/target/deploy/tcap.so');
  const buffer = Buffer.alloc(37 + artifact.length);
  buffer.writeUInt32LE(1);
  buffer[4] = 1;
  buffer.fill(1, 5, 37);
  artifact.copy(buffer, 37, 0, uploads === 1 ? 19 : artifact.length);
  const value = {
    owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
    executable: false,
    data: [buffer.toString('base64'), 'base64'],
  };
  return { ok: true, json: async () => ({ result: { context, value } }) };
};

cp.spawnSync = (rawCommand, rawArgs, options = {}) => {
  const command = path.basename(rawCommand).replace(/\.exe$/, '');
  const args = rawArgs;
  const record = { command, args, rawCommand, rawArgs, cwd: options.cwd, env: {
    ANCHOR_PROVIDER_URL: options.env?.ANCHOR_PROVIDER_URL,
    ANCHOR_WALLET: options.env?.ANCHOR_WALLET,
    SOLANA_WALLET: options.env?.SOLANA_WALLET,
    RUSTC_BOOTSTRAP: options.env?.RUSTC_BOOTSTRAP,
    WSLENV: options.env?.WSLENV,
    PATH: options.env?.PATH,
  } };
  fs.appendFileSync(process.env.DEPLOY_TEST_RECORD, JSON.stringify(record) + '\n');
  const rpc = option(args, '--url');
  const attemptKey = command + ' ' + args.slice(0, 2).join(' ') + ' ' + rpc;
  const count = (attempts.get(attemptKey) || 0) + 1;
  attempts.set(attemptKey, count);
  const onPrimary = rpc === process.env.DEPLOY_TEST_PRIMARY;

  if (['npm', 'solana-keygen', 'chmod', 'rm', 'wsl'].includes(command)) return ok();
  if (command === 'cargo-build-sbf') {
    if (args[0] === '--version') return ok('cargo-build-sbf 4.1.0\nplatform-tools v999.1');
    if (args[0] === '--help') return ok('    --arch <arch> [possible values: v0, v1, v2, v3, v4]');
    const built = path.join(option(args, '--sbf-out-dir'), 'tcap.so');
    fs.copyFileSync(path.join(options.cwd, 'target/deploy/tcap.so'), built);
    const header = Buffer.alloc(64);
    header.writeUInt32BE(0x7f454c46, 0); header[4] = 2; header[5] = 1;
    header.writeUInt16LE(scenario === 'old_v3_format' ? 0x107 : 0xf7, 18);
    header.writeUInt32LE(scenario === 'v0_build' ? 0 : 3, 48);
    const fd = fs.openSync(built, 'r+');
    fs.writeSync(fd, header); fs.closeSync(fd);
    return ok();
  }
  if (command === 'anchor' && args[0] === 'deploy') {
    uploads += 1;
    if (scenario === 'elf_rejected') return fail('ELF error: Failed to parse ELF file: invalid file header');
    if (scenario === 'recover_upload' && uploads === 1) return fail('Blockhash expired. Upload failed.');
    if (scenario === 'uploads_fail') return fail('Blockhash expired. Upload failed.');
    return ok('Program Id: tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF');
  }
  if (command !== 'solana') throw new Error('Unexpected CLI command: ' + command);
  if (args[0] === '--version') {
    const stale = rawCommand.startsWith(process.env.TRUSTLINK_AGAVE_DEPLOY_BIN + path.sep) && scenario === 'old_upload_cli';
    return ok(stale ? 'solana-cli 3.1.12 (client:Agave)' : 'solana-cli 4.2.2 (client:Agave)');
  }
  if (args[0] === 'address') {
    if (path.basename(option(args, '-k')) !== 'tcap-keypair.json') return ok(bufferAddress);
    return ok(scenario === 'wrong_program' ? 'WrongProgramIdentity' : 'tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF');
  }
  if (args[0] === 'genesis-hash') {
    if (scenario === 'wrong_genesis' || (scenario === 'backup_wrong_genesis' && !onPrimary)) return ok('MainnetOrOtherClusterGenesis');
    if ((scenario === 'primary_genesis_dns' && onPrimary) || scenario === 'all_genesis_dns') return fail(transient('dns', rpc));
    if (scenario === 'primary_genesis_transport' && onPrimary) return fail('Error: error sending request for url (' + rpc + ')');
    if (scenario === 'genesis_spawn_timeout' && onPrimary) return { status: null, error: Object.assign(new Error('spawn solana ETIMEDOUT for ' + rpc), { code: 'ETIMEDOUT', spawnargs: args }) };
    if (scenario === 'backup_wrong_genesis' && onPrimary) return fail(transient('dns', rpc));
    if (scenario === 'genesis_auth') return fail('Error: RPC request error: HTTP status client error (401 Unauthorized) for url (' + rpc + ')');
    if (scenario === 'primary_capacity_dns') return ok(goodGenesis);
    return ok(goodGenesis);
  }
  if (args[0] === 'program' && args[1] === 'show') {
    if (uploads) {
      if (scenario === 'post_show_dns') return fail(transient('dns', rpc));
      if (scenario === 'post_show_malformed') return ok('Program Id: tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF\n');
    } else {
      if (scenario === 'primary_capacity_dns' && onPrimary) return fail(transient('dns', rpc));
      if (scenario.startsWith('capacity_retry_') && count === 1) return fail(transient(scenario.slice('capacity_retry_'.length), rpc));
      if (scenario === 'capacity_auth') return fail('Error: RPC request error: HTTP status client error (403 Forbidden) for url (' + rpc + ')');
      if (scenario === 'capacity_permanent') return fail('Error: Account is not an executable program');
      if (scenario === 'capacity_numeric_512') return fail('Error: invalid account data: expected 512 bytes');
      if (scenario === 'capacity_numeric_429') return fail('Error: invalid account data: record 429 has no program owner');
      if (scenario === 'capacity_tls') return fail('Error: RPC request error: error sending request for url (' + rpc + '): invalid peer certificate: UnknownIssuer');
      if (scenario === 'capacity_malformed') return ok('Program Id: tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF\n');
      if (scenario === 'initial_deploy') return fail('Error: Unable to find the account ' + 'tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF');
    }
    const length = scenario === 'small_capacity' || (scenario === 'primary_capacity_dns' && process.env.DEPLOY_TEST_SMALL_CAPACITY === '1') ? 1000000 : 1636352;
    return ok('Program Id: tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF\nData Length: ' + length + ' bytes\n');
  }
  if (args[0] === 'program' && args[1] === 'extend') return ok();
  throw new Error('Unexpected Solana command: ' + args.join(' '));
};
cp.spawn = (command, args, options) => {
  const result = cp.spawnSync(command, args, options);
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  setImmediate(() => {
    uploaderRunning = true;
    child.emit('spawn');
    setImmediate(() => {
      child.stdout.end(result.stdout ? result.stdout + '\n' : '');
      child.stderr.end(result.stderr ? result.stderr + '\n' : '');
      child.emit('exit', result.status);
      uploaderRunning = false;
      child.emit('close', result.status);
    });
  });
  return child;
};
cp.execFileSync = (command, args, options) => {
  const result = cp.spawnSync(command, args, options);
  if (result.status) throw Object.assign(new Error('Mock CLI failure'), result);
  return result.stdout;
};
syncBuiltinESMExports();
`);

test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

function run({ scenario = 'success', env: overrides = {}, configuredRpc = primary, automaticBuffer = false, operation = 'deploy', requested = 'tcap', wsl = false, useDefaultReadAttempts = false, importOnly = false } = {}) {
  const fixture = path.join(temporary, `run-${++runId}`);
  const workspace = path.join(fixture, 'tsn-protocol/programs/tcap');
  const artifactDirectory = path.join(workspace, 'target/deploy');
  fs.mkdirSync(artifactDirectory, { recursive: true });
  const wallet = path.join(fixture, "wallet owner's fixture.json");
  const buffer = path.join(fixture, 'fixture-buffer.json');
  fs.writeFileSync(wallet, '[0]');
  fs.writeFileSync(buffer, '[0]');
  const legacyBuffer = path.join(fixture, 'trustlink-tcap-buffer-signer.json');
  fs.writeFileSync(legacyBuffer, '[0]');
  fs.writeFileSync(path.join(artifactDirectory, 'tcap-keypair.json'), '[0]');
  fs.writeFileSync(path.join(workspace, 'Anchor.toml'), `[provider]\ncluster = "${configuredRpc}"\nwallet = "${wallet.replaceAll('\\', '/')}"\n`);
  fs.writeFileSync(path.join(workspace, 'Cargo.lock'), 'version = 3\n');
  const artifact = fs.openSync(path.join(artifactDirectory, 'tcap.so'), 'w');
  fs.ftruncateSync(artifact, 1617120);
  fs.closeSync(artifact);
  const record = path.join(fixture, 'commands.jsonl');
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith('TRUSTLINK_DEPLOY_') || ['ANCHOR_PROVIDER_URL', 'ANCHOR_WALLET', 'SOLANA_RPC_URL', 'SOLANA_WALLET', 'NODE_OPTIONS'].includes(name)) delete env[name];
  }
  Object.assign(env, {
    TSN_NATIVE_SOLANA_TOOLS: wsl ? '0' : '1',
    TRUSTLINK_AGAVE_BIN: path.join(fixture, 'isolated-agave'),
    TRUSTLINK_AGAVE_DEPLOY_BIN: path.join(fixture, 'isolated-agave-deploy'),
    TMPDIR: fixture, TMP: fixture, TEMP: fixture,
    TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '1',
    TRUSTLINK_DEPLOY_RECOVERY_ROUNDS: '1',
    DEPLOY_TEST_RECORD: record,
    DEPLOY_TEST_SCENARIO: scenario,
    DEPLOY_TEST_PRIMARY: configuredRpc,
  }, automaticBuffer ? {} : { TRUSTLINK_DEPLOY_BUFFER_SIGNER: buffer }, overrides);
  if (useDefaultReadAttempts) delete env.TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS;
  const args = ['--import', pathToFileURL(preload).href, ...(importOnly
    ? ['--input-type=module', '--eval', `await import(${JSON.stringify(pathToFileURL(script).href)})`]
    : [script, operation, requested])];
  const result = spawnSync(process.execPath, args, {
    cwd: fixture, env, encoding: 'utf8', timeout: 10000,
  });
  assert.ifError(result.error);
  const calls = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  return { ...result, calls, wallet, buffer, legacyBuffer, fixture, output: `${result.stdout}\n${result.stderr}` };
}

function option(args, name) { return args[args.indexOf(name) + 1]; }
function solanaCalls(result, first, second) {
  return result.calls.filter(call => call.command === 'solana' && call.args[0] === first && (!second || call.args[1] === second));
}
function uploads(result) { return result.calls.filter(call => call.command === 'anchor' && call.args[0] === 'deploy'); }
function writes(result) {
  return result.calls.filter(call => ['anchor', 'solana-keygen', 'chmod', 'rm'].includes(call.command) || (call.command === 'solana' && call.args[0] === 'program' && call.args[1] === 'extend'));
}
function succeeds(result) { assert.equal(result.status, 0, result.output); }
function failsWithoutWrites(result) {
  assert.notEqual(result.status, 0, result.output);
  assert.deepEqual(writes(result), []);
}
function allRpcCalls(result) { return result.calls.filter(call => call.args.includes('--url') || call.args.includes('--provider.cluster')); }
function rpc(call) { return option(call.args, call.command === 'anchor' ? '--provider.cluster' : '--url'); }

test('workspace RPC remains primary despite generic SDK environment URLs', () => {
  const result = run({ env: { ANCHOR_PROVIDER_URL: 'https://sdk.invalid/', SOLANA_RPC_URL: 'https://other.invalid/' } });
  succeeds(result);
  assert.ok(allRpcCalls(result).every(call => rpc(call) === primary));
  assert.equal(solanaCalls(result, 'genesis-hash').length, 1);
  assert.equal(uploads(result).length, 1);
  assert.equal(option(uploads(result)[0].args, '--program-name'), 'tcap');
  assert.equal(option(uploads(result)[0].args, '--program-keypair'), 'target/deploy/tcap-keypair.json');
  assert.equal(option(uploads(result)[0].args, '--max-len'), '1636352');
  assert.equal(option(uploads(result)[0].args, '--max-sign-attempts'), '20');
  assert.ok(uploads(result)[0].args.includes('--use-rpc'));
});

test('dedicated deployment RPC override intentionally supersedes workspace and generic URLs', () => {
  const explicit = 'https://explicit.invalid/';
  const result = run({ env: { TRUSTLINK_DEPLOY_RPC_URL: explicit, ANCHOR_PROVIDER_URL: 'https://sdk.invalid/' } });
  succeeds(result);
  assert.ok(allRpcCalls(result).every(call => rpc(call) === explicit));
  assert.equal(path.resolve(option(uploads(result)[0].args, '--provider.wallet')), path.resolve(result.wallet));
});

test('unavailable primary genesis read selects and verifies public Devnet backup', () => {
  const result = run({ scenario: 'primary_genesis_dns' });
  succeeds(result);
  const checks = solanaCalls(result, 'genesis-hash');
  assert.deepEqual(checks.map(call => option(call.args, '--url')), [primary, publicDevnet]);
  assert.ok(solanaCalls(result, 'program', 'show').every(call => option(call.args, '--url') === publicDevnet));
  assert.equal(rpc(uploads(result)[0]), publicDevnet);
});

test('three configured read attempts precede provider fallback', () => {
  const result = run({ scenario: 'primary_genesis_dns', env: { TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '3', TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: backup } });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [primary, primary, primary, backup]);
});

test('default read budget performs three primary attempts before backup', () => {
  const result = run({ scenario: 'primary_genesis_dns', useDefaultReadAttempts: true });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [primary, primary, primary, publicDevnet]);
});

test('bare Agave genesis transport error retries before selecting a verified backup', () => {
  const rpc = 'https://primary.invalid/?api-key=transport-fixture-secret';
  const result = run({ scenario: 'primary_genesis_transport', configuredRpc: rpc, useDefaultReadAttempts: true });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [rpc, rpc, rpc, publicDevnet]);
  assert.equal(option(uploads(result)[0].args, '--provider.cluster'), publicDevnet);
  assert.ok(!result.output.includes('transport-fixture-secret'));
});

test('a hostname containing 401 remains eligible for DNS retries and verified backup', () => {
  const rpc = 'https://401.provider.invalid/';
  const result = run({ scenario: 'primary_genesis_dns', configuredRpc: rpc, env: { TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '3' } });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [rpc, rpc, rpc, publicDevnet]);
});

test('capacity-read DNS failure verifies backup and retains it for extension, upload and postcheck', () => {
  const result = run({ scenario: 'primary_capacity_dns', env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: backup, DEPLOY_TEST_SMALL_CAPACITY: '1' } });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [primary, backup]);
  const extension = solanaCalls(result, 'program', 'extend');
  assert.equal(extension.length, 1);
  assert.equal(option(extension[0].args, '--url'), backup);
  assert.equal(rpc(uploads(result)[0]), backup);
  assert.equal(option(solanaCalls(result, 'program', 'show').at(-1).args, '--url'), backup);
  assert.equal(option(uploads(result)[0].args, '--max-len'), '1683456');
});

for (const kind of ['dns', 'rate', 'server', 'timeout']) {
  test(`transient ${kind} capacity error retries the same provider before fallback`, () => {
    const result = run({ scenario: `capacity_retry_${kind}`, env: { TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '3' } });
    succeeds(result);
    assert.equal(solanaCalls(result, 'genesis-hash').length, 1);
    assert.equal(solanaCalls(result, 'program', 'show').length, 3);
    assert.ok(allRpcCalls(result).every(call => rpc(call) === primary));
    assert.equal(uploads(result).length, 1);
  });
}

test('explicitly disabled provider fallback aborts unavailable reads before creating a buffer', () => {
  const result = run({ scenario: 'primary_genesis_dns', automaticBuffer: true, env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: 'none', TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '3' } });
  failsWithoutWrites(result);
  assert.equal(solanaCalls(result, 'genesis-hash').length, 3);
  assert.ok(allRpcCalls(result).every(call => rpc(call) === primary));
});

test('unavailable backup also aborts before any transaction or buffer operation', () => {
  const result = run({ scenario: 'all_genesis_dns', automaticBuffer: true, env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: backup } });
  failsWithoutWrites(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [primary, backup]);
});

for (const scenario of ['genesis_auth', 'capacity_auth', 'capacity_permanent', 'capacity_numeric_512', 'capacity_numeric_429', 'capacity_tls']) {
  test(`${scenario} is not treated as provider unavailability or an initial deployment`, () => {
    const result = run({ scenario, automaticBuffer: true, env: { TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: '3' } });
    failsWithoutWrites(result);
    assert.equal(solanaCalls(result, 'genesis-hash').length, 1);
    assert.ok(allRpcCalls(result).every(call => rpc(call) === primary));
    assert.equal(solanaCalls(result, 'program', 'show').length, scenario === 'genesis_auth' ? 0 : 1);
  });
}

test('wrong primary genesis never starts capacity inspection, buffer creation or upload', () => {
  const result = run({ scenario: 'wrong_genesis', automaticBuffer: true });
  failsWithoutWrites(result);
  assert.equal(solanaCalls(result, 'genesis-hash').length, 1);
  assert.equal(solanaCalls(result, 'program', 'show').length, 0);
  assert.match(result.output, /Devnet|genesis/i);
});

test('backup must also identify Devnet before any deployment writes', () => {
  const result = run({ scenario: 'backup_wrong_genesis', automaticBuffer: true, env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: backup } });
  failsWithoutWrites(result);
  assert.deepEqual(solanaCalls(result, 'genesis-hash').map(call => option(call.args, '--url')), [primary, backup]);
  assert.equal(solanaCalls(result, 'program', 'show').length, 0);
});

test('malformed existing-account capacity is rejected before extending or uploading', () => {
  const result = run({ scenario: 'capacity_malformed', automaticBuffer: true });
  failsWithoutWrites(result);
  assert.equal(solanaCalls(result, 'program', 'show').length, 1);
  assert.match(result.output, /capacity.*pars/i);
});

test('genuine missing-account result retains initial deployment and verifies program keypair', () => {
  const result = run({ scenario: 'initial_deploy' });
  succeeds(result);
  assert.deepEqual(solanaCalls(result, 'address').map(call => option(call.args, '-k')),
    ['target/deploy/tcap-keypair.json', result.buffer]);
  assert.equal(uploads(result).length, 1);
  assert.equal(option(uploads(result)[0].args, '--max-len'), '1683456');
  assert.equal(solanaCalls(result, 'program', 'extend').length, 0);
  assert.match(result.output, /initial deployment|not deployed/i);
});

test('transport recovery reuses one signer and provider across RPC and QUIC upload attempts', () => {
  const result = run({ scenario: 'recover_upload' });
  succeeds(result);
  const calls = uploads(result);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].args.includes('--use-rpc'));
  assert.ok(!calls[1].args.includes('--use-quic'));
  assert.ok(!calls[1].args.includes('--use-rpc'));
  assert.deepEqual(calls.map(call => option(call.args, '--buffer')), [result.buffer, result.buffer]);
  assert.deepEqual(calls.map(rpc), [primary, primary]);
  assert.ok(calls.every(call => call.args.filter(arg => arg === '--buffer').length === 1));
  assert.deepEqual(solanaCalls(result, 'address').slice(1).map(call => option(call.args, '-k')),
    [result.buffer, result.buffer]);
  const reads = result.calls.filter(call => call.command === 'getAccountInfo');
  assert.deepEqual(reads.map(call => call.upload), [1, 2]);
  assert.ok(reads.every(call => call.endpoint === primary && call.args[0] === mockBufferAddress));
  assert.match(result.output, /87\.5% staged \(7\/8 matching nonzero ELF bytes, confirmed slot 501\)/);
  assert.match(result.output, /100\.0% staged \(8\/8 matching nonzero ELF bytes, confirmed slot 502\)/);
});

test('a local ELF rejection stops retries and keeps the buffer signer', () => {
  const result = run({ scenario: 'elf_rejected', automaticBuffer: true });
  assert.notEqual(result.status, 0);
  assert.equal(uploads(result).length, 1);
  assert.match(result.output, /ELF rejected/);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 0);
});

test('exhausted upload recovery retains signer and reports chain state as unverified', () => {
  const result = run({ scenario: 'uploads_fail', automaticBuffer: true });
  assert.notEqual(result.status, 0);
  assert.equal(uploads(result).length, 2);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 0);
  assert.ok(!result.output.includes('The existing program was not replaced'));
  assert.match(result.output, /unverified|unknown|inspect|verify|reconcile/i);
});

test('post-deploy read failure preserves automatic signer and distinguishes upload success from verification', () => {
  const result = run({ scenario: 'post_show_dns', automaticBuffer: true });
  assert.notEqual(result.status, 0);
  assert.equal(uploads(result).length, 1);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 0);
  assert.match(result.output, /succeeded|success/i);
  assert.match(result.output, /verification.*incomplete|could not.*verif|not.*verified/i);
  assert.ok(!result.output.includes('flow completed'));
});

test('malformed post-deploy output retains signer and reports incomplete verification', () => {
  const result = run({ scenario: 'post_show_malformed', automaticBuffer: true });
  assert.notEqual(result.status, 0);
  assert.equal(uploads(result).length, 1);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 0);
  assert.match(result.output, /verification is incomplete/i);
});

test('automatic buffer cleanup follows successful post-deploy verification', () => {
  const result = run({ automaticBuffer: true });
  succeeds(result);
  const cleanup = result.calls.findIndex(call => call.command === 'rm');
  const finalShow = result.calls.findLastIndex(call => call.command === 'solana' && call.args[0] === 'program' && call.args[1] === 'show');
  assert.ok(cleanup > finalShow);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 1);
});

test('operator-supplied buffer signer is retained after successful deployment', () => {
  const result = run();
  succeeds(result);
  assert.equal(option(uploads(result)[0].args, '--buffer'), result.buffer);
  assert.equal(result.calls.filter(call => call.command === 'rm').length, 0);
});

test('incorrect program keypair identity aborts before any RPC deployment writes', () => {
  const result = run({ scenario: 'wrong_program', automaticBuffer: true });
  failsWithoutWrites(result);
  assert.equal(uploads(result).length, 0);
  assert.match(result.output, /expected|keypair/i);
});

test('read-attempt configuration accepts only complete integers in the documented range', () => {
  for (const value of ['0', '6', '1extra', '1.5', '-1']) {
    const result = run({ env: { TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS: value } });
    failsWithoutWrites(result);
    assert.match(result.output, /TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS/);
  }
});

test('invalid recovery-round configuration aborts before any build or CLI operation', () => {
  for (const value of ['0', '6', '1extra', '1.5', '-1']) {
    const result = run({ scenario: 'small_capacity', automaticBuffer: true, env: { TRUSTLINK_DEPLOY_RECOVERY_ROUNDS: value } });
    failsWithoutWrites(result);
    assert.deepEqual(result.calls, []);
    assert.match(result.output, /TRUSTLINK_DEPLOY_RECOVERY_ROUNDS/);
  }
});

test('malformed signing-attempt values never create a buffer, extend or upload', () => {
  for (const value of ['5junk', '5.5']) {
    const result = run({ scenario: 'small_capacity', automaticBuffer: true, env: { TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS: value } });
    failsWithoutWrites(result);
    assert.equal(solanaCalls(result, 'genesis-hash').length, 0);
    assert.match(result.output, /TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS/);
  }
});

test('invalid requested target exits without invoking build or deploy commands', () => {
  const result = run({ requested: 'unsupported' });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls, []);
});

test('importing the wrapper has no build, deployment or RPC side effects', () => {
  const result = run({ importOnly: true });
  succeeds(result);
  assert.deepEqual(result.calls, []);
  assert.equal(result.stdout, '');
});

test('RPC credentials are redacted from logs and captured failure diagnostics', () => {
  const credentialRpc = 'https://synthetic-user:synthetic-password@primary.invalid/private-synthetic-token?api-key=synthetic-query-credential&token=synthetic-second-credential';
  const result = run({ scenario: 'primary_genesis_dns', configuredRpc: credentialRpc, env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: 'none' } });
  failsWithoutWrites(result);
  for (const secret of ['synthetic-user', 'synthetic-password', 'private-synthetic-token', 'synthetic-query-credential', 'synthetic-second-credential']) {
    assert.ok(!result.output.includes(secret), `Credential ${secret} leaked through wrapper output`);
  }
  assert.match(result.output, /redacted/);
  assert.equal(option(solanaCalls(result, 'genesis-hash')[0].args, '--url'), credentialRpc);
});

test('spawn timeout diagnostics redact RPC credentials and omit raw spawn arguments', () => {
  const credentialRpc = 'https://primary.invalid/private-synthetic-token?api-key=synthetic-query-credential';
  const result = run({ scenario: 'genesis_spawn_timeout', configuredRpc: credentialRpc, env: { TRUSTLINK_DEPLOY_RPC_FALLBACK_URL: 'none' } });
  failsWithoutWrites(result);
  assert.match(result.output, /ETIMEDOUT/);
  assert.ok(!result.output.includes('private-synthetic-token'));
  assert.ok(!result.output.includes('synthetic-query-credential'));
  assert.ok(!result.output.includes('spawnargs'));
});

test('Windows forwards the entire command and arguments to WSL once', { skip: process.platform !== 'win32' }, () => {
  const result = run({ wsl: true, operation: 'build' });
  succeeds(result);
  assert.equal(result.calls.length, 1);
  const forwarded = result.calls[0];
  assert.equal(forwarded.rawCommand, 'wsl.exe');
  assert.equal(option(forwarded.rawArgs, '--cd'), result.fixture);
  assert.deepEqual(forwarded.rawArgs.slice(-3), [script, 'build', 'tcap']);
  assert.ok(forwarded.rawArgs.includes('--exec'));
  assert.match(forwarded.env.WSLENV, /(?:^|:)TRUSTLINK_AGAVE_BIN\/up(?:$|:)/);
  assert.match(forwarded.env.WSLENV, /(?:^|:)TRUSTLINK_AGAVE_DEPLOY_BIN\/up(?:$|:)/);
});

test('Anchor uses the selected upload CLI with feature verification enabled', () => {
  const result = run();
  succeeds(result);
  const build = result.calls.find(call => call.command === 'cargo-build-sbf' && call.args.includes('--manifest-path'));
  assert.equal(path.basename(path.dirname(build.rawCommand)), 'isolated-agave');
  for (const call of allRpcCalls(result).filter(call => call.command === 'solana')) {
    assert.equal(path.basename(path.dirname(call.rawCommand)), 'isolated-agave-deploy');
  }
  const [upload] = uploads(result);
  assert.equal(path.basename(upload.env.PATH.split(path.delimiter)[0]), 'isolated-agave-deploy');
  assert.ok(upload.args.indexOf('--') < upload.args.indexOf('--max-len'));
  assert.ok(!upload.args.includes('--skip-feature-verify'));
});

test('a stale Agave upload CLI is rejected before any RPC or buffer operation', () => {
  const result = run({ scenario: 'old_upload_cli', automaticBuffer: true });
  failsWithoutWrites(result);
  assert.match(result.output, /Devnet uploads require Agave 4\.0 or newer/);
  assert.deepEqual(allRpcCalls(result), []);
});

test('build mode targets v3 and uses the bundled standard library when needed', () => {
  const result = run({ operation: 'build', scenario: 'old_upload_cli' });
  succeeds(result);
  const build = result.calls.find(call => call.command === 'cargo-build-sbf' && call.args.includes('--manifest-path'));
  assert.equal(option(build.args, '--arch'), 'v3');
  assert.ok(build.args.includes('--no-rustup-override'));
  assert.ok(build.args.includes('--locked'));
  assert.ok(build.args.includes('-Zbuild-std=std,panic_abort'));
  assert.equal(build.env.RUSTC_BOOTSTRAP, '1');
  assert.deepEqual(allRpcCalls(result), []);
  assert.ok(result.calls.some(call => call.command === 'npm' && call.args.includes('--build-only')));
});

for (const scenario of ['v0_build', 'old_v3_format']) {
  test(scenario + ' is rejected before any RPC or buffer operation', () => {
    const result = run({ scenario, automaticBuffer: true });
    failsWithoutWrites(result);
    assert.match(result.output, /Expected a current-format sBPF v3 ELF/);
    assert.deepEqual(allRpcCalls(result), []);
  });
}

test('a v3 deploy keeps the legacy buffer signer and selects an artifact-specific signer', () => {
  const result = run({ automaticBuffer: true });
  succeeds(result);
  const signer = option(uploads(result)[0].args, '--buffer');
  assert.notEqual(signer, result.legacyBuffer);
  assert.match(path.basename(signer), /^trustlink-tcap-[0-9a-f]{64}-buffer-signer\.json$/);
  assert.ok(fs.existsSync(result.legacyBuffer));
});
