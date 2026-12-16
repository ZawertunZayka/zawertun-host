"""Pure renderer preserves non-target bytes and never exposes synthetic secrets."""
import hashlib
import pathlib
import sys
import unittest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import quota_config_plan as planner


class QuotaConfigPlanTest(unittest.TestCase):
    def inputs(self, ending=b'\n', platform=True):
        env = ending.join([b'# untouched comment', b"export STORAGE_MODE = 'account' # keep", b'USER_STORAGE_MB="1200" # shared quota',
                           b'MAX_PROJECTS=5', b'SMTP_PASSWORD="synthetic-secret-$not-executed" # private', b'HOST_DISK_RESERVE_MB=5120']) + ending
        root = b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\nHOST_DISK_RESERVE_MB=5120\n'
        if platform:
            env += b'export PLATFORM_STORAGE_MB = 122880 # reviewed budget' + ending
            root += b'PLATFORM_STORAGE_MB=122880\n'
        return env, root

    def test_targets_changed_other_lines_and_inline_comments_preserved(self):
        env, root = self.inputs()
        plan = planner.plan_quota_config(env, root)
        self.assertIn(b'USER_STORAGE_MB="512" # shared quota\n', plan.new_env)
        self.assertIn(b'export PLATFORM_STORAGE_MB = 163840 # reviewed budget\n', plan.new_env)
        for line in env.splitlines(keepends=True):
            if not line.startswith((b'USER_STORAGE_MB', b'export PLATFORM_STORAGE_MB')):
                self.assertIn(line, plan.new_env)
        self.assertEqual(plan.old_env, env)
        self.assertEqual(plan.old_policy, root)
        self.assertEqual(plan.old_platform_mib, 122880)
        self.assertEqual(plan.new_env_sha256, hashlib.sha256(plan.new_env).hexdigest())
        self.assertEqual(planner._POLICY.parse_policy(plan.new_env.decode()), planner._POLICY.parse_policy(plan.new_policy.decode()))

    def test_legacy_backend_cap_is_clamped_only_in_target_dotenv(self):
        env, policy = self.inputs(ending=b'\r\n', platform=False)
        original = env + b"export PROJECT_STORAGE_MB = '1200' # panel\r\n"
        plan = planner.plan_with_verified_budget(original, policy, source_mib=122880)
        self.assertIn(b"export PROJECT_STORAGE_MB = '512' # panel\r\n", plan.new_env)
        self.assertEqual(plan.old_env, original + b'PLATFORM_STORAGE_MB=122880\r\n')
        self.assertNotIn(b'PROJECT_STORAGE_MB', plan.new_policy)
        self.assertEqual(plan, planner.plan_quota_config(plan.old_env, plan.old_policy))
        for value in (b'64', b'400', b'512'):
            line = b'PROJECT_STORAGE_MB=' + value
            self.assertIn(line + b'\r\n', planner.plan_quota_config(env + line, policy).new_env)

    def test_ambiguous_legacy_backend_cap_is_refused(self):
        env, policy = self.inputs()
        for value in (b'', b'100 500', b'4097', b'0', b'${USER_STORAGE_MB}', b'100\nPROJECT_STORAGE_MB=200'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                planner.plan_quota_config(env + b'PROJECT_STORAGE_MB=' + value, policy)

    def test_crlf_and_no_ending_newline(self):
        env, root = self.inputs(ending=b'\r\n')
        env = env[:-2]
        plan = planner.plan_quota_config(env, root)
        self.assertFalse(plan.new_env.endswith(b'\n'))
        self.assertEqual(plan.new_env.count(b'\r\n'), env.count(b'\r\n'))
        self.assertNotIn(b'\n', plan.new_env.replace(b'\r\n', b''))

    def test_missing_platform_appended_without_inventing_historical_limit(self):
        env, root = self.inputs(platform=False)
        env = env.rstrip(b'\n')
        plan = planner.plan_quota_config(env, root)
        self.assertFalse(plan.old_platform_explicit)
        self.assertIsNone(plan.old_platform_mib)
        self.assertTrue(plan.new_env.endswith(b'HOST_DISK_RESERVE_MB=5120\nPLATFORM_STORAGE_MB=163840\n'))
        self.assertEqual(plan.old_policy, root)

    def test_duplicate_malformed_target_and_unknown_multiline_refused(self):
        env, root = self.inputs()
        for suffix in (b'USER_STORAGE_MB=1200\n', b'PLATFORM_STORAGE_MB=122880\n', b'MAX_PROJECTS\n',
                       b'SECRET="first\nUSER_STORAGE_MB=600\nlast"\n', b'SECRET=value\\\nNEXT=other\n', b"SECRET='unterminated\n"):
            with self.subTest(suffix=suffix), self.assertRaises(ValueError):
                planner.plan_quota_config(env + suffix, root)

    def test_cross_file_mismatch_and_implicit_account_refused(self):
        env, root = self.inputs()
        pairs = [(env.replace(b'MAX_PROJECTS=5', b'MAX_PROJECTS=4'), root),
                 (env, root.replace(b'USER_STORAGE_MB=1200', b'USER_STORAGE_MB=512')),
                 (env, root.replace(b'PLATFORM_STORAGE_MB=122880\n', b'')),
                 (env.replace(b'HOST_DISK_RESERVE_MB=5120', b'HOST_DISK_RESERVE_MB=10240'), root),
                 (env.replace(b"export STORAGE_MODE = 'account' # keep\n", b''), root),
                 (env.replace(b"'account'", b"'project'"), root)]
        for source, policy in pairs:
            with self.subTest(source=source[:20]), self.assertRaises(ValueError):
                planner.plan_quota_config(source, policy)

    def test_legacy_implicit_reserve_retains_five_gib_and_records_provenance(self):
        env, root = self.inputs(platform=False)
        for env_explicit, root_explicit in ((False, False), (True, False), (False, True)):
            source = env if env_explicit else env.replace(b'HOST_DISK_RESERVE_MB=5120\n', b'')
            policy = root if root_explicit else root.replace(b'HOST_DISK_RESERVE_MB=5120\n', b'')
            plan = planner.plan_quota_config(source, policy)
            self.assertEqual(plan.old_env_reserve_explicit, env_explicit)
            self.assertEqual(plan.old_policy_reserve_explicit, root_explicit)
            self.assertIn(b'HOST_DISK_RESERVE_MB=5120', plan.new_policy)
            self.assertEqual(plan.old_env, source)
            self.assertEqual(plan.old_policy, policy)
        with self.assertRaises(ValueError):
            planner.plan_quota_config(env.replace(b'5120', b'10240'), root.replace(b'HOST_DISK_RESERVE_MB=5120\n', b''))

    def test_unknown_broker_setting_cannot_be_silently_removed(self):
        env, root = self.inputs()
        with self.assertRaises(ValueError):
            planner.plan_quota_config(env, root + b'FUTURE_LIMIT=42\n')

    def test_reserve_minimum_utf8_nul_and_size_bounds(self):
        env, root = self.inputs()
        for raw in (env.replace(b'5120', b'5119'), env + b'\x00', env + b'\xff', b'x'*(planner.MAX_BYTES+1)):
            with self.assertRaises(ValueError):
                planner.plan_quota_config(raw, root)
        with self.assertRaises(ValueError):
            planner.plan_quota_config(env, root.replace(b'5120', b'5119'))

    def test_secrets_never_appear_in_plan_repr_or_errors(self):
        env, root = self.inputs()
        plan = planner.plan_quota_config(env, root)
        self.assertNotIn('synthetic-secret', repr(plan))
        for raw in (env + b'SECRET="synthetic-secret-unmatched\n', env + b'USER_STORAGE_MB=synthetic-secret\n'):
            try:
                planner.plan_quota_config(raw, root)
            except ValueError as error:
                self.assertNotIn('synthetic-secret', str(error))
            else:
                self.fail('Ambiguous input accepted')

    def test_planning_performs_no_file_operations_and_rejects_unicode_line_separators(self):
        from unittest.mock import patch
        env, root = self.inputs()
        with patch('builtins.open', side_effect=AssertionError('unexpected file operation')):
            self.assertEqual(planner.plan_quota_config(env, root).old_env, env)
        for separator in ('\x85', '\u2028', '\u2029'):
            with self.assertRaises(ValueError):
                planner.plan_quota_config(env + ('SECRET="left' + separator + 'right"\n').encode(), root)

    def test_comment_quotes_unicode_and_single_quoted_target_preserved(self):
        env, root = self.inputs()
        env = env.replace(b'USER_STORAGE_MB="1200"', b"USER_STORAGE_MB='1200'")
        env += '# apostrophe \' and quote " ignored, Zażółć\n'.encode() + b"SECRET='literal # comment $()'\n"
        plan = planner.plan_quota_config(env, root)
        self.assertIn(b"USER_STORAGE_MB='512'", plan.new_env)
        self.assertTrue(plan.new_env.endswith(b"SECRET='literal # comment $()'\n"))

    def test_explicit_legacy_rollback_baseline_is_stable(self):
        env, policy = self.inputs(ending=b'\r\n', platform=False)
        env = env.rstrip(b'\r\n')
        plan = planner.plan_with_verified_budget(env, policy, source_mib=122880)
        self.assertEqual(plan.old_env, env + b'\r\nPLATFORM_STORAGE_MB=122880\r\n')
        self.assertEqual(plan.old_policy, policy + b'PLATFORM_STORAGE_MB=122880\n')
        for raw in (plan.old_env, plan.old_policy):
            self.assertEqual(planner._POLICY.parse_policy(raw.decode())['PLATFORM_STORAGE_MB'], '122880')
        for raw in (plan.new_env, plan.new_policy):
            self.assertEqual(planner._POLICY.parse_policy(raw.decode())['PLATFORM_STORAGE_MB'], '163840')
        self.assertEqual(plan, planner.plan_with_verified_budget(plan.old_env, plan.old_policy, source_mib=122880))
        self.assertNotEqual(plan.old_env_sha256, hashlib.sha256(env).hexdigest())

    def test_legacy_baseline_refuses_unverified_or_conflicting_limits(self):
        env, policy = self.inputs(platform=False)
        for value in (True, None, '122880', 100, 1048577):
            with self.assertRaises(ValueError):
                planner.plan_with_verified_budget(env, policy, source_mib=value)
        with self.assertRaisesRegex(ValueError, 'differs'):
            planner.plan_with_verified_budget(*self.inputs(), source_mib=163840)


if __name__ == '__main__':
    unittest.main()
