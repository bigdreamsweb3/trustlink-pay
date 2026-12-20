import { PAYMENT_AUTHORIZATION_KEYS } from "../constants";
import { assertAllowlisted } from "./assert-allowlisted";
import { assertAuthorizedFundingIngress } from "./assert-authorized-funding-ingress";

/** Accept the wallet-signed payment message and detached permit together before Node work begins. */
export function assertPaymentAuthorizationIngress(payload: Record<string, unknown>): void {
  assertAllowlisted(payload, PAYMENT_AUTHORIZATION_KEYS, "paymentAuthorization");
  assertAuthorizedFundingIngress(payload);
}
