"""Regression coverage for the optional GPU quantizer and exact mesh counts."""

import cv2
import numpy as np
import pytest
from scipy import ndimage

from core import gpu_mesh_contacts, layered_meshing
from core.opencl_compute import OpenCLError, get_program
from core.pipeline.processing_ops import gpu_kmeans, kmeans_quantizer


@pytest.fixture(scope="module")
def opencl_device():
    try:
        get_program("__kernel void probe(__global int *output) { output[0] = 1; }")
    except OpenCLError as exc:
        pytest.skip(f"OpenCL GPU unavailable: {exc}")


def test_gpu_kmeans_handles_mask_and_projects_onto_full_image(monkeypatch, opencl_device):
    monkeypatch.setenv("LUMINA_OPENCL_COMPUTE", "0")
    monkeypatch.setenv("LUMINA_OPENCL_KMEANS", "1")
    monkeypatch.setattr(kmeans_quantizer, "KMEANS_PIXEL_THRESHOLD", 32_768)
    pixels = np.random.default_rng(51).integers(0, 256, (270, 270, 3), dtype=np.uint8)
    mask = np.ones((270, 270), dtype=bool)
    mask[:20] = False
    quantize_gpu = gpu_kmeans.try_quantize_gpu
    projected = []

    def checked_quantize(training, projection, *args, **kwargs):
        result = quantize_gpu(training, projection, *args, **kwargs)
        assert result is not None
        projected.append((len(training), len(projection)))
        return result

    monkeypatch.setattr(kmeans_quantizer, "try_quantize_gpu", checked_quantize)
    result = kmeans_quantizer.quantize_colors(pixels, 12, mask=mask)
    assert projected == [(32_768, 67_500)]
    np.testing.assert_array_equal(result[~mask], pixels[~mask])
    assert len(np.unique(result[mask], axis=0)) <= 12
    assert cv2.norm(result[mask], pixels[mask], cv2.NORM_L2SQR) > 0


def test_gpu_result_and_cpu_fallback_have_separate_cache_entries(monkeypatch):
    pixels = np.tile(np.arange(256, dtype=np.uint8)[None, :, None], (256, 1, 3))
    monkeypatch.delenv("LUMINA_OPENCL_COMPUTE", raising=False)
    monkeypatch.delenv("LUMINA_OPENCL_KMEANS", raising=False)
    expected = kmeans_quantizer.quantize_colors(pixels, 8)
    monkeypatch.setenv("LUMINA_OPENCL_COMPUTE", "1")

    def driver_unavailable(_source):
        raise OpenCLError("injected driver failure")

    monkeypatch.setattr(gpu_kmeans, "get_program", driver_unavailable)
    fallback = kmeans_quantizer.quantize_colors(pixels, 8)
    np.testing.assert_array_equal(fallback, expected)

    monkeypatch.setattr(
        kmeans_quantizer, "try_quantize_gpu",
        lambda training, *_args, **_kwargs: np.full_like(training, 31),
    )
    result = kmeans_quantizer.quantize_colors(pixels, 8)
    assert np.all(result == 31)
    monkeypatch.delenv("LUMINA_OPENCL_COMPUTE")
    np.testing.assert_array_equal(kmeans_quantizer.quantize_colors(pixels, 8), expected)


@pytest.mark.parametrize("shape", [(1, 33, 25), (3, 19, 1), (7, 51, 43)])
def test_opencl_integer_mesh_contacts_match_cpu(shape, opencl_device):
    rng = np.random.default_rng(51)
    selected = rng.random(shape) > 0.83
    labels, _ = ndimage.label(selected)
    widths = rng.integers(1, 6, len(labels), dtype=np.int64)
    expected = layered_meshing._count_source_contacts(selected, labels, widths)
    assert gpu_mesh_contacts._count_contacts(labels, widths) == expected


def test_mesh_gpu_counts_preserve_indexed_surfaces(monkeypatch, opencl_device):
    selected = np.zeros((2, 4, 4), dtype=np.int8)
    selected[0, 0, 0] = selected[0, 1, 1] = selected[1, 2, 2] = 1
    z_edges = np.array([0, 3, 7])
    monkeypatch.delenv("LUMINA_OPENCL_COMPUTE", raising=False)
    monkeypatch.delenv("LUMINA_OPENCL_MESH_CONTACTS", raising=False)
    expected = layered_meshing.build_labeled_surface_mesh(selected, material_id=1, height_px=4, z_edges=z_edges)
    monkeypatch.setenv("LUMINA_OPENCL_COMPUTE", "1")
    monkeypatch.setattr(gpu_mesh_contacts, "_MIN_VOXELS", 1)

    def fail_cpu(*_args):
        pytest.fail("GPU mesh integration took the CPU fallback")

    monkeypatch.setattr(layered_meshing, "_count_source_contacts", fail_cpu)
    result = layered_meshing.build_labeled_surface_mesh(selected, material_id=1, height_px=4, z_edges=z_edges)
    np.testing.assert_array_equal(result.vertices, expected.vertices)
    np.testing.assert_array_equal(result.faces, expected.faces)
    assert result.metadata["layered_mesh_stats"] == expected.metadata["layered_mesh_stats"]
