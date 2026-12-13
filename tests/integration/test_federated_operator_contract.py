"""Contract test: the operator client against the real server application.

The server application lives in this repository (``batteryland_federated.server``)
and is driven in process through ``httpx.ASGITransport``.  The test contacts no
running instance and writes nothing under ``var/``.
"""

from __future__ import annotations

import asyncio

import httpx
import numpy as np
import pytest

from batteryland.providers.deeplatform.federated.room.operator import (
    OperatorAuthenticationError,
    OperatorClient,
    OperatorConflictError,
    OperatorNotFoundError,
    RoomSpec,
    StrategySpec,
)
from batteryland_federated.rooms.manager import ServerSettings
from batteryland_federated.server.app import create_app

TOKEN = "operator-contract-token"


def _initial_model() -> bytes:
    safetensors_numpy = pytest.importorskip("safetensors.numpy")

    return safetensors_numpy.save({"weight": np.array([1.0, 2.0], dtype=np.float32)})


def test_operator_client_matches_the_real_server_contract() -> None:
    app = create_app(ServerSettings(operator_token=TOKEN))
    model = _initial_model()

    async def scenario() -> None:
        try:
            transport = httpx.ASGITransport(app=app)
            async with OperatorClient(
                "http://testserver",
                TOKEN,
                transport=transport,
            ) as operator:
                spec = RoomSpec(
                    name="operator contract",
                    rounds=2,
                    local_epochs=1,
                    expected_clients=2,
                    min_updates=2,
                    max_concurrent=2,
                    join_timeout_seconds=30.0,
                    round_timeout_seconds=60.0,
                    poll_seconds=0.05,
                    strategy=StrategySpec(name="fedavg", parameters={}),
                    evaluation={},
                )
                created = await operator.create_room(spec, model)
                assert created.status == "waiting"
                assert created.rounds == 2
                assert created.expected_clients == 2
                assert created.join_secret

                summaries = await operator.list_rooms()
                assert [summary.room_id for summary in summaries] == [created.room_id]
                assert summaries[0].status == "waiting"

                progress = await operator.progress(created.room_id)
                assert progress.status == "waiting"
                assert progress.round == 0
                assert progress.joined == []

                result = await operator.result(created.room_id)
                assert result.status == "waiting"
                assert result.strategy == "fedavg"
                assert result.completed_rounds == 0
                assert result.round_results == []

                assert await operator.last_weights(created.room_id) == model
                with pytest.raises(OperatorNotFoundError) as unavailable:
                    await operator.best_weights(created.room_id)
                assert unavailable.value.status_code == 404
                assert unavailable.value.symbol == "not_found"

                aborted = await operator.abort(created.room_id)
                assert aborted.status == "failed"
                assert aborted.failure is not None
                assert aborted.failure.reason == "aborted"

                with pytest.raises(OperatorConflictError) as conflict:
                    await operator.abort(created.room_id)
                assert conflict.value.status_code == 409
                assert conflict.value.symbol == "conflict"

            wrong_transport = httpx.ASGITransport(app=app)
            async with OperatorClient(
                "http://testserver",
                "wrong-token",
                transport=wrong_transport,
            ) as wrong:
                with pytest.raises(OperatorAuthenticationError) as refused:
                    await wrong.progress(created.room_id)
                assert refused.value.status_code == 401
                assert refused.value.symbol == "unauthorized"
        finally:
            await app.state.manager.aclose()

    asyncio.run(scenario())
