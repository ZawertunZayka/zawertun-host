"""Shared strict nonsecret physical disk policy, in binary MiB."""
import re

DISK_DEFAULTS = {'PLATFORM_STORAGE_MB': '122880', 'HOST_DISK_RESERVE_MB': '5120'}
MAX_DISK_MIB = 1048576  # 1 TiB; explicit review required above single-host support.


def disk_policy(settings):
    values = {}
    for key, default in DISK_DEFAULTS.items():
        value = settings.get(key, default)
        if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,6}', value):
            raise ValueError('Disk policy limits must be canonical decimal integers')
        values[key] = int(value)
    if not 64 <= values['PLATFORM_STORAGE_MB'] <= MAX_DISK_MIB:
        raise ValueError('Platform disk budget is outside its supported range')
    if not 5120 <= values['HOST_DISK_RESERVE_MB'] <= MAX_DISK_MIB:
        raise ValueError('Host disk reserve is outside its supported range')
    return values
