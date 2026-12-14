#!/usr/bin/env python3
"""Create a private configuration for a new installation."""
import argparse
import os
import pathlib
import secrets


def init_env(root: pathlib.Path, *, school=False) -> None:
    profile = {
        'MAX_PROJECTS': '5', 'USER_STORAGE_MB': '512',
        'PROJECT_STORAGE_MB': '512', 'PLATFORM_STORAGE_MB': '163840',
    } if school else {}
    generated = {
        name: secrets.token_hex(32)
        for name in (
            'PG_PASSWORD', 'PG_ADMIN_PASSWORD', 'MYSQL_ROOT_PASSWORD',
            'ADMIN_DB_PASSWORD', 'ENCRYPTION_KEY', 'TELEGRAM_INTERNAL_API_SECRET',
        )
    }
    template = (root / '.env.example').read_text()
    content = []
    seen = set()
    for line in template.splitlines(keepends=True):
        name, separator, value = line.partition('=')
        if school and separator and name == 'STORAGE_MODE':
            raise ValueError('Template already selects a storage mode')
        if separator and name in profile:
            if name in seen:
                raise ValueError('Duplicate school storage setting')
            seen.add(name)
            line = f'{name}={profile[name]}\n'
        if separator and name in generated:
            if value.strip():
                raise ValueError(f'{name} must be empty in the template')
            line = f'{name}={generated.pop(name)}\n'
        content.append(line)
    if school:
        if seen != profile.keys():
            raise ValueError('Missing school storage settings in template')
        content.append('\nSTORAGE_MODE=account\n')
    if generated:
        raise ValueError('Missing keys in .env.example: ' + ', '.join(generated))
    fd = os.open(root / '.env', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.writelines(content)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--school', action='store_true',
                        help='Fresh setup only: five projects sharing 512 MiB, 160 GiB platform budget')
    args = parser.parse_args()
    try:
        init_env(pathlib.Path(__file__).resolve().parents[1], school=args.school)
    except FileExistsError:
        raise SystemExit('.env already exists. Its values were preserved.')
    print('Created .env with generated secrets. Configure email before opening registration.')
