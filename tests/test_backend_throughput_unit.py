from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

from config import ModelingMode
from core import naming
from core.pipeline.processing_ops import bilateral_filter


def test_same_second_export_names_stay_distinct_and_parse(monkeypatch):
    monkeypatch.setattr(naming, "_get_timestamp", lambda: "20261210_120000")
    with ThreadPoolExecutor(max_workers=8) as pool:
        paths = list(pool.map(
            lambda _: naming.generate_model_filename("art", ModelingMode.PIXEL, "BW", unique=True),
            range(32),
        ))
    assert len(set(paths)) == len(paths)
    for path in paths:
        parsed = naming.parse_filename(path)
        assert parsed["base_name"] == "art"
        assert parsed["timestamp"] == "20261210_120000"


def test_opencl_driver_failure_uses_cpu_filter(monkeypatch):
    monkeypatch.setenv("LUMINA_OPENCL_BILATERAL", "1")
    monkeypatch.setattr(bilateral_filter, "_MIN_OPENCL_PIXELS", 1)
    monkeypatch.setattr(cv2.ocl, "useOpenCL", lambda: True)

    class Device:
        def type(self):
            return cv2.ocl.DEVICE_TYPE_GPU

    monkeypatch.setattr(cv2.ocl, "Device_getDefault", Device)

    def fail_upload(_source):
        raise cv2.error("test driver failure")

    monkeypatch.setattr(cv2, "UMat", fail_upload)
    source = np.random.default_rng(17).integers(0, 256, (32, 48, 3), dtype=np.uint8)
    expected = cv2.bilateralFilter(source, 9, 10, 10)
    np.testing.assert_array_equal(bilateral_filter.apply_bilateral_filter(source, 10), expected)
