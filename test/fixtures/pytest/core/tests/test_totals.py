import pytest

from totals import add, double, label


class TestTotals:
    def test_adds(self):
        assert add(1, 2) == 3
        assert add(2, 2) == 4

    def test_raises(self):
        with pytest.raises(TypeError):
            add(1, None)

    class TestInner:
        def test_deep(self):
            assert double(2) == 4


@pytest.mark.parametrize("n", [1, 2])
def test_doubles(n):
    assert double(n) == n * 2


def test_free():
    assert add(0, 0) == 0


def test_labels():
    assert label(3) == "total 3"


@pytest.mark.skip(reason="later")
def test_later():
    assert add(1, 1) == 2
