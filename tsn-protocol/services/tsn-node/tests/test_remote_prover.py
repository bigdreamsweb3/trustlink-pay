"""Discovery shell for the authenticated Node-to-Prover integration regressions."""
import unittest

from cases.remote_prover.failed import test_failed
from cases.remote_prover.handle_request import handle_request
from cases.remote_prover.lost_lease import test_lost_lease
from cases.remote_prover.recheck_work import recheck_work
from cases.remote_prover.recovery import test_recovery
from cases.remote_prover.setup import async_setup
from cases.remote_prover.timeout import test_timeout
from cases.remote_prover.verify_proof import verify_proof
from cases.remote_prover.verify_statement import verify_statement
from cases.remote_prover.wrong_proof import test_wrong_proof
from cases.remote_prover.wrong_version import test_wrong_version


class RemoteProverTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = async_setup
    handle_request = handle_request
    recheck_work = recheck_work
    verify_statement = verify_statement
    verify_proof = verify_proof
    test_failed = test_failed
    test_lost_lease = test_lost_lease
    test_recovery = test_recovery
    test_timeout = test_timeout
    test_wrong_proof = test_wrong_proof
    test_wrong_version = test_wrong_version
