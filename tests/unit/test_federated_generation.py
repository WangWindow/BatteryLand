import pytest

from batteryland.common.errors import DomainError
from batteryland.datasets.federated.generation import FederatedMember, generate_clients


def members(prefix: str, count: int, source: str) -> list[FederatedMember]:
    return [FederatedMember(f"{prefix}{index}.pkl", source) for index in range(count)]


def files(clients: list[dict]) -> list[str]:
    return sorted(file_name for client in clients for file_name in client["files"])


def test_random_split_is_deterministic_and_partitions_the_train_members() -> None:
    population = [FederatedMember(f"{index}.pkl", "demo") for index in range(10)]

    result = generate_clients(
        population,
        method="random",
        client_count=3,
        ratio=None,
        alpha=None,
        seed=7,
    )

    assert result == generate_clients(
        list(reversed(population)),
        method="random",
        client_count=3,
        ratio=None,
        alpha=None,
        seed=7,
    )
    assert [len(client["files"]) for client in result] == [4, 3, 3]
    assert files(result) == sorted(member.file_name for member in population)
    assert len(set(files(result))) == 10


def test_random_split_requires_enough_members_and_two_clients() -> None:
    population = [FederatedMember("a.pkl", "demo")]
    with pytest.raises(DomainError, match="fewer train members"):
        generate_clients(
            population, method="random", client_count=2, ratio=None, alpha=None, seed=1
        )
    with pytest.raises(DomainError, match="two clients"):
        generate_clients(
            [FederatedMember("a.pkl", "demo"), FederatedMember("b.pkl", "demo")],
            method="random",
            client_count=1,
            ratio=None,
            alpha=None,
            seed=1,
        )


def test_by_dataset_uses_one_named_client_per_source() -> None:
    population = [
        FederatedMember("a2.pkl", "alpha"),
        FederatedMember("a1.pkl", "alpha"),
        FederatedMember("b1.pkl", "beta"),
        FederatedMember("c1.pkl", "gamma"),
    ]

    result = generate_clients(
        population,
        method="by_dataset",
        client_count=None,
        ratio=None,
        alpha=None,
        seed=3,
    )

    assert result == [
        {"name": "alpha", "files": ["a1.pkl", "a2.pkl"]},
        {"name": "beta", "files": ["b1.pkl"]},
        {"name": "gamma", "files": ["c1.pkl"]},
    ]
    assert files(result) == ["a1.pkl", "a2.pkl", "b1.pkl", "c1.pkl"]
    assert result == generate_clients(
        list(reversed(population)),
        method="by_dataset",
        client_count=3,
        ratio=None,
        alpha=None,
        seed=99,
    )
    with pytest.raises(DomainError, match="one client per dataset"):
        generate_clients(
            population,
            method="by_dataset",
            client_count=2,
            ratio=None,
            alpha=None,
            seed=3,
        )


def test_by_dataset_ratio_keeps_a_share_and_redistributes_the_rest() -> None:
    population = members("a", 4, "alpha") + members("b", 4, "beta")

    result = generate_clients(
        population,
        method="by_dataset_ratio",
        client_count=None,
        ratio=0.5,
        alpha=None,
        seed=11,
    )

    assert [client["name"] for client in result] == ["alpha", "beta"]
    assert [len(client["files"]) for client in result] == [4, 4]
    assert all(
        sum(file_name.startswith(client["name"][0]) for file_name in client["files"]) >= 2
        for client in result
    )
    assert files(result) == sorted(member.file_name for member in population)
    assert result == generate_clients(
        list(reversed(population)),
        method="by_dataset_ratio",
        client_count=2,
        ratio=0.5,
        alpha=None,
        seed=11,
    )

    everything_kept = generate_clients(
        population,
        method="by_dataset_ratio",
        client_count=None,
        ratio=1,
        alpha=None,
        seed=11,
    )
    assert [client["name"] for client in everything_kept] == ["alpha", "beta"]
    assert [sorted(client["files"]) for client in everything_kept] == [
        ["a0.pkl", "a1.pkl", "a2.pkl", "a3.pkl"],
        ["b0.pkl", "b1.pkl", "b2.pkl", "b3.pkl"],
    ]


def test_by_dataset_ratio_never_leaves_a_client_empty() -> None:
    population = [
        FederatedMember("only.pkl", "alpha"),
        FederatedMember("b1.pkl", "beta"),
        FederatedMember("b2.pkl", "beta"),
    ]

    result = generate_clients(
        population,
        method="by_dataset_ratio",
        client_count=None,
        ratio=0.1,
        alpha=None,
        seed=5,
    )

    assert [client["name"] for client in result] == ["alpha", "beta"]
    assert all(client["files"] for client in result)
    assert files(result) == ["b1.pkl", "b2.pkl", "only.pkl"]


def test_dirichlet_is_deterministic_and_respects_the_minimum_client_size() -> None:
    population = members("cell", 24, "demo")

    result = generate_clients(
        population,
        method="dirichlet",
        client_count=4,
        ratio=None,
        alpha=0.05,
        seed=5,
        min_client_size=3,
    )

    assert result == generate_clients(
        list(reversed(population)),
        method="dirichlet",
        client_count=4,
        ratio=None,
        alpha=0.05,
        seed=5,
        min_client_size=3,
    )
    assert len(result) == 4
    assert all(len(client["files"]) >= 3 for client in result)
    assert sum(len(client["files"]) for client in result) == 24
    assert files(result) == sorted(member.file_name for member in population)


def test_dirichlet_default_minimum_and_impossible_minimum() -> None:
    population = members("cell", 12, "demo")
    result = generate_clients(
        population,
        method="dirichlet",
        client_count=4,
        ratio=None,
        alpha=1.0,
        seed=2,
    )
    assert all(len(client["files"]) >= 2 for client in result)

    with pytest.raises(DomainError, match="minimum number of members"):
        generate_clients(
            members("cell", 6, "demo"),
            method="dirichlet",
            client_count=4,
            ratio=None,
            alpha=1.0,
            seed=2,
            min_client_size=2,
        )
