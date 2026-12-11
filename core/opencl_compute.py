"""Small OpenCL 1.2 interface for the converter's optional compute kernels."""

from __future__ import annotations

from contextlib import ExitStack, contextmanager
import ctypes as ct
from functools import lru_cache
import os
import sys
from threading import Lock
from typing import Iterator

import numpy as np

_HANDLE = ct.c_void_p
_INT = ct.c_int32
_UINT = ct.c_uint32
_FLAGS = ct.c_uint64
_SIZE = ct.c_size_t
_PROGRAM_LOCK = Lock()


class OpenCLError(RuntimeError):
    """The GPU could not execute an OpenCL operation."""


def opencl_compute_enabled(operation: str) -> bool:
    """Check a stage override before the general OpenCL opt-in."""
    override = os.getenv(f"LUMINA_OPENCL_{operation}")
    return (override or os.getenv("LUMINA_OPENCL_COMPUTE")) == "1"


def _check(status: int, operation: str) -> None:
    if status != 0:
        raise OpenCLError(f"{operation}: OpenCL status {status}")


def _load_library() -> ct.CDLL:
    if sys.platform == "win32":
        library = ct.WinDLL("OpenCL.dll", winmode=0x800)  # System32
    elif sys.platform == "darwin":
        library = ct.CDLL("/System/Library/Frameworks/OpenCL.framework/OpenCL")
    else:
        library = ct.CDLL("libOpenCL.so.1")

    handle_ptr = ct.POINTER(_HANDLE)
    error_ptr = ct.POINTER(_INT)
    size_ptr = ct.POINTER(_SIZE)
    signatures = {
        "clGetPlatformIDs": (_INT, _UINT, handle_ptr, ct.POINTER(_UINT)),
        "clGetDeviceIDs": (_INT, _HANDLE, _FLAGS, _UINT, handle_ptr, ct.POINTER(_UINT)),
        "clCreateContext": (_HANDLE, _HANDLE, _UINT, handle_ptr, _HANDLE, _HANDLE, error_ptr),
        "clCreateProgramWithSource": (_HANDLE, _HANDLE, _UINT, ct.POINTER(ct.c_char_p), size_ptr, error_ptr),
        "clBuildProgram": (_INT, _HANDLE, _UINT, handle_ptr, ct.c_char_p, _HANDLE, _HANDLE),
        "clGetProgramBuildInfo": (_INT, _HANDLE, _HANDLE, _UINT, _SIZE, _HANDLE, size_ptr),
        "clCreateCommandQueue": (_HANDLE, _HANDLE, _HANDLE, _FLAGS, error_ptr),
        "clCreateKernel": (_HANDLE, _HANDLE, ct.c_char_p, error_ptr),
        "clCreateBuffer": (_HANDLE, _HANDLE, _FLAGS, _SIZE, _HANDLE, error_ptr),
        "clSetKernelArg": (_INT, _HANDLE, _UINT, _SIZE, _HANDLE),
        "clEnqueueNDRangeKernel": (_INT, _HANDLE, _HANDLE, _UINT, size_ptr, size_ptr, size_ptr, _UINT, handle_ptr, handle_ptr),
        "clEnqueueReadBuffer": (_INT, _HANDLE, _HANDLE, _UINT, _SIZE, _SIZE, _HANDLE, _UINT, handle_ptr, handle_ptr),
        "clEnqueueWriteBuffer": (_INT, _HANDLE, _HANDLE, _UINT, _SIZE, _SIZE, _HANDLE, _UINT, handle_ptr, handle_ptr),
        "clReleaseContext": (_INT, _HANDLE),
        "clReleaseProgram": (_INT, _HANDLE),
        "clReleaseCommandQueue": (_INT, _HANDLE),
        "clReleaseKernel": (_INT, _HANDLE),
        "clReleaseMemObject": (_INT, _HANDLE),
        "clFinish": (_INT, _HANDLE),
    }
    for name, (result, *args) in signatures.items():
        function = getattr(library, name)
        function.restype = result
        function.argtypes = args
    return library


def _gpu_device(library: ct.CDLL) -> _HANDLE:
    count = _UINT()
    _check(library.clGetPlatformIDs(0, None, ct.byref(count)), "list OpenCL platforms")
    platforms = (_HANDLE * count.value)()
    _check(library.clGetPlatformIDs(count, platforms, None), "read OpenCL platforms")
    device = _HANDLE()
    for platform in platforms:
        status = library.clGetDeviceIDs(platform, 1 << 2, 1, ct.byref(device), None)
        if status == 0:
            return device
    raise OpenCLError("No OpenCL GPU device is available")


