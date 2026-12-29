# 保存识别日志并清理超限日志。
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta
import json
import re
from pathlib import Path
import sys
import threading
import uuid

_active = ContextVar('recognition_trace', default=None)
_lock = threading.Lock()
RETENTION_DAYS = 7
MAX_TOTAL_BYTES = 100 * 1024 * 1024
MAX_FILE_BYTES = 10 * 1024 * 1024


def cleanup(folder, now):
    base = folder.resolve()
    cutoff = now.date() - timedelta(days=RETENTION_DAYS - 1)
    files = []
    directories = []
    for day in folder.iterdir():
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day.name) or day.is_symlink() or not day.is_dir():
            continue
        if day.resolve().parent != base:
            continue
        try:
            date = datetime.strptime(day.name, '%Y-%m-%d').date()
        except ValueError:
            continue
        directories.append(day)
        for path in day.iterdir():
            if not re.fullmatch(r'events(?:-[0-9a-f]{32})?\.jsonl', path.name) or path.is_symlink() or not path.is_file():
                continue
            if path.resolve().parent != day.resolve():
                continue
            if date < cutoff:
                path.unlink()
            else:
                stat = path.stat()
                files.append((stat.st_mtime_ns, path, stat.st_size))
    total = sum(size for _, _, size in files)
    for _, path, size in sorted(files):
        if total <= MAX_TOTAL_BYTES:
            break
        path.unlink()
        total -= size
    for day in directories:
        try:
            day.rmdir()  # 仅清理空目录
        except OSError:
            pass


def new_id():
    return uuid.uuid4().hex


def write(root, trace_id, stage, data):
    now = datetime.now().astimezone()
    folder = Path(root) / 'logs' / 'recognition' / now.strftime('%Y-%m-%d')
    entry = {'time': now.isoformat(), 'trace_id': trace_id,
             'stage': stage, 'data': data}
    encoded = (json.dumps(entry, ensure_ascii=False, default=str) + '\n').encode('utf-8')
    try:
        with _lock:
            folder.mkdir(parents=True, exist_ok=True)
            current = folder / 'events.jsonl'
            if current.exists() and current.stat().st_size + len(encoded) > MAX_FILE_BYTES:
                current.rename(folder / ('events-' + new_id() + '.jsonl'))
            with current.open('ab') as stream:
                stream.write(encoded)
            cleanup(folder.parent, now)
    except OSError:
        print('识别日志写入失败', file=sys.stderr)


@contextmanager
def scope(root, trace_id):
    token = _active.set((root, trace_id))
    try:
        yield
    finally:
        _active.reset(token)


def model_response(content):
    target = _active.get()
    if target:
        write(*target, 'model.response', content)
