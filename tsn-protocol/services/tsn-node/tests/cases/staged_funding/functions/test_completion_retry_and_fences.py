from asyncio import Event
from unittest.mock import AsyncMock, patch
import httpx
from server import runtime as node
from core.schemas.complete_funding_request import CompleteFundingRequest
from api.handlers.post_complete_funding import post_complete_funding
from fastapi import HTTPException


async def test_completion_retry_and_fences(self):
    work = {**self.work, 'status': 'FUNDING_READY', 'fundingPhase': 'AUTHORIZATION'}
    request = CompleteFundingRequest(workId=work['id'], senderPubkey=self.wallet, authorizationSignature=self.payload['senderAuthorizationSignature'],
        expectedStateVersion=work['stateVersion'], authorizationPayloadCommitment='22' * 32, senderFundingDepositTxB64=self.wire,
        senderFundingBlockhashContext=self.payload['senderFundingBlockhashContext'])
    response = httpx.Response(200, json={'work': {**work, 'stateVersion': 5, 'status': 'RECEIVED', 'fundingPhase': 'SIGNED_DEPOSIT'}})
    wake = Event()
    with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=work)), patch.object(node, '_node_verification_signing_key', return_value=self.key), \
         patch.object(node, 'receiver_request', AsyncMock(return_value=response)) as attach, \
         patch.object(node, 'solana_rpc', AsyncMock(return_value={'result': 960})) as rpc, \
         patch.object(node, '_receiver_funding_wake_event', wake), patch.object(node, 'TSN_LOCAL_FLOW_LOGS', True), \
         self.assertLogs(node.logger, 'INFO') as logs:
        self.assertFalse(wake.is_set())
        result = await post_complete_funding(node, request)
        self.assertEqual(result, {'workId': work['id'], 'stateVersion': 5, 'status': 'RECEIVED', 'fundingPhase': 'SIGNED_DEPOSIT'})
        rpc.assert_awaited_once_with('getBlockHeight', [{'commitment': 'confirmed', 'minContextSlot': 123}], timeout=4)
        self.assertEqual(attach.await_args.kwargs['json']['id'], work['id'])
        self.assertTrue(wake.is_set())
        self.assertEqual(len(logs.records), 1)
        self.assertRegex(logs.records[0].getMessage(), r"^TCAP funding attachment: work_id='offline-funding-test' owner_lookup_ms=\d+ receiver_attach_ms=\d+$")
        wake.clear()
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request.model_copy(update={'expectedStateVersion': 3}))
        self.assertEqual(error.exception.detail, 'STALE_STATE_VERSION')
        self.assertFalse(wake.is_set())
        for height in (961, 1000, 1001):
            with self.subTest(height=height):
                rpc.return_value = {'result': height}
                with self.assertRaises(HTTPException) as error:
                    await post_complete_funding(node, request)
                self.assertEqual(error.exception.status_code, 409)
                self.assertEqual(error.exception.detail, 'FUNDING_BLOCKHASH_TOO_OLD_BEFORE_ATTACHMENT')
        rpc.return_value = {'result': '960'}
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request)
        self.assertEqual(error.exception.status_code, 503)
        self.assertEqual(error.exception.detail, 'FUNDING_BLOCK_HEIGHT_UNAVAILABLE_BEFORE_ATTACHMENT')
        rpc.side_effect = HTTPException(503, 'provider RPC unavailable')
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request)
        self.assertEqual(error.exception.detail, 'FUNDING_BLOCK_HEIGHT_UNAVAILABLE_BEFORE_ATTACHMENT')
        attach.assert_awaited_once()
        self.assertFalse(wake.is_set())
    with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=self.work)), \
         patch.object(node, 'receiver_request', AsyncMock(return_value=response)) as attach, \
         patch.object(node, 'solana_rpc', AsyncMock()) as rpc, \
         patch.object(node, '_receiver_funding_wake_event', wake):
        await post_complete_funding(node, request.model_copy(update={'expectedStateVersion': 10}))
        self.assertTrue(wake.is_set())
        wake.clear()
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request.model_copy(update={'senderFundingDepositTxB64': 'different-wire'}))
        self.assertEqual(error.exception.detail, 'FUNDING_ATTACHMENT_CONFLICT')
        self.assertEqual(attach.await_count, 1)
        self.assertFalse(wake.is_set())
        for receipt in (
            httpx.Response(200, json={'work': {**self.work, 'id': 'wrong-work', 'status': 'RECEIVED'}}),
            httpx.Response(200, json={'work': {**self.work, 'authorizationPayloadCommitment': '11' * 32, 'status': 'RECEIVED'}}),
            httpx.Response(200, content='invalid receipt'),
        ):
            with self.subTest(receipt=receipt):
                attach.return_value = receipt
                with self.assertRaises(HTTPException) as error:
                    await post_complete_funding(node, request)
                self.assertEqual(error.exception.detail, 'FUNDING_ATTACHMENT_OUTCOME_UNKNOWN_CHECK_SAME_WORK')
                self.assertFalse(wake.is_set())
        attach.return_value = httpx.Response(200, json={'work': self.work})
        self.assertEqual((await post_complete_funding(node, request))['status'], 'CONFIRMED')
        rpc.assert_not_awaited()
        self.assertFalse(wake.is_set())
