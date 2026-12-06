from batteryland.scheduler.contract import GpuResources, NodeResources
from batteryland.scheduler.resources import choose_device


def gpu(index: int, free: int) -> GpuResources:
    return GpuResources(cuda_index=index, uuid=f"GPU-{index}", total_bytes=free, free_bytes=free)


def test_auto_chooses_available_cuda_device_and_explicit_never_remaps():
    snapshot = NodeResources(gpus=(gpu(0, 0), gpu(1, 900)))
    assert choose_device("auto", snapshot) == "cuda:1"
    assert choose_device("cuda:1", snapshot) == "cuda:1"
    assert choose_device("cuda:0", snapshot) is None
    assert choose_device("cpu", snapshot) is None
