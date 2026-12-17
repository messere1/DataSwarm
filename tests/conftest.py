"""Register product test isolation without copying base fixtures."""

import logging
import shutil
import tempfile
from pathlib import Path

import pytest

pytest_plugins = ["tests.dataswarm_fixtures"]

# Both Swarm and the extracted Gateway resolve configuration at import time.
# Collection happens before fixtures, so install a private home before importing either.
_collection_home = tempfile.TemporaryDirectory(prefix="jiuwenswarm-test-home-")
_test_environment = pytest.MonkeyPatch()
_home = Path(_collection_home.name)
_data = _home / ".jiuwenswarm"
_config = _data / "config"
_config.mkdir(parents=True)
shutil.copyfile(Path(__file__).resolve().parents[1] / "jiuwenswarm/resources/config.yaml", _config / "config.yaml")
for _name, _value in {
    "HOME": _home,
    "USERPROFILE": _home,
    "JIUWENSWARM_HOME": _home,
    "JIUWENSWARM_DATA_DIR": _data,
    "JIUWENSWARM_CONFIG_DIR": _config,
    "XDG_CONFIG_HOME": _home / ".config",
    "XDG_DATA_HOME": _home / ".local/share",
}.items():
    _test_environment.setenv(_name, str(_value))


def pytest_unconfigure(config):
    """Release log files under the private home, then restore the environment and remove the home."""
    # Windows cannot remove the private collection home while its log is open.
    loggers = [logging.getLogger()]
    loggers.extend(
        logger for logger in logging.Logger.manager.loggerDict.values() if isinstance(logger, logging.Logger)
    )
    for logger in loggers:
        for handler in list(logger.handlers):
            if not isinstance(handler, logging.FileHandler):
                continue
            if Path(handler.baseFilename).resolve().is_relative_to(_home.resolve()):
                logger.removeHandler(handler)
                handler.close()
    _test_environment.undo()
    _collection_home.cleanup()
