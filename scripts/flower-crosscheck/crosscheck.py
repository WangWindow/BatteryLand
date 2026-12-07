#!/usr/bin/env python3
"""Numerically cross-check BatteryLand's server strategies against Flower 1.45.

The check is deliberately outside the project's dependencies.  Run it in an
ephemeral environment from the repository root::

    uv run --with "flwr[simulation]==1.45.0" --with numpy --with safetensors \
        python scripts/flower-crosscheck/crosscheck.py

Both implementations start from the same global arrays.  In each round every
one of four clients returns its own server's current arrays plus a fixed,
deterministic delta for that client and round; the sample counts differ.  The
resulting global arrays are compared element-wise after every round.

FedAvg and FedAdagrad are compared directly against Flower with a 1e-5 relative
tolerance.  For FedAdam and FedYogi the script also feeds the same pseudo-
gradients to two pure-NumPy reference steps: the step-corrected reference form
(which this repository follows) and a mirror of Flower 1.45's actual formula
(``eta_norm`` with ``server_round + 1`` for Adam, raw moments for Yogi).  Those
two reference checks must agree to 1e-9 relative.  The project-vs-Flower
difference for the two adaptive optimizers is printed as information: it is the
convention difference the two implementations produce by design.

The script exits with status 1 only if a required comparison misses its
tolerance.  See ``README.md`` next to this file for the measured result and for
what the check does not cover.
"""

from __future__ import annotations

import logging
import random
import sys
from dataclasses import dataclass
from pathlib import Path

_REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
_SOURCE_ROOT = _REPOSITORY_ROOT / "src"
if _SOURCE_ROOT.is_dir() and str(_SOURCE_ROOT) not in sys.path:
    sys.path.insert(0, str(_SOURCE_ROOT))

import flwr  # noqa: E402
import numpy as np  # noqa: E402
from flwr.app import Array, ArrayRecord, ConfigRecord, Message, MetricRecord, RecordDict  # noqa: E402
from flwr.serverapp.strategy import FedAdagrad, FedAdam, FedAvg, FedYogi  # noqa: E402
from flwr.supercore.task_identity import TaskIdentity  # noqa: E402

from batteryland_federated.contract import ClientUpdate, FederatedClient  # noqa: E402
from batteryland_federated.strategies.base import FedAvgServer  # noqa: E402
from batteryland_federated.strategies.fedopt import FedOptServer  # noqa: E402

# Flower logs the whole strategy loop to the console; this script prints its own
# table, so keep the third-party log output out of the way.
logging.getLogger("flwr").setLevel(logging.ERROR)

ROUNDS = 5
NODE_IDS = (101, 202, 303, 404)
SAMPLE_COUNTS = (4, 8, 15, 16)
SERVER_LR = 0.1
SERVER_BETA1 = 0.9
SERVER_BETA2 = 0.99
SERVER_TAU = 0.001
DIRECT_TOLERANCE = 1e-5
REFERENCE_TOLERANCE = 1e-9
PARAMETER_SHAPES = {"weight": (3, 2), "bias": (3,)}
INITIAL_COEFFICIENTS = {
    "weight": [[0.50, -0.30], [0.10, 0.00], [0.70, -0.20]],
    "bias": [0.10, -0.20, 0.05],
}
ALGORITHMS = ("fedavg", "fedopt_adam", "fedopt_yogi", "fedopt_adagrad")
ADAPTIVE_ALGORITHMS = {"fedopt_adam": "adam", "fedopt_yogi": "yogi"}


def initial_parameters() -> dict[str, np.ndarray]:
    """Return a fresh copy of the common initial global model."""
    return {
        name: np.array(INITIAL_COEFFICIENTS[name], dtype=np.float64) for name in PARAMETER_SHAPES
    }


