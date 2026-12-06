import numpy as np
import pytest
from sklearn.preprocessing import StandardScaler

from batteryland.providers.deeplatform.export.bundle import (
    ExportVerificationError,
    forward_input_names,
    scaler_plan,
    select_tensor_arguments,
    verify_outputs,
)


class DemoModel:
    def forward(
        self,
        cycle_curve_data,
        curve_attn_mask,
        return_embedding=False,
        knowledge=False,
    ) -> None:
        raise NotImplementedError


class VarArgsModel:
    def forward(self, *args) -> None:
        raise NotImplementedError


def test_forward_names_skip_defaulted_switches() -> None:
    assert forward_input_names(DemoModel()) == ("cycle_curve_data", "curve_attn_mask")


def test_forward_names_reject_varargs() -> None:
    with pytest.raises(ValueError, match=r"not \*args"):
        forward_input_names(VarArgsModel())


def test_batch_tensors_map_to_leading_forward_parameters() -> None:
    curves = np.zeros((2, 3, 4), dtype=np.float32)
    mask = np.ones((2, 3), dtype=np.float32)
    batch = [curves, mask, np.array([1.0, 2.0]), ["a.pkl", "b.pkl"]]
    names, selected = select_tensor_arguments(batch, DemoModel())
    assert names == ("cycle_curve_data", "curve_attn_mask")
    assert selected == (curves, mask)


def test_batch_mapping_reports_missing_tensors() -> None:
    batch = [np.zeros((2, 3), dtype=np.float32), "only one tensor"]
    with pytest.raises(ValueError, match="only 1 tensors"):
        select_tensor_arguments(batch, DemoModel())


def test_plain_single_feature_scaler_is_foldable() -> None:
    scaler = StandardScaler().fit(np.array([[100.0], [200.0]]))
    plan = scaler_plan(scaler)
    assert plan["foldable"] is True
    assert plan["reason"] is None
    assert plan["mean"] == pytest.approx(150.0)
    assert plan["scale"] == pytest.approx(50.0)
    assert plan["parameters"]["n_features_in_"] == 1
    assert plan["attributes"] == {}


def test_scaler_with_extra_attributes_stays_raw() -> None:
    scaler = StandardScaler().fit(np.array([[1.0], [2.0]]))
    scaler.xq_log_eol_ = True
    plan = scaler_plan(scaler)
    assert plan["foldable"] is False
    assert "extra fitted attributes" in str(plan["reason"])
    assert plan["attributes"] == {"xq_log_eol_": True}
    assert plan["parameters"]["mean_"] == [1.5]


def test_multi_feature_scaler_stays_raw() -> None:
    plan = scaler_plan(StandardScaler().fit(np.array([[1.0, 2.0], [3.0, 4.0]])))
    assert plan["foldable"] is False
    assert "one input feature" in str(plan["reason"])


def test_verification_accepts_close_graph() -> None:
    expected = np.array([[100.0], [200.0]], dtype=np.float32)
    actual = expected + np.float32(1e-5)
    report = verify_outputs(expected, actual, precision="fp32", batch_label="example")
    assert report["batch"] == "example"
    assert report["max_abs_error"] < 1e-4


def test_verification_rejects_wrong_graph() -> None:
    expected = np.array([[100.0], [200.0]], dtype=np.float32)
    actual = expected + np.float32(1.0)
    with pytest.raises(ExportVerificationError, match="example.*max_abs"):
        verify_outputs(expected, actual, precision="fp32", batch_label="example")


def test_verification_rejects_wrong_shape() -> None:
    with pytest.raises(ExportVerificationError, match="shape"):
        verify_outputs(
            np.zeros((2, 1), dtype=np.float32),
            np.zeros((2, 2), dtype=np.float32),
            precision="fp32",
            batch_label="example",
        )
