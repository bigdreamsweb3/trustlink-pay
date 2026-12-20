from asyncio import Event
from unittest.mock import AsyncMock, patch
import httpx
from server import runtime as node
from core.schemas.complete_funding_request import CompleteFundingRequest
from cases.staged_funding.functions.signed_permit_attachment import signed_permit_attachment
from api.handlers.post_complete_funding import post_complete_funding
from fastapi import HTTPException


async def test_completion_retry_and_fences(self):
    work = {**self.work, 'status': 'FUNDING_READY', 'fundingPhase': 'AUTHORIZATION'}
    permit = signed_permit_attachment(self)
    request = CompleteFundingRequest(workId=work['id'], senderPubkey=self.wallet, authorizationSignature=self.payload['senderAuthorizationSignature'],
        expectedStateVersion=work['stateVersion'], authorizationPayloadCommitment='22' * 32, senderFundingDepositPermit=permit)
    response = httpx.Response(200, json={'work': {**work, 'stateVersion': 5, 'status': 'RECEIVED', 'fundingPhase': 'SIGNED_PERMIT'}})
    wake = Event()
    with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=work)), patch.object(node, '_node_verification_signing_key', return_value=self.key), \
         patch.object(node, 'receiver_request', AsyncMock(return_value=response)) as attach, \
         patch.object(node, 'solana_rpc', AsyncMock(return_value={'result': 960})) as rpc, \
         patch.object(node, '_receiver_funding_wake_event', wake), patch.object(node, 'TSN_LOCAL_FLOW_LOGS', True), \
         self.assertLogs(node.logger, 'INFO') as logs:
        self.assertFalse(wake.is_set())
        result = await post_complete_funding(node, request)
        self.assertEqual(result, {'workId': work['id'], 'stateVersion': 5, 'status': 'RECEIVED', 'fundingPhase': 'SIGNED_PERMIT'})
        self.assertEqual(attach.await_args.kwargs['json']['id'], work['id'])
        self.assertEqual(attach.await_args.kwargs['json']['senderFundingDepositPermit'], permit.model_dump())
        self.assertTrue(wake.is_set())
        self.assertEqual(len(logs.records), 1)
        self.assertRegex(logs.records[0].getMessage(), r"^TCAP funding attachment: work_id='offline-funding-test' owner_lookup_ms=\d+ receiver_attach_ms=\d+$")
        wake.clear()
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request.model_copy(update={'expectedStateVersion': 3}))
        self.assertEqual(error.exception.detail, 'STALE_STATE_VERSION')
        self.assertFalse(wake.is_set())
        for changes in ({'amountBaseUnits': '1000001'}, {'expiresAt': permit.terms.expiresAt - 1}):
            with self.subTest(changes=changes):
                modified_permit = permit.model_copy(update={'terms': permit.terms.model_copy(update=changes)})
                with self.assertRaises(HTTPException) as error:
                    await post_complete_funding(node, request.model_copy(update={'senderFundingDepositPermit': modified_permit}))
                self.assertEqual(error.exception.status_code, 422)
                self.assertEqual(error.exception.detail, 'SIGNED_FUNDING_DIFFERS_FROM_APPROVAL_OR_READINESS_EXPIRED')
        rpc.assert_not_awaited()
        attach.assert_awaited_once()
        self.assertFalse(wake.is_set())
    attached_work = {**self.work, 'payload': {**self.payload, 'senderFundingDepositPermit': permit.model_dump()}}
    with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=attached_work)), \
         patch.object(node, 'receiver_request', AsyncMock(return_value=response)) as attach, \
         patch.object(node, 'solana_rpc', AsyncMock()) as rpc, \
         patch.object(node, '_receiver_funding_wake_event', wake):
        await post_complete_funding(node, request.model_copy(update={'expectedStateVersion': 10}))
        self.assertTrue(wake.is_set())
        wake.clear()
        with self.assertRaises(HTTPException) as error:
            different = permit.model_copy(update={'ownerSignatureB64': 'A' * 86 + '=='})
            await post_complete_funding(node, request.model_copy(update={'senderFundingDepositPermit': different}))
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
                self.assertEqual(error.exception.detail, 'The Receiver refused this deposit permit for a reason this client does not recognize. Check the funding approval before retrying.')
        self.assertFalse(wake.is_set())
