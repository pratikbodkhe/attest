"""The pytest side of attest run: one JSON line per event in <attest_report>/report.jsonl.

Python decides nothing about proof. It reports what pytest did (starts, reports, ends, collection
errors, how the session ended) and attest run turns that into receipts.
"""
import ast
import bdb
import json
import os
import sys
import threading

import pytest

VERSION = 0
OPTIONS = [
    ("collectonly", "--collect-only"),
    ("setuponly", "--setup-only"),
    ("setupplan", "--setup-plan"),
    ("showfixtures", "--fixtures"),
    ("show_fixtures_per_test", "--fixtures-per-test"),
    ("markers", "--markers"),
    ("looponfail", "--looponfail"),
]
PROPERTY = "attest"
# The report folder reaches this process through the environment and goes out of it here, so no test sees it.
REPORT = os.environ.pop("ATTEST_PYTEST_REPORT", "")


class State:
    def __init__(self, config):
        self.config = config
        self.pid = os.getpid()
        self.folder = REPORT
        self.top = config.getini("attest_top")
        self.worker = hasattr(config, "workerinput")
        self.fd = None
        self.call = None
        self.checks = {}
        self.open = {}
        self.narrowed = False
        self.cut = False
        self.counting = counting_on(config)

    def write(self, record):
        if self.worker or os.getpid() != self.pid:
            return
        if self.fd is None:
            self.fd = os.open(
                os.path.join(self.folder, "report.jsonl"),
                os.O_WRONLY | os.O_CREAT | os.O_APPEND,
                0o600,
            )
        line = json.dumps(dict({"version": VERSION}, **record)) + "\n"
        os.write(self.fd, line.encode("utf8"))


_state = None

def counting_on(config):
    return config.getoption("assertmode", "plain") == "rewrite" and config.pluginmanager.hasplugin("assertion")


def pytest_addoption(parser):
    parser.addini("attest_top", "git top level of the project", default="")


def _major(version):
    try:
        return int(version.split(".")[0])
    except ValueError:
        return 0


@pytest.hookimpl(tryfirst=True)
def pytest_load_initial_conftests(early_config, parser, args):
    if not early_config.getini("attest_top"):
        return
    state = State(early_config)
    reason = None
    if _major(pytest.__version__) < 8:
        reason = {"reason": "old-pytest", "pytest": pytest.__version__}
    else:
        known = early_config.known_args_namespace
        for dest, name in OPTIONS:
            if getattr(known, dest, False):
                reason = {"reason": "option", "option": name}
                break
    if reason:
        state.write(dict(reason, kind="refused"))
        raise pytest.UsageError("attest run stopped this run before any test ran")


def pytest_configure(config):
    global _state
    if not config.getini("attest_top"):
        return
    _state = State(config)


def _on():
    return _state is not None


def pytest_sessionstart(session):
    if _on():
        _state.write({"kind": "session-start", "pytest": pytest.__version__})


@pytest.hookimpl(hookwrapper=True)
def pytest_collection_modifyitems(session, config, items):
    before = len(items)
    yield
    if _on() and len(items) < before:
        _state.narrowed = True


def pytest_collectreport(report):
    if not _on() or _state.worker:
        return
    if report.outcome not in ("failed", "skipped"):
        return
    kind = "collect-error" if report.outcome == "failed" else "file-skipped"
    if kind == "file-skipped" and not report.nodeid.endswith(".py"):
        return
    path = os.path.normpath(os.path.join(str(_state.config.rootpath), report.nodeid))
    _state.write({"kind": kind, "path": path})


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_logstart(nodeid, location):
    if not _on():
        return
    _state.open[nodeid] = _state.open.get(nodeid, 0) + 1
    _state.write({"kind": "test-start", "nodeid": nodeid})


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_logfinish(nodeid, location):
    if not _on():
        return
    _end(nodeid)


def _end(nodeid):
    if _state.open.get(nodeid):
        _state.open[nodeid] -= 1
    _state.write({"kind": "test-end", "nodeid": nodeid})


