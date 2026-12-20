import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tip-deploy-test-'));
const preload = path.join(temporary, 'mock-deployment.mjs');
const programImage = Buffer.alloc(64);
programImage.writeUInt32BE(0x7f454c46, 0);
programImage[4] = 2;
programImage[5] = 1;
programImage.writeUInt16LE(0xf7, 18);
programImage.writeUInt32LE(3, 48);
const imageHash = createHash('sha256').update(programImage).digest('hex');
const signerPath = path.join(temporary, `trustlink-tins_program-${imageHash}-buffer-signer.json`);
const bufferAddress = '11111111111111111111111111111112';
// Replace fetch and spawn before named builtin imports bind. No RPC/wallet/CLI
// operation is performed by these tests; the real script still constructs args.
fs.writeFileSync(preload, `
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
const programImage = Buffer.from('${programImage.toString('hex')}', 'hex');
const bufferAddress = '${bufferAddress}';
globalThis.fetch=async (_url, options) => {
  const {method, params} = JSON.parse(options.body);
  if (method === 'getAccountInfo' && params[0] === bufferAddress) {
    const data = Buffer.alloc(37 + programImage.length);
    data.writeUInt32LE(1, 0);
    data[4] = 1;
    programImage.copy(data, 37);
    return {ok:true,json:async()=>({result:{context:{slot:1},value:{
      owner:'BPFLoaderUpgradeab1e11111111111111111111111', data:[data.toString('base64'), 'base64'],
    }}})};
  }
  if (method !== 'getGenesisHash') throw new Error('Unexpected mock RPC request');
  return {ok:true,json:async()=>({result:process.env.TIP_TEST_WRONG_CLUSTER === '1' ? 'OtherGenesis' : 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'})};
};
const originalExists = fs.existsSync;
const originalRead = fs.readFileSync;
fs.existsSync = (filename) => {
  const file = String(filename);
  return file.startsWith(process.env.TRUSTLINK_AGAVE_BIN + path.sep)
    || file.startsWith(process.env.TRUSTLINK_AGAVE_DEPLOY_BIN + path.sep)
    || (file.includes(path.sep + 'v999.1' + path.sep) && ['cargo', 'cargo.exe', 'rustc', 'rustc.exe', 'Cargo.lock'].includes(path.basename(file)))
    || originalExists(filename);
};
fs.readFileSync = (filename, ...options) => {
  if (!String(filename).endsWith(path.join('target', 'deploy', 'tins_program.so'))) return originalRead(filename, ...options);
  const header = Buffer.from(programImage);
  header.writeUInt16LE(process.env.TIP_TEST_LEGACY_FORMAT === '1' ? 0x107 : 0xf7, 18);
  header.writeUInt32LE(process.env.TIP_TEST_LEGACY === '1' ? 0 : 3, 48);
  return header;
};
cp.execFileSync = (command, args) => {
  if (path.basename(command).startsWith('solana-keygen')) {
    if (args[0] === 'pubkey') return bufferAddress;
    if (args[0] === 'new') {
      const outputFlag = args.includes('-o') ? '-o' : '--outfile';
      const output = args[args.indexOf(outputFlag) + 1];
      fs.writeFileSync(output, 'test buffer signer', {mode:0o600,flag:'wx'});
      process.stdout.write('MOCK_BUFFER_CREATED\\n');
      return '';
    }
    throw new Error('Unexpected mock keygen command');
  }
  if (path.basename(command).startsWith('solana')) {
    if (args[0] === 'address') {
      if (args.some(arg => arg.endsWith('-buffer-signer.json'))) return bufferAddress;
      return process.env.TIP_TEST_WRONG_KEY === '1' ? 'UnexpectedProgram' : 'TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT';
    }
    const currentUploader = command.startsWith(process.env.TRUSTLINK_AGAVE_DEPLOY_BIN + path.sep) && process.env.TIP_TEST_OLD_UPLOAD_CLI !== '1';
    return currentUploader ? 'solana-cli 4.2.2 (client:Agave)' : 'solana-cli 3.1.12 (client:Agave)';
  }
  if (args[0] === '--help') return '    --arch <arch> [possible values: v0, v1, v2, v3, v4]';
  return 'cargo-build-sbf 4.1.0\\nplatform-tools v999.1';
};
cp.spawn=(command,args,options)=>{
  process.stdout.write('MOCK_DEPLOY_ARGS='+JSON.stringify({command,args,cwd:options.cwd,path:options.env.PATH})+'\\n');
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  queueMicrotask(()=>child.emit('spawn'));
  setTimeout(()=>{
    child.stderr.write('test upload https://rpc.example/?api-');
    child.stderr.end('key=synthetic-test-credential\\n');
    child.stdout.end('mock upload complete\\n');
    child.emit('close',process.env.TIP_TEST_FAILURE==='1'?17:0);
  },10);
  return child;
};
syncBuiltinESMExports();
`);
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