def scripted_delta(client_index: int, round_number: int, shape: tuple[int, ...]) -> np.ndarray:
    """Return the fixed update a client adds in one round.

    The function is deterministic and independent of any server state, so the
    same client and round always contribute the same delta.  Different clients
    get different magnitudes and phases; different sample counts then make the
    weighted mean non-trivial.
    """
    grid = np.indices(shape).sum(axis=0).astype(np.float64)
    phase = 0.9 * client_index + 0.7 * round_number
    magnitude = 0.02 * (client_index + 1) * (1.0 + 0.2 * round_number)
    return magnitude * np.sin(grid + phase)


def scripted_updates(base: dict[str, np.ndarray], round_number: int) -> list[ClientUpdate]:
    """Return the four clients' uploads for one round against ``base``."""
    updates: list[ClientUpdate] = []
    for index, samples in enumerate(SAMPLE_COUNTS):
        parameters = {
            name: base[name] + scripted_delta(index, round_number, shape)
            for name, shape in PARAMETER_SHAPES.items()
        }
        updates.append(
            ClientUpdate(
                client=f"client-{index + 1}",
                parameters=parameters,
                samples=samples,
            )
        )
    return updates


class _NodePool:
    """The only part of Flower's Grid that ``configure_train`` uses."""

    def get_node_ids(self) -> list[int]:
        return list(NODE_IDS)


def _flower_strategy(name: str) -> FedAvg | FedAdam | FedYogi | FedAdagrad:
    common = {
        "fraction_train": 1.0,
        "fraction_evaluate": 0.0,
        "min_train_nodes": len(NODE_IDS),
        "min_evaluate_nodes": 0,
        "min_available_nodes": len(NODE_IDS),
    }
    if name == "fedavg":
        return FedAvg(**common)
    if name == "fedopt_adam":
        return FedAdam(
            **common,
            eta=SERVER_LR,
            beta_1=SERVER_BETA1,
            beta_2=SERVER_BETA2,
            tau=SERVER_TAU,
        )
    if name == "fedopt_yogi":
        return FedYogi(
            **common,
            eta=SERVER_LR,
            beta_1=SERVER_BETA1,
            beta_2=SERVER_BETA2,
            tau=SERVER_TAU,
        )
    if name == "fedopt_adagrad":
        return FedAdagrad(**common, eta=SERVER_LR, tau=SERVER_TAU)
    raise ValueError(f"unknown algorithm {name!r}")


def _project_strategy(name: str) -> FedAvgServer | FedOptServer:
    if name == "fedavg":
        return FedAvgServer()
    if name == "fedopt_adam":
        return FedOptServer(
            server_optimizer="adam",
            server_lr=SERVER_LR,
            server_beta1=SERVER_BETA1,
            server_beta2=SERVER_BETA2,
            server_tau=SERVER_TAU,
        )
    if name == "fedopt_yogi":
        return FedOptServer(
            server_optimizer="yogi",
            server_lr=SERVER_LR,
            server_beta1=SERVER_BETA1,
            server_beta2=SERVER_BETA2,
            server_tau=SERVER_TAU,
        )
    if name == "fedopt_adagrad":
        # Flower's FedAdagrad hardcodes beta_1 = 0.0 (it has no momentum).
        # Setting the project's server_beta1 to 0.0 compares the same
        # algorithm; the project default 0.9 would be momentum Adagrad.
        return FedOptServer(
            server_optimizer="adagrad",
            server_lr=SERVER_LR,
            server_beta1=0.0,
            server_beta2=SERVER_BETA2,
            server_tau=SERVER_TAU,
        )
    raise ValueError(f"unknown algorithm {name!r}")


def _array_record(parameters: dict[str, np.ndarray]) -> ArrayRecord:
    return ArrayRecord(
        {
            name: Array(np.array(value, dtype=np.float64, copy=True))
            for name, value in parameters.items()
        }
    )


def _reply(update: ClientUpdate) -> RecordDict:
    return RecordDict(
        {
            "arrays": _array_record(
                {name: np.asarray(value) for name, value in update.parameters.items()}
            ),
            "metrics": MetricRecord({"num-examples": update.samples}),
        }
    )


