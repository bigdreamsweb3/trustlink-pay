# TSN developer handbook

Use the TSN SDK to add confidential payments with 10-digit TINs. [Install the TSN SDK](sdk/getting-started.mdx), [check TSN network status](developers/getting-started.mdx), [create a TIN](developers/create-tin.mdx), and [accept a wallet payment](sdk/payment-guide.mdx). Then [track settlement](developers/payment-intent-lifecycle.mdx), [send from a TIN balance](sdk/tin-debit.mdx), or [read an owner balance](sdk/owner-balance.mdx). The [SDK reference](sdk/api-reference.mdx) gives the TypeScript signatures, and the [service reference](api-reference/services.mdx) gives the HTTP contracts.

## Develop and validate

`docs.json` defines the navigation, logo, and colors. TypeScript examples live in `sdk/examples`. From the [full development workspace](https://github.com/bigdreamsweb3/trustlink-pay), build and verify examples with the existing commands.

```bash
npm run tsn:sdk:build
node docs/references/tooling/verify-sdk-examples.mjs
```

From this directory, run `mintlify validate` and `mintlify broken-links` with the Mintlify CLI. See the [documentation maintenance guide](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/DOCUMENTATION_MAINTENANCE.md) for source and evidence conventions. The [Laboratory record](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/laboratory/README.md) contains architecture decisions, experiments, and operating records.
