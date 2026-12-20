import test from 'node:test';
import assert from 'node:assert/strict';
import { TsnHttpClient } from '../dist/client.js';

const client = (response) => new TsnHttpClient({ baseUrl: 'https://node.invalid', fetchImpl: async () => response });

test('Node refusal reaches the app as its readable detail, not as raw JSON', async () => {
  const detail = 'This intent changed after your approval. Review the current allowance and sign the deposit permit again.';
  await assert.rejects(client(new Response(JSON.stringify({ detail }), { status: 409 })).post('/network/funding/complete', {}), error => error.message === detail);
});

test('structured FastAPI validation falls back to the status without echoing the body', async () => {
  const body = [{ loc: ['body', 'senderFundingDepositPermit'], msg: 'Field required', input: { ownerSignatureB64: 'secret' } }];
  const error = await client(new Response(JSON.stringify({ detail: body }), { status: 422 })).get('/network/funding/readiness').catch(caught => caught);
  assert.equal(error.message, 'TSN request failed (422)');
  assert.equal(error.message.includes('secret'), false);
});

test('non-JSON error pages never reach the app as markup', async () => {
  const error = await client(new Response('<html>stack trace</html>', { status: 502 })).patch('/intents/x', {}).catch(caught => caught);
  assert.equal(error.message, 'TSN request failed (502)');
});
