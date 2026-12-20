

/**
 * Decode the supplied sender key or transaction signature with the existing Base58 alphabet and leading-zero rules.
 * Input: the explicit typed parameters below. Output: Exactly the requested public-key or signature byte length.
 * Dependencies: named imports; no service/database initialization.
 * Errors: INVALID_SENDER_WALLET on invalid alphabet/length; native conversion errors propagate.
 * Verification: existing Receiver contract/coordination/recovery fixtures; individual branch coverage is unmeasured.
 */
export function decodeBase58(value: string, byteLength: 32 | 64 = 32): Buffer {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) throw new Error("INVALID_SENDER_WALLET");
    number = number * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (const character of value) if (character === "1") bytes.unshift(0); else break;
  const result = Buffer.from(bytes);
  if (result.length !== byteLength) throw new Error("INVALID_SENDER_WALLET");
  return result;
}
