import {test} from 'node:test';
import assert from 'node:assert/strict';
import {net2FtpProxySite} from '../src/net2ftpProxy.js';

test('Net2FTP proxy forwards its named session cookie and strips platform credentials',()=>{
 const id='123e4567-e89b-42d3-a456-426614174000';
 const config=net2FtpProxySite(id)!;
 assert.match(config,/uri \/api\/projects\/123e4567-e89b-42d3-a456-426614174000\/net2ftp\/authorize/);
 // A bare cookie value is not a Cookie header. The gateway deliberately keeps
 // only ZHNet2Ftp=name-value pairs and discards the platform session.
 assert.match(config,/header_up Cookie "ZHNet2Ftp=\{http\.request\.cookie\.ZHNet2Ftp\}"/);
 assert.doesNotMatch(config,/header_up Cookie \{http\.request\.(?:header\.)?Cookie\}/i);
 assert.match(config,/header_up -Authorization/);
 assert.match(config,/header_up -Origin/);
 assert.equal(net2FtpProxySite('../project'),null);
});

test('standalone authorization is distinct from the panel and strips upstream cookies',()=>{
 const config=net2FtpProxySite('123e4567-e89b-42d3-a456-426614174000')!;
 const standalone=config.slice(config.indexOf('client path '),config.indexOf('uri /api/projects/'));
 assert.match(standalone,/\/client\n/);
 assert.match(standalone,/uri \/api\/net2ftp\/authorize\s+copy_headers X-ZH-Bridge/);
 assert.match(standalone,/header_up -Cookie/);
 assert.match(standalone,/header_down -Set-Cookie/);
 assert.match(standalone,/header_up -Authorization/);
 assert.doesNotMatch(standalone,/request\.cookie/);
 assert.match(config,/Cache-Control "no-store"/);
});