function run(overrides = {}) {
  const env = {
    ...process.env, ANCHOR_PROVIDER_URL: 'https://api.devnet.solana.com',
    TMPDIR: temporary, TEMP: temporary, TMP: temporary,
    TSN_NATIVE_SOLANA_TOOLS: '1', TRUSTLINK_AGAVE_BIN: path.join(temporary, 'isolated-agave'),
    TRUSTLINK_AGAVE_DEPLOY_BIN: path.join(temporary, 'isolated-agave-deploy'),
  };
  delete env.TRUSTLINK_DEPLOY_TRANSPORT;
  delete env.TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS;
  for (const key of Object.keys(env)) if (key.startsWith('TIP_TEST_')) delete env[key];
  Object.assign(env, overrides);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/tip-program-deploy.mjs'], { cwd: root, env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  const line = result.stdout.split('\n').find(line => line.startsWith('MOCK_DEPLOY_ARGS='));
  return { ...result, deployment: line && JSON.parse(line.slice('MOCK_DEPLOY_ARGS='.length)) };
}
function option(args, name) { return args[args.indexOf(name) + 1]; }

test('explicit QUIC/public RPC uses existing TIP identity and selected retry budget', () => {
  const result = run({ TRUSTLINK_DEPLOY_TRANSPORT: 'quic', TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS: '5' });
  assert.equal(result.status, 0);
  assert.equal(result.deployment.command, 'anchor');
  assert.equal(path.basename(result.deployment.path.split(path.delimiter)[0]), 'isolated-agave-deploy');
  const args = result.deployment.args;
  assert.ok(!args.includes('--use-quic'));
  assert.ok(!args.includes('--use-rpc'));
  assert.ok(args.includes('--verbose'));
  assert.ok(!args.includes('--skip-feature-verify'));
  assert.equal(option(args, '--provider.cluster'), 'https://api.devnet.solana.com');
  assert.equal(option(args, '--max-sign-attempts'), '5');
  assert.equal(option(args, '--program-name'), 'tins_program');
  assert.equal(option(args, '--program-keypair'), 'target/deploy/tins_program-keypair.json');
  assert.equal(option(args, '--provider.wallet'), option(args, '--upgrade-authority'));
  assert.equal(option(args, '--buffer'), signerPath);
  assert.ok(args.indexOf('--') < args.indexOf('--buffer'));
  assert.ok(args.indexOf('--') < args.indexOf('--upgrade-authority'));
  assert.match(result.stdout, /MOCK_BUFFER_CREATED/);
  assert.ok(result.stdout.includes(`tins_program upload buffer: ${bufferAddress}`));
  assert.match(result.stdout, /tins_program 100\.0% staged .*Buffer matches the ELF\. Awaiting upgrade result/);
  assert.equal(fs.existsSync(signerPath), false);
  assert.match(result.stdout, /completed successfully/);
  assert.ok(!result.stderr.includes('synthetic-test-credential'));
  assert.match(result.stderr, /\?<redacted>/);
});

test('default RPC transport and twenty signing rounds are preserved', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.ok(result.deployment.args.includes('--use-rpc'));
  assert.equal(option(result.deployment.args, '--max-sign-attempts'), '20');
});

test('invalid transport never starts a deploy command', () => {
  const result = run({ TRUSTLINK_DEPLOY_TRANSPORT: 'udp' });
  assert.notEqual(result.status, 0);
  assert.equal(result.deployment, undefined);
  assert.match(result.stderr, /must be rpc or quic/);
});

test('invalid signing-round values never start a deploy command', () => {
  for (const input of ['0', '4', '5invalid', '5.5']) {
    const result = run({ TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS: input });
    assert.notEqual(result.status, 0);
    assert.equal(result.deployment, undefined);
  }
});

test('CLI failure retains the signer for a successful retry', () => {
  const result = run({ TIP_TEST_FAILURE: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(option(result.deployment.args, '--buffer'), signerPath);
  assert.match(result.stderr, /exited with status 17/);
  assert.ok(result.stderr.includes(`Buffer signer retained at ${signerPath}`));
  assert.ok(!result.stdout.includes('completed successfully'));
  assert.equal(fs.existsSync(signerPath), true);

  const retry = run();
  assert.equal(retry.status, 0);
  assert.equal(option(retry.deployment.args, '--buffer'), signerPath);
  assert.doesNotMatch(retry.stdout, /MOCK_BUFFER_CREATED/);
  assert.equal(fs.existsSync(signerPath), false);
});

test('a stale v0 TIP artifact never starts a deploy command', () => {
  const result = run({ TIP_TEST_LEGACY: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(result.deployment, undefined);
  assert.match(result.stderr, /Expected a current-format sBPF v3 ELF/);
});

test('a stale TIP v3 header is rejected before Anchor starts', () => {
  const result = run({ TIP_TEST_LEGACY_FORMAT: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(result.deployment, undefined);
  assert.match(result.stderr, /Expected a current-format sBPF v3 ELF/);
});

test('TIP rejects a mismatched program keypair or wrong cluster before Anchor starts', () => {
  for (const invalid of ['TIP_TEST_WRONG_KEY', 'TIP_TEST_WRONG_CLUSTER']) {
    const result = run({ [invalid]: '1' });
    assert.notEqual(result.status, 0);
    assert.equal(result.deployment, undefined);
    assert.doesNotMatch(result.stdout, /MOCK_BUFFER_CREATED/);
  }
});

test('TIP stops before upload with an old Agave CLI', () => {
  const result = run({ TIP_TEST_OLD_UPLOAD_CLI: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(result.deployment, undefined);
  assert.match(result.stderr, /Devnet uploads require Agave 4\.0 or newer/);
});