@dataclass(frozen=True, slots=True)
class RoundRun:
    """One server-side round: the input globals, the uploads, and the result."""

    base: dict[str, np.ndarray]
    updates: tuple[ClientUpdate, ...]
    result: dict[str, np.ndarray]


def run_project(name: str, rounds: int = ROUNDS) -> list[RoundRun]:
    """Run the repository's server strategy and return each round's data."""
    server = _project_strategy(name)
    clients = [FederatedClient(name=f"client-{index + 1}") for index in range(len(SAMPLE_COUNTS))]
    parameters = initial_parameters()
    state = server.initialize(parameters, clients, {})
    trajectory: list[RoundRun] = []
    for round_number in range(1, rounds + 1):
        base = parameters
        updates = scripted_updates(base, round_number)
        aggregated = server.aggregate(updates, state, {})
        state = aggregated.state
        parameters = {
            key: np.array(value, dtype=np.float64, copy=True)
            for key, value in aggregated.parameters.items()
        }
        trajectory.append(RoundRun(base=base, updates=tuple(updates), result=parameters))
    return trajectory


def run_flower(name: str, rounds: int = ROUNDS) -> list[RoundRun]:
    """Run the Flower 1.45 strategy and return each round's data.

    The strategy's own ``configure_train`` and ``aggregate_train`` are used;
    only the Grid and the client replies are synthetic.  ``TaskIdentity`` is
    set because Flower constructs Messages from it outside a runtime.
    """
    # Flower samples nodes with ``random.sample``; with all four nodes selected
    # the permutation still changes the floating-point summation order.
    random.seed(0)
    TaskIdentity.run_id = 1
    TaskIdentity.node_id = 0
    TaskIdentity.task_id = 0
    strategy = _flower_strategy(name)
    grid = _NodePool()
    parameters = initial_parameters()
    trajectory: list[RoundRun] = []
    for round_number in range(1, rounds + 1):
        base = parameters
        messages = list(
            strategy.configure_train(
                round_number,
                _array_record(base),
                ConfigRecord(),
                grid,
            )
        )
        updates = scripted_updates(base, round_number)
        by_node = {NODE_IDS[index]: update for index, update in enumerate(updates)}
        replies = [
            Message(_reply(by_node[message.metadata.dst_node_id]), reply_to=message)
            for message in messages
        ]
        aggregated, _metrics = strategy.aggregate_train(round_number, replies)
        if aggregated is None:
            raise RuntimeError(f"Flower {name} returned no global arrays in round {round_number}")
        parameters = {
            name: np.array(array.numpy(), dtype=np.float64, copy=True)
            for name, array in aggregated.items()
        }
        trajectory.append(RoundRun(base=base, updates=tuple(updates), result=parameters))
    return trajectory


def _weighted_mean(updates: tuple[ClientUpdate, ...]) -> dict[str, np.ndarray]:
    """Sample-weighted mean of the clients' parameter mappings."""
    total = sum(update.samples for update in updates)
    result: dict[str, np.ndarray] = {}
    for name in updates[0].parameters:
        accumulator = np.zeros_like(np.asarray(updates[0].parameters[name], dtype=np.float64))
        for update in updates:
            accumulator = accumulator + np.asarray(update.parameters[name], dtype=np.float64) * (
                update.samples / total
            )
        result[name] = accumulator
    return result


def _pseudo_gradients(
    base: dict[str, np.ndarray], updates: tuple[ClientUpdate, ...]
) -> dict[str, np.ndarray]:
    """Return ``base - weighted_mean(updates)`` for every parameter."""
    mean = _weighted_mean(updates)
    return {name: np.asarray(value, dtype=np.float64) - mean[name] for name, value in base.items()}


