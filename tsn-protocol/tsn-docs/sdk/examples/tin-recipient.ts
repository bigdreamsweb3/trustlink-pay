import { resolveTinV1Identity } from "@trustlink/tsn-sdk/tins";

type RecipientLookup = Parameters<typeof resolveTinV1Identity>[0] & {
  tin: string;
  programId: string;
};

// Run only in a trusted backend. Keep the issuer lookup secret server-side.
export async function resolvePaymentRecipient(input: RecipientLookup) {
  const identity = await resolveTinV1Identity(input);
  if (!identity) return null;

  return {
    tin: identity.tin,
    displayName: identity.displayName,
    displayNameSource: identity.displayNameSource,
    ownerPubkeyHash: identity.ownerPubkeyHash,
    verifiedCredentials: identity.verifiedCredentials,
  };
}
