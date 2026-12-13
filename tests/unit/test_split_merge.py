from batteryland.datasets.splits.merge import (
    MergeMember,
    MergeSourceDocument,
    merge_sources,
)


def member(identity: str) -> MergeMember:
    return {
        "id": identity,
        "file_name": f"{identity}.pkl",
        "source_id": f"source-{identity[0]}",
        "source_name": f"来源-{identity[0]}",
    }


def source(
    identity: str,
    version: int = 1,
    *,
    train: tuple[str, ...] = (),
    val: tuple[str, ...] = (),
    test: tuple[str, ...] = (),
) -> MergeSourceDocument:
    return MergeSourceDocument(
        id=identity,
        version=version,
        name=f"数据集-{identity}",
        partitions={
            "train": [member(item) for item in train],
            "val": [member(item) for item in val],
            "test": [member(item) for item in test],
        },
    )


def test_disjoint_sources_merge_without_conflicts() -> None:
    result = merge_sources(
        [
            source("first", train=("a1", "a2"), val=("b1",), test=("c1",)),
            source("second", 2, train=("d1",), val=("e1",), test=("f1",)),
        ]
    )

    assert result == {
        "partitions": {
            "train": ["a1", "a2", "d1"],
            "val": ["b1", "e1"],
            "test": ["c1", "f1"],
        },
        "conflicts": [],
    }


def test_train_and_test_conflict_moves_the_battery_to_train() -> None:
    result = merge_sources(
        [
            source("first", train=("a", "b"), val=("c",), test=("d",)),
            source("second", 2, train=("g",), val=("e",), test=("b",)),
        ]
    )

    assert result["partitions"] == {
        "train": ["a", "b", "g"],
        "val": ["c", "e"],
        "test": ["d"],
    }
    assert result["conflicts"] == [
        {
            "battery_id": "b",
            "file_name": "b.pkl",
            "source_id": "source-b",
            "source_name": "来源-b",
            "partitions": ["train", "test"],
            "sources": [
                {"id": "first", "version": 1, "name": "数据集-first", "partition": "train"},
                {"id": "second", "version": 2, "name": "数据集-second", "partition": "test"},
            ],
        }
    ]


def test_validation_and_test_conflict_is_reported() -> None:
    result = merge_sources(
        [
            source("first", train=("a",), val=("b",), test=("c",)),
            source("second", train=("d",), val=("e",), test=("b",)),
        ]
    )

    assert result["partitions"] == {"train": ["a", "b", "d"], "val": ["e"], "test": ["c"]}
    assert len(result["conflicts"]) == 1
    assert result["conflicts"][0]["battery_id"] == "b"
    assert result["conflicts"][0]["partitions"] == ["val", "test"]


def test_a_battery_in_all_three_groups_is_one_train_conflict() -> None:
    result = merge_sources(
        [
            source("first", train=("x",), val=("y",), test=("z",)),
            source("second", train=("w",), val=("x",), test=("v",)),
            source("third", train=("u",), val=("t",), test=("x",)),
        ]
    )

    assert result["partitions"] == {
        "train": ["x", "w", "u"],
        "val": ["y", "t"],
        "test": ["z", "v"],
    }
    assert [conflict["battery_id"] for conflict in result["conflicts"]] == ["x"]
    conflict = result["conflicts"][0]
    assert conflict["partitions"] == ["train", "val", "test"]
    assert [entry["id"] for entry in conflict["sources"]] == ["first", "second", "third"]
    assert [entry["partition"] for entry in conflict["sources"]] == ["train", "val", "test"]


def test_the_same_group_in_several_sources_is_counted_once() -> None:
    result = merge_sources(
        [
            source("first", train=("a", "b")),
            source("second", train=("a", "c")),
            source("third", train=("b", "d")),
        ]
    )

    assert result == {
        "partitions": {"train": ["a", "b", "c", "d"], "val": [], "test": []},
        "conflicts": [],
    }


def test_duplicate_member_inside_one_partition_is_counted_once() -> None:
    duplicate = source("first", train=("a", "a", "b"))
    result = merge_sources([duplicate, duplicate])

    assert result["partitions"]["train"] == ["a", "b"]
    assert result["conflicts"] == []


def test_member_order_follows_source_order_then_the_sources_own_order() -> None:
    first = source("first", train=("a3", "a1"), val=("b2", "b1"), test=("c1",))
    second = source("second", train=("d2", "d1"), val=("b3",), test=("c2",))

    result = merge_sources([first, second])

    assert result["partitions"] == {
        "train": ["a3", "a1", "d2", "d1"],
        "val": ["b2", "b1", "b3"],
        "test": ["c1", "c2"],
    }
    assert result == merge_sources([first, second])


def test_conflicting_val_member_keeps_source_order_inside_train() -> None:
    result = merge_sources(
        [
            source("first", train=("a",), val=("b",), test=("c",)),
            source("second", train=("d",), val=("e",), test=("b",)),
        ]
    )

    assert result["partitions"]["train"] == ["a", "b", "d"]


def test_empty_sources_merge_to_empty_partitions() -> None:
    empty = {"partitions": {"train": [], "val": [], "test": []}, "conflicts": []}

    assert merge_sources([]) == empty
    assert merge_sources([source("empty")]) == empty
