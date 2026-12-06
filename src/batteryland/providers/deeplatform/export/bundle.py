"""Format-agnostic helpers shared by ONNX bundle export and its unit tests.

Nothing here imports PyTorch or ONNX Runtime, so the pure decisions can be
tested in the backend environment and reused by the standalone export worker.
"""

from __future__ import annotations

import inspect
import math
from collections.abc import Callable, Sequence
from typing import Any

import numpy as np
from sklearn.preprocessing import StandardScaler

SCALER_PARAMETER_ATTRIBUTES = frozenset(
    {
        "copy",
        "with_mean",
        "with_std",
        "n_features_in_",
        "n_samples_seen_",
        "mean_",
        "scale_",
        "var_",
    }
)
VERIFICATION_TOLERANCES: dict[str, tuple[float, float]] = {
    "fp32": (1e-4, 1e-4),
    "fp16": (5e-3, 5e-3),
    "int8": (5e-2, 5e-2),
}


class ExportVerificationError(ValueError):
    """An exported graph does not reproduce the PyTorch prediction."""


def forward_input_names(model: Any) -> tuple[str, ...]:
    """Return the required positional parameters of ``model.forward`` in order.

    Every model receives its data as positional tensor arguments and keeps
    optional switches such as ``return_embedding`` behind defaults.  Those
    defaults are deliberately skipped: the task never passes them, so an
    exported graph must not grow extra inputs.
    """
    signature = inspect.signature(model.forward)
    names: list[str] = []
    for parameter in signature.parameters.values():
        if parameter.kind in {
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
        }:
            if parameter.default is inspect.Parameter.empty:
                names.append(parameter.name)
        elif parameter.kind is inspect.Parameter.VAR_POSITIONAL:
            raise ValueError(
                "Model forward must use named positional parameters, not *args, "
                "so exported inputs can be described by name"
            )
        elif parameter.kind is inspect.Parameter.KEYWORD_ONLY and (
            parameter.default is inspect.Parameter.empty
        ):
            raise ValueError(
                f"Model forward requires keyword-only parameter {parameter.name!r}; "
                "only positional tensor inputs can be exported"
            )
    if not names:
        raise ValueError("Model forward has no required positional tensor inputs")
    return tuple(names)


def _tensor_like(value: Any) -> bool:
    try:
        import torch  # ty: ignore[unresolved-import]
    except ImportError:
        return isinstance(value, np.ndarray) or (
            hasattr(value, "shape")
            and hasattr(value, "dtype")
            and not isinstance(value, (str, bytes, list, tuple, dict))
            and getattr(value, "ndim", None) is not None
        )
    return isinstance(value, torch.Tensor)


def select_tensor_arguments(
    batch: Sequence[Any],
    model: Any,
    *,
    is_tensor: Callable[[Any], bool] | None = None,
) -> tuple[tuple[str, ...], tuple[Any, ...]]:
    """Map the leading tensor items of one batch to the forward parameters.

    The data factory batches carry the model inputs first and bookkeeping such
    as labels, weights and file names afterwards.  Only as many leading tensor
    items are consumed as the forward requires; the rest stay in the batch.
    """
    names = forward_input_names(model)
    predicate = is_tensor or _tensor_like
    tensors = [item for item in batch if predicate(item)]
    if len(tensors) < len(names):
        raise ValueError(
            f"Model forward requires {len(names)} tensor inputs ({', '.join(names)}) "
            f"but the batch contains only {len(tensors)} tensors"
        )
    return names, tuple(tensors[: len(names)])


def _json_value(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        return [_json_value(item) for item in value.tolist()]
    if isinstance(value, np.generic):
        return _json_value(value.item())
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    if isinstance(value, float) and not math.isfinite(value):
        return repr(value)
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    return repr(value)


def _scalar(value: Any) -> float | None:
    try:
        array = np.asarray(value, dtype=np.float64).reshape(-1)
    except TypeError, ValueError:
        return None
    if array.size != 1:
        return None
    scalar = float(array[0])
    return scalar if math.isfinite(scalar) else None


def scaler_plan(scaler: Any) -> dict[str, Any]:
    """Decide whether de-standardisation can be folded into the ONNX graph.

    Folding is only safe for a plain single-feature ``StandardScaler`` whose
    fitted attributes are exactly the standard set.  Extra fitted attributes
    mean the object may carry a transform the simple ``* scale_ + mean_`` rule
    cannot reproduce, so the graph stays raw and the consumer gets the scaler
    parameters and attributes.  No factory or model name is inspected.
    """
    attributes = {
        str(key): _json_value(value)
        for key, value in vars(scaler).items()
        if key not in SCALER_PARAMETER_ATTRIBUTES
    }
    parameters = {
        str(key): _json_value(getattr(scaler, key))
        for key in sorted(SCALER_PARAMETER_ATTRIBUTES)
        if hasattr(scaler, key)
    }
    mean = _scalar(getattr(scaler, "mean_", None))
    scale = _scalar(getattr(scaler, "scale_", None))
    reason: str | None = None
    if type(scaler) is not StandardScaler:
        reason = f"label scaler is {type(scaler).__name__}, not a plain StandardScaler"
    elif not getattr(scaler, "with_mean", False) or not getattr(scaler, "with_std", False):
        reason = "label scaler was not fitted with both centering and scaling"
    elif getattr(scaler, "n_features_in_", None) != 1:
        reason = "label scaler does not have exactly one input feature"
    elif mean is None or scale is None or scale <= 0:
        reason = "label scaler mean/scale are missing, non-finite or invalid"
    elif attributes:
        reason = "label scaler has extra fitted attributes: " + ", ".join(sorted(attributes))
    foldable = reason is None
    return {
        "class": type(scaler).__name__,
        "foldable": foldable,
        "reason": reason,
        "mean": mean if foldable else None,
        "scale": scale if foldable else None,
        "parameters": parameters,
        "attributes": attributes,
    }


def _output_error(expected: np.ndarray, actual: np.ndarray, precision: str) -> dict[str, Any]:
    if expected.shape != actual.shape:
        raise ExportVerificationError(
            f"ONNX output shape {actual.shape} differs from PyTorch shape {expected.shape}"
        )
    if not np.isfinite(actual).all():
        raise ExportVerificationError("ONNX output contains non-finite values")
    difference = np.abs(actual.astype(np.float64) - expected.astype(np.float64))
    denominator = np.maximum(np.abs(expected.astype(np.float64)), 1e-12)
    max_abs = float(difference.max()) if difference.size else 0.0
    max_rel = float((difference / denominator).max()) if difference.size else 0.0
    rtol, atol = VERIFICATION_TOLERANCES[precision]
    if not np.allclose(actual, expected, rtol=rtol, atol=atol):
        raise ExportVerificationError(
            f"ONNX output differs from PyTorch on {precision}: "
            f"max_abs={max_abs:.6g}, max_rel={max_rel:.6g}, "
            f"tolerance=(rtol={rtol:g}, atol={atol:g})"
        )
    return {"max_abs_error": max_abs, "max_relative_error": max_rel}


def verify_outputs(
    expected: np.ndarray,
    actual: np.ndarray,
    *,
    precision: str,
    batch_label: str,
) -> dict[str, Any]:
    """Return verification metrics or raise when an export is not faithful."""
    rtol, atol = VERIFICATION_TOLERANCES[precision]
    try:
        metrics = _output_error(expected, actual, precision)
    except ExportVerificationError as error:
        raise ExportVerificationError(f"{batch_label}: {error}") from error
    return {
        "batch": batch_label,
        **metrics,
        "rtol": rtol,
        "atol": atol,
    }
