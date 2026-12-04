#!/usr/bin/env python3
"""Create a private configuration for a new installation."""
import os
import pathlib
import secrets


def init_env(root: pathlib.Path) -> None:
    generated = {
        name: secrets.token_hex(32)
        for name in (
            'PG_PASSWORD', 'PG_ADMIN_PASSWORD', 'MYSQL_ROOT_PASSWORD',
            'ADMIN_DB_PASSWORD', 'ENCRYPTION_KEY', 'TELEGRAM_INTERNAL_API_SECRET',
        )
    }
    template = (root / '.env.example').read_text()
    content = []
    for line in template.splitlines(keepends=True):
        name, separator, value = line.partition('=')
        if separator and name in generated:
            if value.strip():
                raise ValueError(f'{name} must be empty in the template')
            line = f'{name}={generated.pop(name)}\n'
        content.append(line)
    if generated:
        raise ValueError('Missing keys in .env.example: ' + ', '.join(generated))
    fd = os.open(root / '.env', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.writelines(content)


if __name__ == '__main__':
    try:
        init_env(pathlib.Path(__file__).resolve().parents[1])
    except FileExistsError:
        raise SystemExit('.env already exists. Its values were preserved.')
    print('Created .env with generated secrets. Configure email before opening registration.')
