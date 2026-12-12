import '../apps/frontend/test/accountStorage.test.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {humanError} from '../apps/frontend/src/api.js';
import {resolveTheme,nextThemePreference} from '../apps/frontend/src/theme.js';
import {allocateProjectStorage} from '../apps/backend/src/storageQuota.js';
import {highlightCode} from '../apps/frontend/src/highlight.js';
import {languageForFile} from '../apps/frontend/src/editorLanguage.js';
import {expandAbbreviation,closingTagForOpenTag} from '../apps/frontend/src/editorSnippets.js';
import {apexProjectTarget} from '../apps/backend/src/domainRouting.js';
import {projectDatabaseConfig} from '../apps/backend/src/projectDatabaseConfig.js';
import {defaultExecutionMode,projectModeCapabilities} from '../apps/frontend/src/projectMode.js';
import {canManageProjectMembers,canShowProjectAction} from '../apps/frontend/src/projectAccessUi.js';
import {TERMS_VERSION,TERMS_ALLOWED,TERMS_PROHIBITED,requiresTermsAcceptance} from '../apps/frontend/src/terms.js';
import {CURRENT_TERMS_VERSION} from '../apps/backend/src/terms.js';

test('published user agreement matches the backend-enforced registration version',()=>{
 assert.equal(TERMS_VERSION,CURRENT_TERMS_VERSION);
 assert.ok(TERMS_ALLOWED.length>=3);
 assert.ok(TERMS_PROHIBITED.length>=4);
 assert.equal(requiresTermsAcceptance(null),true);
 assert.equal(requiresTermsAcceptance('older-version'),true);
 assert.equal(requiresTermsAcceptance(TERMS_VERSION),false);
});

test('theme preference follows saved value, falls back to system, and toggles',()=>{
 assert.equal(resolveTheme(null,true),'dark');
 assert.equal(resolveTheme(null,false),'light');
 assert.equal(resolveTheme('system',true),'dark');
 assert.equal(resolveTheme('light',true),'light');
 assert.equal(resolveTheme('dark',false),'dark');
 assert.equal(nextThemePreference('system'),'dark');
 assert.equal(nextThemePreference('dark'),'light');
 assert.equal(nextThemePreference('light'),'system');
});

test('per-account project disk allocations never exceed the shared account quota',()=>{
 const quota=4096,maxProjects=3,cap=4096;let allocated=0;
 for(let count=0;count<maxProjects;count++){
  const share=allocateProjectStorage({quotaMb:quota,projectCapMb:cap,maxProjects,projectCount:count,allocatedMb:allocated});
  assert.ok(share>=64);allocated+=share;
 }
 assert.equal(allocated,quota);
 assert.equal(allocateProjectStorage({quotaMb:quota,projectCapMb:cap,maxProjects,projectCount:3,allocatedMb:quota}),0);
 assert.equal(allocateProjectStorage({quotaMb:quota,projectCapMb:cap,maxProjects,projectCount:1,allocatedMb:500}),1798);
});

test('code editor highlights common tokens while escaping uploaded source',()=>{
 const html=highlightCode('<?php echo "<script>"; // note\n?>');
 assert.match(html,/class="code-keyword"/);
 assert.match(html,/class="code-string"/);
 assert.match(html,/class="code-comment"/);
 assert.match(html,/&lt;script&gt;/);
 assert.doesNotMatch(html,/<script>/);
});
test('browser code editor selects languages for project files',()=>{
 assert.equal(languageForFile('index.php'),'php');
 assert.equal(languageForFile('public/index.html'),'html');
 assert.equal(languageForFile('assets/site.css'),'css');
 assert.equal(languageForFile('src/app.js'),'javascript');
 assert.equal(languageForFile('package.json'),'json');
 assert.equal(languageForFile('README.md'),'markdown');
 assert.equal(languageForFile('data.unknown'),'plaintext');
});

test('HTML abbreviations expand to useful markup with the cursor in the right place',()=>{
 const page=expandAbbreviation('!','html');
 assert.equal(page?.text,'<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>Document</title>\n</head>\n<body>\n  \n</body>\n</html>');
 assert.equal(page?.text.slice(page.cursorOffset-2,page.cursorOffset+8),'  \n</body>');
 assert.equal(expandAbbreviation('ul>li*3','html')?.text,'<ul>\n  <li></li>\n  <li></li>\n  <li></li>\n</ul>');
 assert.equal(expandAbbreviation('div.container','html')?.text,'<div class="container"></div>');
 assert.equal(expandAbbreviation('df','html'),null);
});

