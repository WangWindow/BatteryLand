"""Optional numerical cross-check of the server strategies against Flower 1.45.

The default suite never imports Flower.  The test is collected only to make the
opt-in visible; it skips unless Flower is importable and the caller passes
``--run-flower-crosscheck``.  It asserts that every required comparison passes:
FedAvg/FedAdagrad directly against Flower, and FedAdam/FedYogi against both the
textbook reference and the mirror of Flower's actual formula.  The
project-vs-Flower difference for the two adaptive optimizers is informational;
the test pins that it stays large enough to be the documented convention
difference rather than an accidental match.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "flower-crosscheck" / "crosscheck.py"

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("flwr") is None,
    reason="Flower is not installed",
)


def load_crosscheck():
    """Load ``scripts/flower-crosscheck/crosscheck.py`` without a package."""
    spec = importlib.util.spec_from_file_location("batteryland_flower_crosscheck", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Dataclasses resolve annotations through sys.modules, so register the
    # dynamically loaded module before executing it.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_server_aggregation_against_flower(pytestconfig: pytest.Config) -> None:
    if not pytestconfig.getoption("--run-flower-crosscheck"):
        pytest.skip("Pass --run-flower-crosscheck to run the Flower comparison")

    crosscheck = load_crosscheck()
    report = crosscheck.compare()

    by_kind: dict[str, list] = {}
    for item in report.comparisons:
        by_kind.setdefault(item.kind, []).append(item)

    assert set(by_kind) == {"direct", "ours_vs_textbook", "flower_vs_mirror", "ours_vs_flower"}
    assert report.ok
    assert report.exit_code == 0
    assert report.failures == ()
    # Two direct rows plus three reference/informational rows for each of the
    # two adaptive algorithms, per round.
    assert len(report.comparisons) == 8 * crosscheck.ROUNDS

    direct = by_kind["direct"]
    assert len(direct) == 2 * crosscheck.ROUNDS
    assert {item.algorithm for item in direct} == {"fedavg", "fedopt_adagrad"}
    assert all(item.tolerance == crosscheck.DIRECT_TOLERANCE for item in direct)
    assert all(item.passed for item in direct)

    ours_vs_textbook = by_kind["ours_vs_textbook"]
    flower_vs_mirror = by_kind["flower_vs_mirror"]
    assert len(ours_vs_textbook) == 2 * crosscheck.ROUNDS
    assert len(flower_vs_mirror) == 2 * crosscheck.ROUNDS
    assert all(item.tolerance == crosscheck.REFERENCE_TOLERANCE for item in ours_vs_textbook)
    assert all(item.tolerance == crosscheck.REFERENCE_TOLERANCE for item in flower_vs_mirror)
    assert all(item.passed for item in ours_vs_textbook)
    assert all(item.passed for item in flower_vs_mirror)

    informational = by_kind["ours_vs_flower"]
    assert len(informational) == 2 * crosscheck.ROUNDS
    assert all(item.tolerance is None for item in informational)
    # Flower 1.45's FedAdam uses eta_norm with server_round+1 and tau on the
    # uncorrected denominator; its FedYogi uses uncorrected moments.  The
    # project follows the textbook bias-corrected form.  The resulting gap is
    # the documented convention difference, not a failure.
    assert report.max_informational("fedopt_adam") > 0.5
    assert report.max_informational("fedopt_yogi") > 1.0