class Call:
    def __init__(self, item):
        self.item = item
        self.thread = threading.get_ident()
        self.count = 0


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_call(item):
    if not _on():
        yield
        return
    call = Call(item)
    _state.call = call
    try:
        yield
    finally:
        _state.call = None
        _state.checks[item] = call.count


def counts(orig):
    try:
        tree = ast.parse("(" + orig + ")", mode="eval").body
    except SyntaxError:
        return True
    if isinstance(tree, ast.Tuple):
        return False
    if isinstance(tree, ast.BoolOp) and isinstance(tree.op, ast.Or):
        if any(isinstance(v, ast.Constant) and v.value for v in tree.values):
            return False
    return any(isinstance(n, (ast.Name, ast.Attribute, ast.Call)) for n in ast.walk(tree))


def pytest_assertion_pass(item, lineno, orig, expl):
    call = _state.call if _on() else None
    if call is None or call.item is not item or call.thread != threading.get_ident():
        return
    if counts(orig):
        call.count += 1


def _frames(exc):
    tb = exc.__traceback__
    last = None
    while tb is not None:
        last = tb
        tb = tb.tb_next
    return last


def _installed(path):
    parts = path.replace("\\", "/").split("/")
    if "site-packages" in parts or "dist-packages" in parts:
        return True
    try:
        import sysconfig

        real = os.path.realpath(path)
        for key in ("stdlib", "platstdlib", "purelib", "platlib"):
            base = sysconfig.get_paths().get(key)
            if base and real.startswith(os.path.realpath(base) + os.sep):
                return True
    except Exception:
        pass
    return False


def _under(path, top):
    real = os.path.realpath(path)
    top = os.path.realpath(top)
    return real == top or real.startswith(top + os.sep)


def _outside(path, top):
    return _installed(path) or bool(top) and not _under(path, top)


def _imported(top):
    found = set()
    for module in list(sys.modules.values()):
        path = getattr(module, "__file__", None)
        if isinstance(path, str) and path.endswith(".py") and top:
            if not _installed(path) and not _under(path, top):
                found.add(os.path.realpath(path))
    return sorted(found)


def _test_code(path, glob, top):
    loader = glob.get("__loader__")
    if type(loader).__name__ == "AssertionRewritingHook":
        return True
    name = os.path.basename(path)
    if name == "conftest.py" or name.startswith("test_") or name.endswith("_test.py"):
        return True
    real = os.path.realpath(path)
    if top:
        top = os.path.realpath(top)
        if real.startswith(top + os.sep):
            real = real[len(top) + 1 :]
    return any(part in ("tests", "test") for part in os.path.dirname(real).split(os.sep))


def _leaves(exc):
    group = getattr(exc, "exceptions", None)
    if group is not None and type(exc).__name__.endswith("ExceptionGroup"):
        found = []
        for inner in group:
            found.extend(_leaves(inner))
        return found
    return [exc]


def _did_not(exc, tb):
    if not isinstance(exc, pytest.fail.Exception):
        return False
    text = str(exc)
    if not (text.startswith("DID NOT RAISE") or text.startswith("DID NOT WARN")):
        return False
    while tb is not None:
        path = tb.tb_frame.f_code.co_filename
        if "_pytest" in path and os.path.basename(path) in ("raises.py", "python_api.py", "recwarn.py"):
            return True
        tb = tb.tb_next
    return False


