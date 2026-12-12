"""The catalog and scheduler share retry, recovery and shutdown behavior."""

import asyncio
from unittest.mock import Mock, call

from batteryland.api.app import run_periodically
from batteryland.app.logging_setup import FailureReporter


def test_periodic_task_reports_failure_then_recovery_and_stops() -> None:
    failure = RuntimeError("catalog unavailable")
    failures = Mock(spec=FailureReporter)

    async def scenario() -> None:
        loop = asyncio.get_running_loop()
        stopped = asyncio.Event()
        attempts = 0

        def operation() -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise failure
            loop.call_soon_threadsafe(stopped.set)

        async with asyncio.timeout(5):
            await run_periodically(stopped, operation, interval_seconds=0, failures=failures)
        assert attempts == 2

    asyncio.run(scenario())
    assert failures.method_calls == [call.failed(failure), call.recovered()]


def test_shutdown_interrupts_the_interval_without_another_tick() -> None:
    async def scenario() -> None:
        stopped = asyncio.Event()
        failures = Mock(spec=FailureReporter)
        loop = asyncio.get_running_loop()
        failures.recovered.side_effect = lambda: loop.call_soon(stopped.set)
        operation = Mock()

        async with asyncio.timeout(5):
            await run_periodically(stopped, operation, interval_seconds=3600, failures=failures)
            # A task that starts after shutdown must skip even its first tick.
            await run_periodically(stopped, operation, interval_seconds=3600, failures=failures)
        operation.assert_called_once_with()
        failures.recovered.assert_called_once_with()
        failures.failed.assert_not_called()

    asyncio.run(scenario())
