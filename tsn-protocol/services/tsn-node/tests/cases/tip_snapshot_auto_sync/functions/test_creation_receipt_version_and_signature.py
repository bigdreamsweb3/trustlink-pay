from cases.tip_snapshot_auto_sync.data import REGISTRIES
from cases.tip_snapshot_auto_sync.functions.f003_receipt import receipt
from tip_snapshot_sync import receipt_appends


def test_creation_receipt_version_and_signature(self):
    signature, transaction = receipt(0, direct=True, version=1)
    self.assertEqual(receipt_appends(transaction, signature, 100), [(0, REGISTRIES[0][0])])

    for version in (2, '1', True):
        with self.subTest(version=version):
            signature, transaction = receipt(0, direct=True, version=version)
            with self.assertRaisesRegex(ValueError, 'TIP creation transaction version is unsupported'):
                receipt_appends(transaction, signature, 100)

    signature, transaction = receipt(0, direct=True, version=1)
    other_signature, _ = receipt(1)
    transaction['transaction']['signatures'] = [other_signature, signature]
    with self.assertRaisesRegex(ValueError, 'TIP creation transaction signature does not match history'):
        receipt_appends(transaction, signature, 100)
