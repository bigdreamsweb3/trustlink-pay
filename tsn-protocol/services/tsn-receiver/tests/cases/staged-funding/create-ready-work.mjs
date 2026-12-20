import { createAuthorization } from "./create-authorization.mjs";

/** Create the permit-bearing funding work now admitted at ingress. */
export async function createReadyWork(context, id = "synthetic-staged-funding") {
  const payload = createAuthorization(id);
  const work = await context.receive({ id, kind: "AUTHORIZED_FUNDING", payload });
  return { work, payload, evidence: null, leased: null };
}
