import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveTheme,nextThemePreference} from '../apps/frontend/src/theme.js';
import {allocateProjectStorage} from '../apps/backend/src/storageQuota.js';
import {highlightCode} from '../apps/frontend/src/highlight.js';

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