@dataclass(slots=True)
class MomentState:
    """First and second moments for the pure-NumPy reference steps."""

    m: dict[str, np.ndarray]
    v: dict[str, np.ndarray]

    @classmethod
    def zeros(cls, parameters: dict[str, np.ndarray]) -> MomentState:
        return cls(
            m={name: np.zeros_like(value, dtype=np.float64) for name, value in parameters.items()},
            v={name: np.zeros_like(value, dtype=np.float64) for name, value in parameters.items()},
        )


def textbook_step(
    optimizer: str,
    base: dict[str, np.ndarray],
    gradients: dict[str, np.ndarray],
    state: MomentState,
    step: int,
) -> tuple[dict[str, np.ndarray], MomentState]:
    """The step-corrected reference step used by this repository.

    For Adam this is the Kingma-Ba form; for Yogi the second moment uses the
    FedOpt sign update but the same step correction.  In both cases
    ``m_hat = m_t/(1-beta1**step)``, ``v_hat = v_t/(1-beta2**step)``, and
    ``x = x - eta*m_hat/(sqrt(v_hat)+tau)``.
    """
    m = dict(state.m)
    v = dict(state.v)
    next_parameters: dict[str, np.ndarray] = {}
    for name, gradient in gradients.items():
        current_m = SERVER_BETA1 * m[name] + (1.0 - SERVER_BETA1) * gradient
        squared = gradient * gradient
        if optimizer == "adam":
            current_v = SERVER_BETA2 * v[name] + (1.0 - SERVER_BETA2) * squared
        elif optimizer == "yogi":
            current_v = v[name] + (1.0 - SERVER_BETA2) * np.sign(squared - v[name]) * squared
        else:
            raise ValueError(f"unsupported optimizer {optimizer!r}")
        m_hat = current_m / (1.0 - SERVER_BETA1**step)
        v_hat = current_v / (1.0 - SERVER_BETA2**step)
        denominator = np.sqrt(np.maximum(v_hat, 0.0)) + SERVER_TAU
        next_parameters[name] = base[name] - SERVER_LR * m_hat / denominator
        m[name] = current_m
        v[name] = current_v
    return next_parameters, MomentState(m=m, v=v)


def flower_eta_norm_step(
    optimizer: str,
    base: dict[str, np.ndarray],
    gradients: dict[str, np.ndarray],
    state: MomentState,
    round_number: int,
) -> tuple[dict[str, np.ndarray], MomentState]:
    """Mirror Flower 1.45's FedAdam/FedYogi server step exactly.

    Flower computes ``delta_t = aggregated - current`` (the negative of this
    script's pseudo-gradient ``g``), updates ``m_t`` and ``v_t`` with
    ``delta_t``, and moves ``current`` by ``+`` the step.  FedAdam applies
    ``eta_norm = eta*sqrt(1-beta2**(server_round+1))/(1-beta1**(server_round+1))``
    to ``m_t/(sqrt(v_t)+tau)``.  FedYogi uses ``eta`` directly and updates
    ``v_t`` with the sign-based Yogi rule; neither moment is bias-corrected.
    """
    m = dict(state.m)
    v = dict(state.v)
    next_parameters: dict[str, np.ndarray] = {}
    if optimizer == "adam":
        exponent = round_number + 1.0
        eta_norm = (
            SERVER_LR * np.sqrt(1.0 - SERVER_BETA2**exponent) / (1.0 - SERVER_BETA1**exponent)
        )
    elif optimizer == "yogi":
        eta_norm = SERVER_LR
    else:
        raise ValueError(f"unsupported optimizer {optimizer!r}")
    for name, gradient in gradients.items():
        delta = -gradient
        current_m = SERVER_BETA1 * m[name] + (1.0 - SERVER_BETA1) * delta
        squared = delta * delta
        if optimizer == "adam":
            current_v = SERVER_BETA2 * v[name] + (1.0 - SERVER_BETA2) * squared
        else:
            current_v = v[name] - (1.0 - SERVER_BETA2) * squared * np.sign(v[name] - squared)
        next_parameters[name] = base[name] + eta_norm * current_m / (
            np.sqrt(current_v) + SERVER_TAU
        )
        m[name] = current_m
        v[name] = current_v
    return next_parameters, MomentState(m=m, v=v)


