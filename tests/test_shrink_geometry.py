"""Reject uncertain filesystem geometry before any backing-file truncation."""
import unittest
from account_pool_shrink_lab import parse_geometry, MIB


class ShrinkGeometryTest(unittest.TestCase):
    def test_exact_capacity_and_extra_dumpe2fs_fields(self):
        output = b'Filesystem state: clean\nBlock count: 131072\nBlock size: 4096\nInode count: 32768\n'
        self.assertEqual(parse_geometry(output, 512*MIB), 512*MIB)

    def test_missing_duplicate_malformed_and_unbounded_output_refused(self):
        valid = b'Block count: 131072\nBlock size: 4096\n'
        for output in (b'', b'Block count: 131072\n', valid + b'Block count: broken\n',
                       valid + b'Block size: 4096\n', b'Block count:\n131072\nBlock size: 4096\n',
                       valid + b'\0', b'x'*32769, 'not bytes'):
            with self.subTest(output=str(output)[:80]), self.assertRaises(ValueError):
                parse_geometry(output, 512*MIB)

    def test_oversized_fs_or_invalid_block_geometry_refused(self):
        for count, size in ((131073, 4096), (0, 4096), (-1, 4096),
                            (1, 1000), (1, 3072), (1, 131072), (2**40+1, 4096)):
            with self.subTest(count=count, size=size), self.assertRaises(ValueError):
                parse_geometry(f'Block count: {count}\nBlock size: {size}\n'.encode(), 512*MIB)
        for target in (0, -1, True, '512'):
            with self.subTest(target=target), self.assertRaises(ValueError):
                parse_geometry(b'Block count: 131072\nBlock size: 4096\n', target)


if __name__ == '__main__':
    unittest.main()
