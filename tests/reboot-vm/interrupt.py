"""Stop only the QEMU child created here during the second boot of the pool lab."""
import os
from pathlib import Path
import subprocess
import sys
import time


def interrupt(options):
    work = Path.cwd()
    if (os.geteuid() == 0 or work.parent != Path('/tmp') or not work.name.startswith('zh-reboot-')
            or 'type=1,serial=ZH-DISPOSABLE-REBOOT' not in options or 'file:restored.log' not in options
            or (work / 'seed/pools').read_text().strip() != '300'):
        raise SystemExit('Only the disposable 300-pool guest is supported')
    log = work / 'restored.log'
    if log.exists() or (work / 'interrupted.log').exists():
        raise SystemExit('Unexpected previous console log')
    with subprocess.Popen(['qemu-system-x86_64', *options]) as guest:
        try:
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                if guest.poll() is not None:
                    raise RuntimeError('Guest exited before the storage unit started')
                if log.exists() and any(b'Starting' in line and b'zawertun-storage.service' in line
                                        for line in log.read_bytes().splitlines()):
                    break
                time.sleep(.05)
            else:
                raise TimeoutError('No storage unit start on the guest console')
            time.sleep(2.2)
            guest.kill()
            if guest.wait(timeout=10) != -9:
                raise RuntimeError('Unexpected interrupt result')
        finally:
            if guest.poll() is None:
                guest.kill()
    # Check the final log *after* QEMU exited so no late READY line can race the check.
    for line in log.read_bytes().splitlines():
        if ((b'Started' in line and b'zawertun-storage.service' in line)
                or (b'Starting' in line and b'docker.service' in line)
                or b'ZH_BOOT_OK' in line or b'FAILED' in line):
            raise RuntimeError('Guest did not stop in the expected startup window')
    log.rename(work / 'interrupted.log')
    print('Interrupted guest during storage startup, before Docker', flush=True)


if __name__ == '__main__':
    interrupt(sys.argv[1:])