@dataclass(frozen=True, slots=True)
class Comparison:
    """One numerical comparison in one round."""

    algorithm: str
    round_number: int
    kind: str
    max_abs: float
    max_rel: float
    tolerance: float | None

    @property
    def required(self) -> bool:
        return self.tolerance is not None

    @property
    def passed(self) -> bool:
        return self.tolerance is None or self.max_rel <= self.tolerance

    @property
    def status(self) -> str:
        if self.tolerance is None:
            return "info"
        return "yes" if self.passed else "NO"


@dataclass(frozen=True, slots=True)
class Report:
    """The complete comparison result."""

    comparisons: tuple[Comparison, ...]

    @property
    def ok(self) -> bool:
        return all(item.passed for item in self.comparisons)

    @property
    def exit_code(self) -> int:
        return 0 if self.ok else 1

    @property
    def failures(self) -> tuple[Comparison, ...]:
        return tuple(item for item in self.comparisons if item.required and not item.passed)

    @property
    def informational(self) -> tuple[Comparison, ...]:
        return tuple(item for item in self.comparisons if not item.required)

    def max_informational(self, algorithm: str) -> float:
        return max(item.max_rel for item in self.informational if item.algorithm == algorithm)


def _differences(left: dict[str, np.ndarray], right: dict[str, np.ndarray]) -> tuple[float, float]:
    max_abs = 0.0
    max_rel = 0.0
    for name in left:
        first = np.asarray(left[name], dtype=np.float64)
        second = np.asarray(right[name], dtype=np.float64)
        absolute = np.abs(first - second)
        denominator = np.maximum(np.maximum(np.abs(first), np.abs(second)), 1e-12)
        max_abs = max(max_abs, float(absolute.max()))
        max_rel = max(max_rel, float((absolute / denominator).max()))
    return max_abs, max_rel


def _comparison(
    algorithm: str,
    round_number: int,
    kind: str,
    left: dict[str, np.ndarray],
    right: dict[str, np.ndarray],
    tolerance: float | None,
) -> Comparison:
    max_abs, max_rel = _differences(left, right)
    return Comparison(
        algorithm=algorithm,
        round_number=round_number,
        kind=kind,
        max_abs=max_abs,
        max_rel=max_rel,
        tolerance=tolerance,
    )


def compare(rounds: int = ROUNDS) -> Report:
    """Run both implementations and the reference steps, and return the report."""
    comparisons: list[Comparison] = []
    for algorithm in ALGORITHMS:
        project_rounds = run_project(algorithm, rounds)
        flower_rounds = run_flower(algorithm, rounds)
        textbook_state = MomentState.zeros(initial_parameters())
        flower_state = MomentState.zeros(initial_parameters())
        for round_number, (project, flower) in enumerate(
            zip(project_rounds, flower_rounds, strict=True), start=1
        ):
            if algorithm in ADAPTIVE_ALGORITHMS:
                optimizer = ADAPTIVE_ALGORITHMS[algorithm]
                project_gradients = _pseudo_gradients(project.base, project.updates)
                textbook_result, textbook_state = textbook_step(
                    optimizer,
                    project.base,
                    project_gradients,
                    textbook_state,
                    round_number,
                )
                comparisons.append(
                    _comparison(
                        algorithm,
                        round_number,
                        "ours_vs_textbook",
                        project.result,
                        textbook_result,
                        REFERENCE_TOLERANCE,
                    )
                )
                flower_gradients = _pseudo_gradients(flower.base, flower.updates)
                mirror_result, flower_state = flower_eta_norm_step(
                    optimizer,
                    flower.base,
                    flower_gradients,
                    flower_state,
                    round_number,
                )
                comparisons.append(
                    _comparison(
                        algorithm,
                        round_number,
                        "flower_vs_mirror",
                        flower.result,
                        mirror_result,
                        REFERENCE_TOLERANCE,
                    )
                )
                comparisons.append(
                    _comparison(
                        algorithm,
                        round_number,
                        "ours_vs_flower",
                        project.result,
                        flower.result,
                        None,
                    )
                )
            else:
                comparisons.append(
                    _comparison(
                        algorithm,
                        round_number,
                        "direct",
                        project.result,
                        flower.result,
                        DIRECT_TOLERANCE,
                    )
                )
    return Report(tuple(comparisons))


