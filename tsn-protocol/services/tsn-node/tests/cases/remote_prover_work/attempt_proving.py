"""Assert loopback dispatch and exercise the held-lease callback."""


async def attempt_proving(test, _node, remote, _work, _deadline, recheck_work) -> None:
    test.assertEqual(remote.client.base_url.host, "127.0.0.1")
    await recheck_work()
