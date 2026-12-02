#!/usr/bin/env python3
"""Register the local Node adapter using DCC's shared first-byte file lock."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import sys
import threading
import time


@contextlib.contextmanager
def registry_lock(path):
    with path.open('a+b') as handle:
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == 'nt':
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def write_entry(directory, entry, remove=False):
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / 'services.json'
    temporary = directory / f'.tmp.{os.getpid()}.photoshop.json'
    with registry_lock(directory / 'services.lock'):
        existing = json.loads(target.read_text(encoding='utf-8-sig')) if target.exists() else []
        if not isinstance(existing, list):
            raise ValueError('Unsupported registry layout; refusing to overwrite it')
        entries = [item for item in existing if item.get('instance_id') != entry['instance_id']]
        if not remove:
            now = time.time_ns()
            entry['last_heartbeat'] = {'secs_since_epoch': now // 1_000_000_000, 'nanos_since_epoch': now % 1_000_000_000}
            entries.append(entry)
        temporary.write_text(json.dumps(entries, indent=2), encoding='utf-8')
        temporary.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--registry-dir', required=True)
    parser.add_argument('--instance-id', required=True)
    parser.add_argument('--port', required=True, type=int)
    parser.add_argument('--pid', required=True, type=int)
    args = parser.parse_args()
    directory = Path(args.registry_dir).expanduser().resolve()
    now = time.time_ns()
    entry = {'schema_version': 1, 'dcc_type': 'photoshop', 'instance_id': args.instance_id,
             'host': '127.0.0.1', 'port': args.port, 'pid': args.pid, 'status': 'available',
             'adapter_dcc': 'photoshop', 'adapter_version': '1.0.0',
             'registered_at': {'secs_since_epoch': now // 1_000_000_000, 'nanos_since_epoch': now % 1_000_000_000},
             'metadata': {'mcp_url': f'http://127.0.0.1:{args.port}/mcp',
                          'bridge_type': 'stdio-rest', 'server_name': 'dcc-mcp-photoshop'}}
    stopped = threading.Event()
    def watch_parent():
        sys.stdin.buffer.read()
        stopped.set()
    threading.Thread(target=watch_parent, daemon=True).start()
    try:
        write_entry(directory, entry)
        print(json.dumps({'registered': True}), flush=True)
        while not stopped.wait(5):
            write_entry(directory, entry)
    finally:
        write_entry(directory, entry, remove=True)


if __name__ == '__main__':
    main()