def _print_limits() -> None:
    print("Limits of this comparison:")
    print(
        "  FedProx is not run: its server half is exactly FedAvg, and Flower's "
        "FedProx only forwards proximal_mu to the client."
    )
    print(
        "  SCAFFOLD is not run: Flower 1.45 has no SCAFFOLD strategy, so there is "
        "no counterpart to compare."
    )
    print(
        "  FedAdam/FedYogi: Flower 1.45's FedAdam uses eta_norm with exponent "
        "server_round+1 and tau on the uncorrected denominator; its FedYogi uses "
        "uncorrected moments.  BatteryLand follows the step-corrected standard "
        "form (Kingma-Ba Adam; FedOpt-correction Yogi).  The ours-vs-Flower "
        "rows are informational, not failures."
    )
    print(
        "  FedAdagrad is compared with server_beta1 = 0.0 because Flower's "
        "FedAdagrad hardcodes beta_1 = 0.0."
    )


def _convention_summary(report: Report) -> str:
    return (
        "Convention difference (informational, ours vs Flower): "
        f"FedAdam {report.max_informational('fedopt_adam'):.6g} max relative; "
        f"FedYogi {report.max_informational('fedopt_yogi'):.6g} max relative. "
        "Flower 1.45 uses eta_norm with server_round+1 and tau on the uncorrected "
        "denominator (Adam) or uncorrected moments (Yogi); BatteryLand uses the "
        "step-corrected standard form (Kingma-Ba Adam; FedOpt-correction Yogi)."
    )


def main() -> int:
    report = compare()
    print(f"BatteryLand / Flower {flwr.__version__} server aggregation cross-check")
    print(
        f"clients={len(SAMPLE_COUNTS)} samples={list(SAMPLE_COUNTS)} "
        f"rounds={ROUNDS} direct_tolerance={DIRECT_TOLERANCE:g} "
        f"reference_tolerance={REFERENCE_TOLERANCE:g} relative"
    )
    print(
        f"hyperparameters: eta={SERVER_LR} beta1={SERVER_BETA1} "
        f"beta2={SERVER_BETA2} tau={SERVER_TAU}"
    )
    print(
        "comparison kinds: direct=ours-vs-Flower 1e-5; "
        "ours_vs_textbook/flower_vs_mirror=reference 1e-9; "
        "ours_vs_flower=informational"
    )
    print()
    print(
        f"{'algorithm':<18} {'round':>5} {'comparison':<20} {'max_abs':>13} "
        f"{'max_rel':>13} {'tol':>9} {'status':>7}"
    )
    for item in report.comparisons:
        tolerance = "info" if item.tolerance is None else f"{item.tolerance:g}"
        print(
            f"{item.algorithm:<18} {item.round_number:>5} {item.kind:<20} "
            f"{item.max_abs:>13.6g} {item.max_rel:>13.6g} {tolerance:>9} "
            f"{item.status:>7}"
        )
    print()
    print(_convention_summary(report))
    print()
    _print_limits()
    print()
    if report.ok:
        print(
            "RESULT: PASS (all direct and reference comparisons within tolerance; "
            "adaptive convention difference is informational)"
        )
    else:
        print(f"RESULT: FAIL ({len(report.failures)} required comparisons miss their tolerance)")
    return report.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
