#!/usr/bin/env python3
"""Check public panel, apex and wildcard coverage without credentials."""
import re
import socket
import ssl
import sys
import time


def remaining(cert, base, now):
    names = {name.lower() for kind, name in cert['subjectAltName'] if kind == 'DNS'}
    if '*.' + base not in names:
        raise ValueError('missing wildcard')
    days = int((ssl.cert_time_to_seconds(cert['notAfter']) - now) // 86400)
    if days < 14:
        raise ValueError('expiry within 14 days')
    return days


def main(base):
    label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if len(base) > 249 or not re.fullmatch(label + r'(?:\.' + label + ')+', base):
        raise SystemExit('Invalid base domain')
    ctx = ssl.create_default_context()
    for host in (base, 'www.' + base):
        try:
            with socket.create_connection((host, 443), timeout=8) as tcp:
                with ctx.wrap_socket(tcp, server_hostname=host) as tls:
                    days = remaining(tls.getpeercert(), base, time.time())
        except (OSError, ValueError, KeyError) as error:
            raise SystemExit(f'Public TLS check failed for {host}: {error}') from None
        print(f'{host} TLS verified, {days} full days remaining')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: check-edge-tls.py BASE_DOMAIN')
    main(sys.argv[1])
