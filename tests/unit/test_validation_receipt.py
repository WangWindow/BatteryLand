import hashlib
from datetime import UTC, datetime, timedelta

import pytest

from batteryland.common.errors import DomainError
from batteryland.experiments.document.receipt import issue_receipt, verify_receipt


def test_receipt_binds_exact_input_and_provider_identity():
    config = "mate:\n  device: auto\n"
    split = '{"dataset":"demo","train":["a.pkl"],"val":["b.pkl"],"test":["c.pkl"]}'
    receipt = issue_receipt(config, split, "commit-a", ["model:abc"], "shared-secret")

    verified = verify_receipt(receipt, config, split, "shared-secret")
    assert verified["config_sha256"] == hashlib.sha256(config.encode()).hexdigest()
    assert verified["split_sha256"] == hashlib.sha256(split.encode()).hexdigest()
    assert verified["provider_commit"] == "commit-a"
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(receipt, config + "\n", split, "shared-secret")
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(receipt, config, split, "other-secret")


def test_receipt_binds_the_checkpoint_file_identities():
    config = "mate:\n  device: auto\n"
    split = '{"dataset":"demo","train":["a.pkl"],"val":["b.pkl"],"test":["c.pkl"]}'
    checkpoint_ref = {
        "id": "bundle-1",
        "weights_sha256": "a" * 64,
        "label_scaler_sha256": "b" * 64,
        "life_class_scaler_sha256": None,
    }
    receipt = issue_receipt(
        config, split, "commit-a", [], "shared-secret", checkpoint_ref=checkpoint_ref
    )

    verified = verify_receipt(
        receipt, config, split, "shared-secret", checkpoint_ref=checkpoint_ref
    )
    assert verified["checkpoint_ref"] == checkpoint_ref
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(receipt, config, split, "shared-secret")
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(
            receipt,
            config,
            split,
            "shared-secret",
            checkpoint_ref=checkpoint_ref | {"weights_sha256": "c" * 64},
        )


def test_expired_receipt_is_rejected():
    issued = datetime.now(UTC) - timedelta(hours=2)
    receipt = issue_receipt("{}", "{}", "commit", [], "secret", issued_at=issued)
    with pytest.raises(DomainError, match="expired"):
        verify_receipt(receipt, "{}", "{}", "secret")


def test_receipt_accepts_no_split_reference_and_one_split_version():
    config = "mate:\n  device: auto\n"
    split = "{}"

    plain = issue_receipt(config, split, "commit", [], "secret")
    assert verify_receipt(plain, config, split, "secret")["split_ref"] is None

    split_ref = {"id": "split-1", "version": 3}
    receipt = issue_receipt(config, split, "commit", [], "secret", split_ref=split_ref)
    verified = verify_receipt(receipt, config, split, "secret", split_ref=split_ref)
    assert verified["split_ref"] == split_ref

    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(
            receipt,
            config,
            split,
            "secret",
            split_ref={"id": "split-1", "version": 4},
        )


@pytest.mark.parametrize(
    "split_ref",
    [{"federated_id": "federated-1"}, {"federated": {"base_split": {"id": "s", "version": 1}}}],
)
def test_receipt_refuses_the_removed_federated_split_references(split_ref: dict):
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(
            issue_receipt("{}", "{}", "commit", [], "secret", split_ref=split_ref),
            "{}",
            "{}",
            "secret",
            split_ref=split_ref,
        )
