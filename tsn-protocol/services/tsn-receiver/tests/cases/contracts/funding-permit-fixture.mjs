import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

export const permitProgram = new PublicKey("tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF");
export const permitKey = byte => new PublicKey(Buffer.alloc(32, byte)).toBase58();
export const fixtureOwnerKey = createPrivateKey({
  type: "pkcs8", format: "der", key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]),
});
export const fixtureNote = "00".repeat(31) + "03";

export function signedPermitFixture(changes = {}, key = fixtureOwnerKey) {
  const owner = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);
  const terms = {
    route: "native", owner: new PublicKey(owner).toBase58(), source: permitKey(2), config: permitKey(3),
    assetEntry: permitKey(4), mint: permitKey(5), tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    target: permitKey(7), vault: permitKey(8), fundingRoot: permitKey(9), amountBaseUnits: "1000000",
    fundingNoteCommitment: fixtureNote, expiresAt: 2_000_000_000, ...changes,
  };
  const note = Buffer.from(terms.fundingNoteCommitment, "hex");
  const addresses = [
    terms.config, terms.owner, terms.source, terms.assetEntry, terms.mint, terms.tokenProgram,
    terms.target, terms.vault, terms.fundingRoot,
  ].map(address => new PublicKey(address).toBuffer());
  const [delegate] = PublicKey.findProgramAddressSync([Buffer.from("tcap:deposit-delegate:v1"), addresses[1], addresses[2], note], permitProgram);
  const args = Buffer.alloc(48);
  args.writeBigUInt64LE(BigInt(terms.amountBaseUnits));
  note.copy(args, 8);
  args.writeBigUInt64LE(BigInt(terms.expiresAt), 40);
  const digest = createHash("sha256").update(Buffer.concat([
    Buffer.from("trustlink:devnet:tcap-deposit-permit:v1\0"), permitProgram.toBuffer(), Buffer.from([0]),
    ...addresses, delegate.toBuffer(), args,
  ])).digest();
  const message = Buffer.from(`TrustLink Devnet TCAP deposit permit v1\n${new PublicKey(digest).toBase58()}`);
  return { terms, ownerSignatureB64: sign(null, message, key).toString("base64") };
}
