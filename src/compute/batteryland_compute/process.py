"""Bound a compute process to its launcher and limit untrusted inputs."""

import ctypes
import os
import sys

_MEMORY_CAP = 6 * 1024**3


def _linux(parent: int | None, limit: bool) -> None:
    import resource
    import signal

    if limit:
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        if soft == resource.RLIM_INFINITY or soft > _MEMORY_CAP:
            resource.setrlimit(resource.RLIMIT_AS, (_MEMORY_CAP, hard))
    if parent is not None:
        libc = ctypes.CDLL(None, use_errno=True)
        # PR_SET_PDEATHSIG is not retroactive. Recheck after installing it.
        if libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
            raise OSError(ctypes.get_errno(), "Cannot bind worker lifetime")
        if os.getppid() != parent:
            sys.exit(16)


def _limit_windows(kernel) -> None:
    """Limit committed memory with a job owned by this process."""
    from ctypes import c_size_t, c_ulonglong, wintypes

    class ExtendedLimitInformation(ctypes.Structure):
        # JOBOBJECT_BASIC_LIMIT_INFORMATION followed by the extended fields.
        _fields_ = [
            ("PerProcessUserTimeLimit", c_ulonglong),
            ("PerJobUserTimeLimit", c_ulonglong),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", c_size_t),
            ("MaximumWorkingSetSize", c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
            ("IoInfo", c_ulonglong * 6),
            ("ProcessMemoryLimit", c_size_t),
            ("JobMemoryLimit", c_size_t),
            ("PeakProcessMemoryUsed", c_size_t),
            ("PeakJobMemoryUsed", c_size_t),
        ]

    limits = ExtendedLimitInformation()
    limits.LimitFlags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    limits.ProcessMemoryLimit = _MEMORY_CAP
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    job = wintypes.HANDLE(kernel.CreateJobObjectW(None, None))
    try:
        if not job or not kernel.SetInformationJobObject(
            job, 9, ctypes.byref(limits), ctypes.sizeof(limits)
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel.AssignProcessToJobObject(job, wintypes.HANDLE(-1)):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        # An assigned job stays active until its last process exits.
        if job:
            kernel.CloseHandle(job)


def _windows(parent: int | None, limit: bool) -> None:
    from ctypes import wintypes
    from threading import Thread

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    if limit:
        _limit_windows(kernel)
    if parent is None:
        return

    # A Windows venv can insert python.exe between Bun and the worker.
    # Stop on both cancellation of that launcher and exit of the server.
    owners = {parent, os.getppid()}
    handles = (wintypes.HANDLE * len(owners))()
    kernel.OpenProcess.restype = wintypes.HANDLE
    for index, pid in enumerate(owners):
        handles[index] = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
        if not handles[index]:
            sys.exit(16)

    def watch():
        kernel.WaitForMultipleObjects(len(handles), handles, False, -1)
        os._exit(16)

    Thread(target=watch, daemon=True).start()


def guard_worker(action: str, parent: int | None) -> None:
    """CUDA needs a large virtual address space, unlike decoders and ONNX."""
    cuda = (action == "info" and "training" in sys.argv[2:]) or action in (
        "train",
        "weights",
        "study-embed",
        "diagnose",
        "export",
    )
    if sys.platform == "win32":
        owner = os.environ.get("BATTERYLAND_PARENT_PID")
        _windows(int(owner) if owner else parent, not cuda)
    elif sys.platform == "linux":
        _linux(parent, not cuda)
