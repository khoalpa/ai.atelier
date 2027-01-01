"""Files that the local API and this service both read and write while running.

Windows refuses to replace a file while any process has it open, even for reading,
and refuses to open a file at the moment it is replaced. Both pass quickly, so each
operation is tried again for about a second before the original error is raised.
"""
import os
import time
import uuid
from pathlib import Path

WAITS = (.01, .02, .05, .1, .2, .3, .3)


def _retry(action):
    for wait in WAITS:
        try:
            return action()
        except PermissionError:
            time.sleep(wait)
    return action()


def read_text(file):
    # Windows PowerShell starts a UTF-8 file with a byte order mark, which JSON does not allow.
    return _retry(lambda: Path(file).read_text(encoding='utf-8-sig'))


def write_text(file, text):
    """Replace the whole file at once, so that no reader sees part of it."""
    file = Path(file)
    temp = file.with_name(file.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        temp.write_text(text, encoding='utf-8')
        _retry(lambda: os.replace(temp, file))
    finally:
        temp.unlink(missing_ok=True)
