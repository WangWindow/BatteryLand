"""Sample host resources and map CUDA logical indices to NVML devices."""

import os

import psutil

from batteryland.scheduler.contract import GpuResources, NodeResources

try:
    import pynvml
except ImportError:  # NVIDIA tools are optional for data-only deployments.
    pynvml = None

NVML_UNAVAILABLE = "NVIDIA management library (pynvml) is not installed"


def choose_device(requested: str, snapshot: NodeResources) -> str | None:
    available = {
        f"cuda:{gpu.cuda_index}": gpu
        for gpu in snapshot.gpus
        if isinstance(gpu.free_bytes, int) and gpu.free_bytes > 0
    }
    if requested == "auto":
        if not available:
            return None
        return max(available, key=lambda key: available[key].free_bytes)
    return requested if requested in available else None


class ResourceSampler:
    def sample(self) -> NodeResources:
        memory = psutil.virtual_memory()
        gpus: list[GpuResources] = []
        reason: str | None = None
        library = pynvml
        if library is None:
            return NodeResources(
                cpu_percent=psutil.cpu_percent(interval=None),
                memory_total=memory.total,
                memory_available=memory.available,
                gpus=(),
                reason=NVML_UNAVAILABLE,
            )
        try:
            library.nvmlInit()
            count = library.nvmlDeviceGetCount()
            devices = []
            for physical_index in range(count):
                handle = library.nvmlDeviceGetHandleByIndex(physical_index)
                uuid = library.nvmlDeviceGetUUID(handle)
                uuid = uuid.decode() if isinstance(uuid, bytes) else uuid
                devices.append((physical_index, uuid, handle))
            visible = os.environ.get("CUDA_VISIBLE_DEVICES")
            if visible is None:
                mapped = devices
            else:
                mapped = []
                for token in visible.split(","):
                    token = token.strip()
                    if token.isdecimal():
                        match = next((value for value in devices if value[0] == int(token)), None)
                    else:
                        match = next((value for value in devices if value[1] == token), None)
                    if match is None:
                        raise ValueError("CUDA_VISIBLE_DEVICES has an unknown or unsupported GPU")
                    mapped.append(match)
                if len({item[1] for item in mapped}) != len(mapped):
                    raise ValueError("CUDA_VISIBLE_DEVICES contains duplicate GPUs")
            for logical_index, (_, uuid, handle) in enumerate(mapped):
                mem = library.nvmlDeviceGetMemoryInfo(handle)
                utilization = library.nvmlDeviceGetUtilizationRates(handle)
                try:
                    process_pids = tuple(
                        int(process.pid)
                        for process in library.nvmlDeviceGetComputeRunningProcesses(handle)
                    )
                except library.NVMLError:
                    process_pids = None
                gpus.append(
                    GpuResources(
                        cuda_index=logical_index,
                        uuid=uuid,
                        total_bytes=mem.total,
                        free_bytes=mem.free,
                        used_bytes=mem.used,
                        utilization_percent=float(utilization.gpu),
                        process_pids=process_pids,
                        reason=None,
                    )
                )
        except (library.NVMLError, ValueError) as exc:
            gpus = []
            reason = str(exc)
        finally:
            try:
                library.nvmlShutdown()
            except library.NVMLError:
                pass
        return NodeResources(
            cpu_percent=psutil.cpu_percent(interval=None),
            memory_total=memory.total,
            memory_available=memory.available,
            gpus=tuple(gpus),
            reason=reason,
        )
