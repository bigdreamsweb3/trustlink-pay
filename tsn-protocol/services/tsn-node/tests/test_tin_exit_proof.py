"""Discover offline Node exit-proof binding tests."""
import unittest

from cases.tin_exit.reject_exit_proof_inputs import test_reject_exit_proof_inputs
from cases.tin_exit.reject_exit_verifier_response import test_reject_exit_verifier_response
from cases.tin_exit.verify_exit_proof import test_verify_exit_proof


class TinExitProofTests(unittest.IsolatedAsyncioTestCase):
    test_reject_exit_proof_inputs = test_reject_exit_proof_inputs
    test_reject_exit_verifier_response = test_reject_exit_verifier_response
    test_verify_exit_proof = test_verify_exit_proof
