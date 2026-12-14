"""Smoke test verifying the dostgpt package installs and imports cleanly."""

import dostgpt


def test_package_imports() -> None:
    assert hasattr(dostgpt, "main")
