"""Count diagonal contacts between six-connected mesh components on the GPU."""

from __future__ import annotations

import numpy as np

from api.structured_logging import get_logger
from core.opencl_compute import OpenCLError, get_program, opencl_compute_enabled

_log = get_logger(__name__)
_WORKGROUP_SIZE = 128
_MIN_VOXELS = 2_000_000
_MAX_VOXELS = 16_000_000
_CONTACT_SOURCE = r"""
__kernel void count_contacts(__global const int *labels, int nx, int ny, int nz,
                             __global const ulong *widths, __global ulong *counts) {
    int i = get_global_id(0);
    int lane = get_local_id(0);
    int group = get_group_id(0);
    int plane = nx * ny;
    ulong edges = 0;
    ulong points = 0;
    __local ulong group_edges[128];
    __local ulong group_points[128];

    if (i < plane*nz && labels[i] > 0) {
        int z = i / plane;
        int x = i % nx;
        int y = (i / nx) % ny;
        int label = labels[i];
        ulong width = widths[z];
        for (int dy = -1; dy <= 1; ++dy) {
            for (int dx = -1; dx <= 1; ++dx) {
                int axes = (dx != 0) + (dy != 0);
                if (axes == 0 || x+dx < 0 || x+dx >= nx || y+dy < 0 || y+dy >= ny)
                    continue;
                int neighbor = i + dy*nx + dx;
                if (width > 1 || (axes == 2 && dy == 1)) {
                    int same_plane = labels[neighbor];
                    if (same_plane > 0 && same_plane != label) {
                        if (axes == 2 && dy == 1)
                            edges += width;
                        // Adjacent physical layers within a compacted Z plane.
                        if (axes == 1)
                            edges += width - 1;
                        else
                            points += width - 1;
                    }
                }
                if (z+1 < nz) {
                    int next_plane = labels[neighbor + plane];
                    if (next_plane > 0 && next_plane != label) {
                        edges += axes == 1;
                        points += axes == 2;
                    }
                }
            }
        }
    }

    group_edges[lane] = edges;
    group_points[lane] = points;
    barrier(CLK_LOCAL_MEM_FENCE);
    for (int stride = 64; stride > 0; stride /= 2) {
        if (lane < stride) {
            group_edges[lane] += group_edges[lane+stride];
            group_points[lane] += group_points[lane+stride];
        }
        barrier(CLK_LOCAL_MEM_FENCE);
    }
    if (lane == 0) {
        counts[2*group] = group_edges[0];
        counts[2*group+1] = group_points[0];
    }
}
"""


def _count_contacts(labels: np.ndarray, layer_widths: np.ndarray) -> tuple[int, int]:
    labels = np.ascontiguousarray(labels, dtype=np.int32)
    widths = np.ascontiguousarray(layer_widths, dtype=np.uint64)
    workgroups = (labels.size + _WORKGROUP_SIZE - 1) // _WORKGROUP_SIZE
    counts = np.empty((workgroups, 2), dtype=np.uint64)
    nz, ny, nx = labels.shape
    with get_program(_CONTACT_SOURCE).job() as job:
        volume_buffer = job.buffer(labels.nbytes)
        width_buffer = job.buffer(widths.nbytes)
        count_buffer = job.buffer(counts.nbytes)
        job.write(volume_buffer, labels)
        job.write(width_buffer, widths)
        job.run(
            job.kernel("count_contacts"), workgroups * _WORKGROUP_SIZE, _WORKGROUP_SIZE,
            volume_buffer, nx, ny, nz, width_buffer, count_buffer,
        )
        job.read(count_buffer, counts)
    edges, points = counts.sum(axis=0, dtype=np.uint64)
    return int(edges), int(points)


def try_count_contacts(
    labels: np.ndarray, layer_widths: np.ndarray | None,
) -> tuple[int, int] | None:
    """Run the exact integer count, with bounded allocation and CPU fallback."""
    if (
        not opencl_compute_enabled("MESH_CONTACTS")
        or labels.dtype != np.int32
        or not _MIN_VOXELS <= labels.size <= _MAX_VOXELS
    ):
        return None
    nz, ny, nx = labels.shape
    widths = np.ones(nz, dtype=np.uint64) if layer_widths is None else layer_widths
    # At most twelve neighboring pairs per physical cell across both counters.
    if 12 * nx * ny * sum(map(int, widths)) > np.iinfo(np.uint64).max:
        return None
    try:
        return _count_contacts(labels, widths)
    except (OpenCLError, OSError) as exc:
        _log.debug(
            "OpenCL mesh contact count fell back to CPU",
            extra={"event": "opencl_mesh_contacts_cpu_fallback", "error_message": str(exc)},
        )
        return None
