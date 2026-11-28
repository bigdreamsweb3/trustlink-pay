import {
  loadTinOwnerBalanceV1,
  type LoadTinOwnerBalanceV1Params,
} from "@trustlink/tsn-sdk/tin-owner-balance";

export function formatTokenBalance(balanceBaseUnits: string, decimals: number): string {
  const units = BigInt(balanceBaseUnits);
  const scale = 10n ** BigInt(decimals);
  const whole = (units / scale).toString();
  const fraction = (units % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

// Call from the connected owner's balance view. Let the caller handle read errors.
export async function readOwnerTinBalance(input: LoadTinOwnerBalanceV1Params) {
  const balance = await loadTinOwnerBalanceV1(input);
  return {
    ...balance,
    tokenBalances: balance.tokenBalances.map(token => ({
      ...token,
      displayBalance: formatTokenBalance(token.balanceBaseUnits, token.decimals),
    })),
  };
}
