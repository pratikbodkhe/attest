import pytest


@pytest.mark.parametrize("v", ["a::b", "c/d", "e f", "g > h", "é"])
def test_name(v):
    assert v