test('CSS abbreviations expand without affecting unsupported words',()=>{
 assert.equal(expandAbbreviation('df','css')?.text,'display: flex;');
 assert.equal(expandAbbreviation('jc-sb','css')?.text,'justify-content: space-between;');
 assert.equal(expandAbbreviation('mt16','css')?.text,'margin-top: 16px;');
 assert.equal(expandAbbreviation('ordinary','css'),null);
});

test('typing an HTML opening tag produces a matching non-void closing tag',()=>{
 assert.equal(closingTagForOpenTag('<p>'),'</p>');
 assert.equal(closingTagForOpenTag('<section class="card">'),'</section>');
 assert.equal(closingTagForOpenTag('<img src="image.png">'),null);
 assert.equal(closingTagForOpenTag('</p>'),null);
 assert.equal(closingTagForOpenTag('<br/>'),null);
});

test('only the configured project is selected for the apex domain',()=>{
 const projects=[{id:'a1',slug:'zawe'},{id:'b2',slug:'portfolio'}];
 assert.equal(apexProjectTarget(projects,'zawe'),'zh-p-a1:8080');
 assert.equal(apexProjectTarget(projects,'missing'),null);
});

test('PHP project database settings target its isolated MariaDB account',()=>{
 const source="<?php return ['dsn' => 'mysql:host=localhost;dbname=old;charset=utf8mb4', 'db_user' => 'old_user', 'db_password' => 'old_secret', 'secure_cookies' => true];";
 const configured=projectDatabaseConfig(source,'p123','p123','new_secret');
 assert.match(configured,/mysql:host=database;dbname=p123;charset=utf8mb4/);
 assert.match(configured,/db_user' => 'p123'/);
 assert.match(configured,/db_password' => 'new_secret'/);
 assert.match(configured,/secure_cookies' => true/);
 assert.doesNotMatch(configured,/old_secret|old_user|host=localhost/);
});

test('Docker projects retain container tools while lightweight static projects expose only web and file actions',()=>{
 const docker=projectModeCapabilities('static','docker');
 assert.equal(docker.containerTools,true);assert.equal(docker.files,true);assert.equal(docker.website,true);
 const light=projectModeCapabilities('static','static');
 assert.equal(light.containerTools,false);assert.equal(light.files,true);assert.equal(light.website,true);assert.equal(light.database,false);
 assert.equal(projectModeCapabilities('php','static').allowed,false);
});

test('new static projects default to no-container while PHP defaults to Docker',()=>{
 assert.equal(defaultExecutionMode('static'),'static');
 assert.equal(defaultExecutionMode('php'),'docker');
});

test('collaborator interface exposes only explicitly granted project actions',()=>{
 const access={is_owner:false,permissions:{files:true,logs:true}};
 assert.equal(canShowProjectAction(access,'files'),true);
 assert.equal(canShowProjectAction(access,'logs'),true);
 assert.equal(canShowProjectAction(access,'terminal'),false);
 assert.equal(canManageProjectMembers(access),false);
});

test('project owner sees every action and is the only member manager',()=>{
 const access={is_owner:true,permissions:{}};
 assert.equal(canShowProjectAction(access,'databases'),true);
 assert.equal(canShowProjectAction(access,'terminal'),true);
 assert.equal(canManageProjectMembers(access),true);
});


test('disk-full responses give safe guidance without exposing broker paths or retrying blindly',()=>{
 const raw="[Errno 28] No space left on device: '/opt/zawertun-host/data/accounts/private-owner/.upload-private'";
 const guidance=humanError({status:507,code:raw});
 assert.match(guidance,/Brakuje miejsca na zapis danych/);
 assert.match(guidance,/administratorem/);
 assert.doesNotMatch(guidance,/private-owner|zawertun-host|Errno|Spróbuj ponownie/);
 assert.equal(humanError({status:507}),guidance);
 assert.equal(humanError({status:500,code:raw}),'Nie udało się wykonać operacji. Spróbuj ponownie.');
});

test('shared disk quota and legacy storage allocation retain distinct guidance',()=>{
 assert.equal(humanError({code:'Account disk quota reached'}),'Wspólny dysk konta jest pełny. Zwolnij miejsce lub skontaktuj się z administratorem.');
 assert.equal(humanError({code:'Account storage quota reached'}),'Cała przestrzeń konta jest już przydzielona istniejącym projektom. Skontaktuj się z administratorem, aby bezpiecznie zmienić ich przydział.');
});