def _create_handle(function, *args) -> _HANDLE:
    status = _INT()
    handle = function(*args, ct.byref(status))
    _check(status.value, function.__name__)
    return _HANDLE(handle)


class OpenCLJob:
    """Buffers and command queue owned by one GPU invocation."""

    def __init__(self, program: OpenCLProgram, cleanup: ExitStack) -> None:
        self._program = program
        self._cleanup = cleanup
        self._lib = program.library
        self._queue = _create_handle(self._lib.clCreateCommandQueue, program.context, program.device, 0)
        cleanup.callback(self._lib.clReleaseCommandQueue, self._queue)

    def buffer(self, size: int) -> _HANDLE:
        buffer = _create_handle(self._lib.clCreateBuffer, self._program.context, 1, size, None)
        self._cleanup.callback(self._lib.clReleaseMemObject, buffer)
        return buffer

    def kernel(self, name: str) -> _HANDLE:
        kernel = _create_handle(self._lib.clCreateKernel, self._program.handle, name.encode("ascii"))
        self._cleanup.callback(self._lib.clReleaseKernel, kernel)
        return kernel

    def write(self, buffer: _HANDLE, array: np.ndarray) -> None:
        _check(self._lib.clEnqueueWriteBuffer(
            self._queue, buffer, 1, 0, array.nbytes, array.ctypes.data, 0, None, None,
        ), "upload OpenCL buffer")

    def read(self, buffer: _HANDLE, array: np.ndarray) -> None:
        _check(self._lib.clEnqueueReadBuffer(
            self._queue, buffer, 1, 0, array.nbytes, array.ctypes.data, 0, None, None,
        ), "download OpenCL buffer")

    def run(self, kernel: _HANDLE, size: int, local_size: int, *args: _HANDLE | int) -> None:
        for index, value in enumerate(args):
            arg = _INT(value) if isinstance(value, int) else value
            _check(self._lib.clSetKernelArg(kernel, index, ct.sizeof(arg), ct.byref(arg)), "set OpenCL kernel arg")
        global_size, workgroup = _SIZE(size), _SIZE(local_size)
        _check(self._lib.clEnqueueNDRangeKernel(
            self._queue, kernel, 1, None, ct.byref(global_size), ct.byref(workgroup), 0, None, None,
        ), "launch OpenCL kernel")

    def finish(self) -> None:
        self._lib.clFinish(self._queue)


class OpenCLProgram:
    """GPU program and context reused for this process's lifetime."""

    def __init__(self, source: str) -> None:
        self.library = library = _load_library()
        self.device = device = _gpu_device(library)
        self.context = _create_handle(library.clCreateContext, None, 1, ct.byref(device), None, None)
        with ExitStack() as cleanup:
            cleanup.callback(library.clReleaseContext, self.context)
            code = ct.c_char_p(source.encode("ascii"))
            self.handle = _create_handle(
                library.clCreateProgramWithSource, self.context, 1, ct.byref(code), None,
            )
            cleanup.callback(library.clReleaseProgram, self.handle)
            status = library.clBuildProgram(self.handle, 1, ct.byref(device), b"-cl-std=CL1.2", None, None)
            if status != 0:
                log_size = _SIZE()
                library.clGetProgramBuildInfo(self.handle, device, 0x1183, 0, None, ct.byref(log_size))
                log = ct.create_string_buffer(log_size.value)
                library.clGetProgramBuildInfo(self.handle, device, 0x1183, log_size, log, None)
                raise OpenCLError(f"OpenCL build failed ({status}): {log.value.decode('utf-8', 'replace')}")
            cleanup.pop_all()

    @contextmanager
    def job(self) -> Iterator[OpenCLJob]:
        with ExitStack() as cleanup:
            job = OpenCLJob(self, cleanup)
            try:
                yield job
            finally:
                job.finish()


@lru_cache(maxsize=None)
def _program(process_id: int, source: str) -> OpenCLProgram | Exception:
    try:
        return OpenCLProgram(source)
    except (OSError, AttributeError, OpenCLError) as exc:
        return exc.with_traceback(None)


def get_program(source: str) -> OpenCLProgram:
    # Prevent simultaneous compilation and avoid reusing inherited GPU contexts.
    with _PROGRAM_LOCK:
        program = _program(os.getpid(), source)
    if isinstance(program, Exception):
        raise OpenCLError(str(program))
    return program
