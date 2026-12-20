import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { watchDeploymentUpload } from "../lib/devnet-upload-progress.mjs";

const rpc = "https://devnet.invalid/fixture?api-key=synthetic-test-credential";
const bufferAddress = "Emqfq995FmEbJbU9izpwNchgkEuPCwfn9cgqbi7Fv5C2";
const image = Buffer.from([0x7f, 0x45, 0, 0x4c, 0x46]);
const loader = "BPFLoaderUpgradeab1e11111111111111111111111";

function account(bytes, owner = loader) {
  const metadata = Buffer.alloc(37);
  metadata.writeUInt32LE(1);
  return { owner, executable: false, data: [Buffer.concat([metadata, bytes]).toString("base64"), "base64"] };
}

function response(slot, value) {
  return { ok: true, json: async () => ({ result: { context: { slot }, value } }) };
}

function captureSamples(t) {
  const logs = [];
  t.mock.method(console, "log", line => logs.push(line));
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  return logs;
}

async function nextSample(t) {
  t.mock.timers.tick(15_000);
  await setImmediate();
}

test("upload progress reads one confirmed buffer and distinguishes exact staging from activation", async t => {
  const logs = captureSamples(t);
  const samples = [
    response(100, null),
    response(101, account(Buffer.from([0x7f, 0, 0, 0x4c, 0]))),
    response(102, account(Buffer.concat([image, Buffer.alloc(8)]))),
  ];
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, rpc);
    assert.equal(request.method, "POST");
    const { method, params } = JSON.parse(request.body);
    assert.equal(method, "getAccountInfo");
    assert.deepEqual(params, [bufferAddress, { commitment: "confirmed", encoding: "base64" }]);
    return samples[reads++];
  });
  const stop = watchDeploymentUpload({ rpc, program: "tcap", bufferAddress, image });
  t.after(stop);
  await setImmediate();
  assert.match(logs.at(-1), /buffer absent at confirmed slot 100/);
  await nextSample(t);
  assert.match(logs.at(-1), /50\.0% staged \(2\/4 matching nonzero ELF bytes, confirmed slot 101\)/);
  await nextSample(t);
  assert.match(logs.at(-1), /100\.0% staged.*Buffer matches the ELF\. Awaiting upgrade result/);
  assert.equal(reads, 3);
  stop();
  await nextSample(t);
  assert.equal(reads, 3);
});

test("watcher recovers from RPC errors and rejects conflicting buffer bytes as an exact match", async t => {
  const logs = captureSamples(t);
  const invalidOwner = account(image, "11111111111111111111111111111111");
  const responses = [
    { ok: false, status: 429 },
    response(200, invalidOwner),
    response(201, account(Buffer.from([0x7f, 0x45, 0xfe, 0x4c, 0x46]))),
  ];
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (reads === 0) {
      reads += 1;
      throw new Error(rpc);
    }
    return responses[reads++ - 1];
  });
  const stop = watchDeploymentUpload({ rpc, program: "tins_program", bufferAddress, image });
  t.after(stop);
  await setImmediate();
  assert.match(logs.at(-1), /upload progress unavailable.*Anchor running/);
  await nextSample(t);
  assert.match(logs.at(-1), /upload progress unavailable/);
  await nextSample(t);
  assert.match(logs.at(-1), /upload progress unavailable/);
  await nextSample(t);
  assert.match(logs.at(-1), /100\.0% staged.*Remaining buffer bytes differ from the ELF/);
  assert.doesNotMatch(logs.join("\n"), /synthetic-test-credential|Buffer matches the ELF/);
});

test("stopping a watcher aborts the in-flight read and suppresses future output", async t => {
  const logs = captureSamples(t);
  let requestSignal;
  let reads = 0;
  t.mock.method(globalThis, "fetch", (_url, request) => {
    reads += 1;
    requestSignal = request.signal;
    return new Promise((_, reject) => {
      requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
    });
  });
  const stop = watchDeploymentUpload({ rpc, program: "trustlink_escrow", bufferAddress, image });
  t.after(stop);
  await nextSample(t);
  assert.equal(reads, 1);
  stop();
  assert.equal(requestSignal.aborted, true);
  await nextSample(t);
  assert.equal(reads, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /upload buffer:/);
});

test("missing buffer address keeps the elapsed-time update without reading RPC", async t => {
  const logs = captureSamples(t);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected buffer RPC read"));
  const stop = watchDeploymentUpload({ rpc, program: "tsn_gpru_proof_contract", image });
  t.after(stop);
  assert.match(logs.at(-1), /upload progress unavailable.*Anchor running 0s/);
  await nextSample(t);
  assert.match(logs.at(-1), /Anchor running 15s/);
  assert.equal(fetch.mock.callCount(), 0);
});
