const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const BUFFER_METADATA_SIZE = 37;
const SAMPLE_INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 8_000;

async function readBuffer(rpc, address, signal) {
  const response = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getAccountInfo",
      params: [address, { commitment: "confirmed", encoding: "base64" }],
    }),
    signal,
  });
  if (!response.ok) throw new Error("Buffer RPC request failed");
  const { result, error } = await response.json();
  const slot = result?.context?.slot;
  if (error || !Number.isSafeInteger(slot) || slot < 0) throw new Error("Invalid buffer RPC response");
  const account = result.value;
  if (account === null) return { slot, bytes: null };
  if (account?.owner !== UPGRADEABLE_LOADER || account.executable
      || !Array.isArray(account.data) || typeof account.data[0] !== "string" || account.data[1] !== "base64") {
    throw new Error("Invalid upload buffer account");
  }
  const bytes = Buffer.from(account.data[0], "base64");
  if (bytes.length < BUFFER_METADATA_SIZE || bytes.readUInt32LE(0) !== 1
      || bytes.toString("base64") !== account.data[0]) {
    throw new Error("Invalid upload buffer data");
  }
  return { slot, bytes: bytes.subarray(BUFFER_METADATA_SIZE) };
}

function describeBuffer({ slot, bytes }, image, total) {
  if (bytes === null) return `upload buffer absent at confirmed slot ${slot}`;
  let matching = 0;
  for (let offset = 0; offset < image.length; offset += 1) {
    if (image[offset] !== 0 && image[offset] === bytes[offset]) matching += 1;
  }
  const fraction = 100 * matching / total;
  const percent = (matching === total ? fraction : Math.min(fraction, 99.9)).toFixed(1);
  const exact = bytes.subarray(0, image.length).equals(image) && !bytes.subarray(image.length).some(byte => byte !== 0);
  const status = `${percent}% staged (${matching}/${total} matching nonzero ELF bytes, confirmed slot ${slot})`;
  if (exact) return `${status}. Buffer matches the ELF. Awaiting upgrade result`;
  if (matching === total) return `${status}. Remaining buffer bytes differ from the ELF`;
  return status;
}

export function watchDeploymentUpload({ program, rpc, bufferAddress, image }) {
  const controller = new AbortController();
  const started = Date.now();
  const total = image?.reduce((count, byte) => count + Number(byte !== 0), 0) ?? 0;
  const canReadBuffer = bufferAddress && total > 0;
  let timer;

  async function sample() {
    const sampleStarted = Date.now();
    let status = "upload progress unavailable";
    if (canReadBuffer) {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
        const snapshot = await readBuffer(rpc, bufferAddress, signal);
        status = describeBuffer(snapshot, image, total);
      } catch {
        // Observing the staging account must not affect the uploader or expose RPC credentials.
      }
    }
    if (controller.signal.aborted) return;
    const elapsedSeconds = Math.floor((Date.now() - started) / 1000);
    console.log(`[devnet] ${program} ${status} · Anchor running ${elapsedSeconds}s`);
    timer = setTimeout(sample, Math.max(0, SAMPLE_INTERVAL_MS - (Date.now() - sampleStarted)));
    timer.unref?.();
  }

  if (canReadBuffer) console.log(`[devnet] ${program} upload buffer: ${bufferAddress}`);
  void sample();

  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
