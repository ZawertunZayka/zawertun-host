"""Only the post-stop readiness check may wait, never a quota mutation."""
import unittest
from unittest.mock import patch
import quota_runtime_storage as lab


class StopForCutover(unittest.TestCase):
    def exercise(self, outcomes, expected, failure=False):
        with patch.object(lab.runtime, 'docker') as docker, \
                patch.object(lab, 'require_offline', side_effect=outcomes) as check, \
                patch.object(lab.time, 'sleep') as sleep:
            if failure:
                with self.assertRaises(lab.PoolRecoveryRequired):
                    lab.stop_for_cutover('broker', 'pg')
            else:
                lab.stop_for_cutover('broker', 'pg')
            docker.assert_called_once_with('stop', 'broker', 'pg')
            self.assertEqual(check.call_count, expected)
            self.assertEqual(sleep.call_count, expected - 1)

    def test_retiring_scope(self):
        self.exercise([lab.PoolRecoveryRequired('Active Docker scopes remain'), None], 2)

    def test_live_container_refused_immediately(self):
        self.exercise([lab.PoolRecoveryRequired('Stop all Docker containers before offline migration')], 1, True)

    def test_lingering_scope_still_blocks_the_cutover(self):
        self.exercise(lab.PoolRecoveryRequired('Active Docker scopes remain'), 41, True)


if __name__ == '__main__':
    unittest.main()
