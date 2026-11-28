import hashlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from app.solana_pubkey import Pubkey
from cases.tip_snapshot_auto_sync.data import REGISTRIES, ROOTS
from gpru_crypto import BABYJUB_FIELD, poseidon_v1
from hidden_head_witness import SparseTree, hex_field
from tip_snapshot_sync import TIP, ensure_tip_snapshot
from verification.identity.decode_private_tin_route_material import decode_private_tin_route_material
from verification.identity.read_onchain_tin_tip_route import read_onchain_tin_tip_route


async def test_cold_rebuild_mixed_registry_layouts(self):
    historical_address, current_registry, _ = REGISTRIES[0]
    # The older account stores policy immediately after the ElGamal commitment.
    historical_registry = current_registry[:-97] + current_registry[-32:]
    lookup = historical_registry[8:40]
    elgamal_commitment = historical_registry[-64:-32]
    policy = historical_registry[-32:]
    historical_leaf = poseidon_v1([
        int.from_bytes(field, 'big') % BABYJUB_FIELD for field in (lookup, elgamal_commitment, policy)
    ])

    # TIP can commit canonical coordinates even when the pair is off curve.
    tin, lookup_secret = '1234567890', 'test-lookup-secret'
    sibling_lookup = hashlib.sha256(b'TSN_TIN_V1_LOOKUP' + lookup_secret.encode() + tin.encode()).digest()
    sibling_address, bump = Pubkey.find_program_address([b'tin-v1', sibling_lookup], TIP)
    _, sibling_template, _ = REGISTRIES[1]
    sibling_registry = sibling_template[:1] + bytes([bump]) + sibling_template[2:8] + sibling_lookup + sibling_template[40:]
    off_curve_coordinates = (1).to_bytes(32, 'big') * 2
    off_curve_registry = sibling_registry[:-96] + off_curve_coordinates + sibling_registry[-32:]
    sibling_key = sibling_registry[-129:-97]
    sibling_policy = sibling_registry[-32:]
    off_curve_leaf = poseidon_v1([
        int.from_bytes(field, 'big') % BABYJUB_FIELD
        for field in (sibling_lookup, sibling_key, off_curve_coordinates[:32], off_curve_coordinates[32:], sibling_policy)
    ])
    _, sibling_receipt, current_receipt = self.receipts.values()
    sibling_receipt['transaction']['message']['instructions'][0]['accounts'][3] = str(sibling_address)
    sibling_receipt['version'] = 0
    current_receipt['version'] = 1

    leaves = [historical_leaf, off_curve_leaf, REGISTRIES[2][2]]
    root = hex_field(SparseTree(32, dict(enumerate(leaves))).root)
    target = self.directory / f'tip-{root}.json'

    with self.assertRaisesRegex(ValueError, 'private TIN account .* is truncated'):
        decode_private_tin_route_material(historical_registry)
    resolver = SimpleNamespace(
        TINS_LOOKUP_SECRET=lookup_secret,
        decode_private_tin_route_material=decode_private_tin_route_material,
        get_private_tin_pda=Mock(return_value=sibling_address),
        read_tins_account_data=AsyncMock(return_value=sibling_registry),
    )
    self.assertIsNotNone(await read_onchain_tin_tip_route(resolver, tin))
    resolver.read_tins_account_data.return_value = off_curve_registry
    self.assertIsNone(await read_onchain_tin_tip_route(resolver, tin))

    with patch('cases.tip_snapshot_auto_sync.functions.f006_rpc.ROOTS', (*ROOTS[:2], root)):
        self.accounts[str(sibling_address)] = off_curve_registry
        self.accounts[historical_address] = historical_registry[:-1] + bytes([historical_registry[-1] ^ 1])
        with self.assertRaisesRegex(ValueError, 'confirmed chain root'):
            await ensure_tip_snapshot(self.directory, root, self.rpc)
        self.assertFalse(target.exists())

        self.accounts[historical_address] = historical_registry
        noncanonical_x = (BABYJUB_FIELD + 1).to_bytes(32, 'big')
        self.accounts[str(sibling_address)] = off_curve_registry[:-96] + noncanonical_x + off_curve_registry[-64:]
        with self.assertRaisesRegex(ValueError, 'TIP registry scan coordinates are not canonical fields'):
            await ensure_tip_snapshot(self.directory, root, self.rpc)
        self.assertFalse(target.exists())

        self.accounts[str(sibling_address)] = off_curve_registry
        self.assertEqual(await ensure_tip_snapshot(self.directory, root, self.rpc), {'published': True, 'routeCount': 3})
        self.assertEqual(json.loads(target.read_text()), {'version': 1, 'leaves': [str(leaf) for leaf in leaves]})
