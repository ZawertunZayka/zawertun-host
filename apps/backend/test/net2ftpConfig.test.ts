import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readNet2FtpEnabled} from '../src/net2ftpConfig.js';

test('Net2FTP stays off by default and cannot be enabled on an ordinary deployment',()=>{
 assert.equal(readNet2FtpEnabled({}),false);
 assert.equal(readNet2FtpEnabled({NET2FTP_ENABLED:'false'}),false);
 assert.throws(()=>readNet2FtpEnabled({NET2FTP_ENABLED:'true'}),/disposable test stacks/);
 assert.throws(()=>readNet2FtpEnabled({NET2FTP_ENABLED:'true',ZAWERTUN_DISPOSABLE_STACK:'false'}),/disposable test stacks/);
 assert.equal(readNet2FtpEnabled({NET2FTP_ENABLED:'true',ZAWERTUN_DISPOSABLE_STACK:'true'}),true);
 assert.throws(()=>readNet2FtpEnabled({NET2FTP_ENABLED:'yes'}),/must be true or false/);
});
