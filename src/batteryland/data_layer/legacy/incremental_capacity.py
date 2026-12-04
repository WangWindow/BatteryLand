"""Legacy incremental-capacity entry point backed by the shared analysis rules."""

from __future__ import annotations

from batteryland.datasets.analysis import rules

BIN_V = rules.BIN_V
CURRENT_TOLERANCE = rules.CURRENT_TOLERANCE
MIN_DERIVATIVE_BINS = rules.MIN_DERIVATIVE_BINS
MIN_SAMPLES = rules.MIN_SAMPLES
MIN_VOLTAGE_SPAN = rules.MIN_VOLTAGE_SPAN
SMOOTH_BINS = rules.SMOOTH_BINS
finite = rules.finite_number
incremental_capacity = rules.incremental_capacity
method = rules.incremental_method
phase_curve = rules.phase_curve
unavailable = rules.unavailable
vector_length = rules.vector_length

__all__ = [
    "BIN_V",
    "CURRENT_TOLERANCE",
    "MIN_DERIVATIVE_BINS",
    "MIN_SAMPLES",
    "MIN_VOLTAGE_SPAN",
    "SMOOTH_BINS",
    "finite",
    "incremental_capacity",
    "method",
    "phase_curve",
    "unavailable",
    "vector_length",
]
