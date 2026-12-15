#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""安全相关：密码哈希/迁移、账号脱敏、登录限速。"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import kg_app as app  # noqa: E402


class TestPasswordHash(unittest.TestCase):
    def test_hash_and_verify(self):
        h = app._hash_password('secret123')
        self.assertTrue(h.startswith('pbkdf2$'))
        self.assertNotIn('secret123', h)
        self.assertTrue(app._verify_password('secret123', h))
        self.assertFalse(app._verify_password('wrong', h))
        self.assertFalse(app._verify_password('secret123', 'garbage'))
        # 同密码两次哈希不同（随机 salt）
        self.assertNotEqual(h, app._hash_password('secret123'))

    def test_migrate_plaintext(self):
        sh = {'accounts': [{'user': 'alice', 'pass': 'pw1'},
                           {'user': 'bob', 'pass': ''}],
              'admin_pass': 'adminpw'}
        self.assertTrue(app._migrate_passwords(sh))
        self.assertNotIn('pass', sh['accounts'][0])
        self.assertTrue(app.account_password_ok(sh['accounts'][0], 'pw1'))
        self.assertFalse(app.account_has_password(sh['accounts'][1]))
        self.assertNotIn('admin_pass', sh)
        self.assertTrue(app._verify_password('adminpw', sh['admin_pass_hash']))
        self.assertFalse(app._migrate_passwords(sh), '迁移后不应再报改动')

    def test_public_accounts_strips_secrets(self):
        accs = [{'user': 'alice', 'note': 'n', 'pass_hash': app._hash_password('x')},
                {'user': 'bob', 'disabled': True}]
        pub = app.public_accounts(accs)
        self.assertEqual(pub[0]['pass_set'], True)
        self.assertEqual(pub[1]['pass_set'], False)
        self.assertNotIn('pass_hash', pub[0])
        self.assertNotIn('pass', pub[0])


class TestLoginRateLimit(unittest.TestCase):
    def setUp(self):
        app._login_fails.clear()

    def test_limit_after_10_failures(self):
        ip = '1.2.3.4'
        for _ in range(9):
            app.login_failed(ip)
        self.assertFalse(app.login_rate_limited(ip))
        app.login_failed(ip)
        self.assertTrue(app.login_rate_limited(ip))
        self.assertFalse(app.login_rate_limited('5.6.7.8'), '限速按 IP 隔离')
        app.login_succeeded(ip)
        self.assertFalse(app.login_rate_limited(ip))


if __name__ == '__main__':
    unittest.main(verbosity=2)