def classify(excinfo, when, top):
    if when != "call" or excinfo is None:
        return "other"
    root = excinfo.value
    for leaf in _leaves(root):
        tb = _frames(leaf) or _frames(root)
        if tb is None:
            return "other"
        path = tb.tb_frame.f_code.co_filename
        if isinstance(leaf, AssertionError):
            if not (_outside(path, top) or _test_code(path, tb.tb_frame.f_globals, top)):
                return "other"
        elif not _did_not(leaf, leaf.__traceback__ or root.__traceback__):
            return "other"
    return "check"


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    if not _on():
        return
    try:
        report = outcome.get_result()
    except BaseException:
        return
    failed = report.outcome == "failed" and not hasattr(report, "wasxfail")
    if call.excinfo is not None and isinstance(call.excinfo.value, bdb.BdbQuit):
        _cut()
    inside_call = _state.call is not None and _state.call.item is item
    checks = None
    if report.when == "call" and not inside_call and _state.counting:
        checks = _state.checks.pop(item, None)
    path = getattr(item, "path", None)
    info = {
        "function": isinstance(item, pytest.Function) and str(path).endswith(".py"),
        "file": str(path) if path is not None else None,
        "classes": [n.name for n in item.listchain() if isinstance(n, pytest.Class)],
        "name": item.name,
        "printed": _printed(item.config, item.nodeid),
        "failure": classify(call.excinfo, report.when, _state.top) if failed else None,
        "checks": checks,
    }
    report.user_properties[:] = [p for p in report.user_properties if p[0] != PROPERTY]
    report.user_properties.append((PROPERTY, info))


def _printed(config, nodeid):
    # The node id as pytest prints it: the path of its file from the folder pytest was started in.
    base, colons, rest = nodeid.partition("::")
    try:
        return os.path.relpath(os.path.join(str(config.rootpath), base), str(config.invocation_params.dir)) + colons + rest
    except (ValueError, AttributeError):
        return nodeid


def _info(report):
    for key, value in getattr(report, "user_properties", None) or []:
        if key == PROPERTY and isinstance(value, dict):
            return value
    return {}


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_logreport(report):
    if not _on() or _state.worker:
        return
    info = _info(report)
    _state.write(
        {
            "kind": "test-report",
            "nodeid": report.nodeid,
            "when": str(report.when),
            "outcome": str(report.outcome),
            "xfail": hasattr(report, "wasxfail"),
            "function": info.get("function"),
            "file": info.get("file"),
            "classes": info.get("classes"),
            "name": info.get("name"),
            "printed": info.get("printed"),
            "failure": info.get("failure"),
            "checks": info.get("checks"),
        }
    )
    if report.when not in ("setup", "call", "teardown") and _state.open.get(report.nodeid):
        _end(report.nodeid)


def _cut():
    if not _state.cut:
        _state.cut = True
        _state.write({"kind": "cut-short"})


def pytest_keyboard_interrupt(excinfo):
    # pytest and pytest-xdist each end a session that was stopped on purpose with their own Interrupted.
    if not _on() or type(excinfo.value).__name__ == "Interrupted":
        return
    _cut()


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node, error):
    if _on() and (getattr(node, "workeroutput", None) or {}).get("attest_narrowed"):
        _state.narrowed = True


def _whole(config, session):
    option = config.option
    narrowing = [
        getattr(option, "file_or_dir", None),
        getattr(option, "keyword", None),
        getattr(option, "markexpr", None),
        getattr(option, "deselect", None),
        getattr(option, "ignore", None),
        getattr(option, "ignore_glob", None),
        getattr(option, "lf", None),
        getattr(option, "stepwise", None),
        getattr(option, "stepwise_skip", None),
        getattr(option, "maxfail", None),
        getattr(option, "pyargs", None),
    ]
    return not any(narrowing) and not _state.narrowed and not _stopped(session)


def _stopped(session):
    return bool(getattr(session, "shouldstop", False) or getattr(session, "shouldfail", False))


@pytest.hookimpl(trylast=True)
def pytest_sessionfinish(session, exitstatus):
    if not _on():
        return
    if _state.worker:
        output = getattr(session.config, "workeroutput", None)
        if output is not None:
            output["attest_narrowed"] = _state.narrowed
        return
    stopped = _stopped(session)
    if stopped or _state.cut:
        for nodeid, count in list(_state.open.items()):
            if count:
                _state.write({"kind": "test-abandoned", "nodeid": nodeid})
    _state.write(
        {
            "kind": "session-end",
            "counting": counting_on(session.config),
            "whole": _whole(session.config, session),
            "stopped": stopped,
            "continued": bool(getattr(session.config.option, "continue_on_collection_errors", False)),
            "imported": _imported(_state.top),
        }
    )
