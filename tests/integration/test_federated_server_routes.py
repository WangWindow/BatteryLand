"""HTTP contract for the 联邦学习 → 服务端 controls, with a fake manager."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.api.deps import get_federated_server
from batteryland.app.config import Settings
from batteryland.federated_server.manager import RoomSnapshot
from batteryland.federated_server.service import FederatedServerView
from batteryland.providers.federated import FederatedStrategySupport

STATUS_PATH = "/api/v1/federated/server"
START_PATH = "/api/v1/federated/server/start"
STOP_PATH = "/api/v1/federated/server/stop"

ROOM = RoomSnapshot(
    room_id="room-1",
    name="demo room",
    status="failed",
    round=2,
    rounds=3,
    expected_clients=2,
    joined=2,
    best_round=1,
    failure_reason="too_few_updates",
    failure_detail="只剩一个客户端上传",
)
STRATEGY = FederatedStrategySupport(
    name="fedavg",
    parameters={},
    description="联邦平均",
)


class _FakeServer:
    def __init__(self, view: FederatedServerView) -> None:
        self.view = view
        self.started = False
        self.stopped = False

    def status(self) -> FederatedServerView:
        return self.view

    def start(self) -> None:
        self.started = True
        self.view = replace(self.view, state="running", url="http://127.0.0.1:8317", error=None)

    def stop(self) -> None:
        self.stopped = True
        self.view = replace(self.view, state="stopped", url=None, error=None, rooms=())


@pytest.fixture
def app_client(settings: Settings):
    view = FederatedServerView(
        state="failed",
        url="http://127.0.0.1:8317",
        error="联邦服务端进程已退出（退出码 2）",
        rooms=(ROOM,),
        strategies=(STRATEGY,),
    )
    server = _FakeServer(view)
    app = create_app(settings)
    app.dependency_overrides[get_federated_server] = lambda: server
    with TestClient(app) as client:
        yield client, server


def test_status_returns_the_contract_shape(app_client) -> None:
    client, _ = app_client

    response = client.get(STATUS_PATH)

    assert response.status_code == 200
    assert response.json() == {
        "code": 0,
        "message": "ok",
        "data": {
            "status": "failed",
            "url": "http://127.0.0.1:8317",
            "error": "联邦服务端进程已退出（退出码 2）",
            "rooms": [
                {
                    "room_id": "room-1",
                    "name": "demo room",
                    "status": "failed",
                    "round": 2,
                    "rounds": 3,
                    "expected_clients": 2,
                    "joined": 2,
                    "best_round": 1,
                    "failure": {
                        "reason": "too_few_updates",
                        "detail": "只剩一个客户端上传",
                    },
                }
            ],
            "strategies": [{"name": "fedavg", "description": "联邦平均"}],
        },
    }


def test_start_answers_202_with_the_running_status(app_client) -> None:
    client, server = app_client

    response = client.post(START_PATH)

    assert response.status_code == 202
    assert server.started is True
    data = response.json()["data"]
    assert data["status"] == "running"
    assert data["url"] == "http://127.0.0.1:8317"
    assert data["error"] is None


def test_stop_answers_202_with_the_stopped_status(app_client) -> None:
    client, server = app_client

    response = client.post(STOP_PATH)

    assert response.status_code == 202
    assert server.stopped is True
    assert response.json()["data"] == {
        "status": "stopped",
        "url": None,
        "error": None,
        "rooms": [],
        "strategies": [{"name": "fedavg", "description": "联邦平均"}],
    }


def test_rooms_and_strategies_are_always_present_with_empty_values(
    app_client,
) -> None:
    client, server = app_client
    server.view = FederatedServerView(
        state="stopped", url=None, error=None, rooms=(), strategies=()
    )

    payload: dict[str, Any] = client.get(STATUS_PATH).json()["data"]

    assert payload["rooms"] == []
    assert payload["strategies"] == []
