import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {checkWordPressRequest,checkWordPressSpace,installWordPress,wordpressInput} from '../src/wordpress.js';

const admin={login:'uczen',email:'uczen@example.org',password:'only-used-in-tests'};
const job={database:'p123456789012xschool',password:'a'.repeat(48),login:admin.login,adminPassword:admin.password,
 title:'Szkoła',hostname:'test.example.org',email:admin.email};

test('template is opt-in and accepts only admin fields on isolated PHP',()=>{
 assert.throws(()=>checkWordPressRequest(false,'php','docker','Blog'),/WORDPRESS_DISABLED/);
 for(const [runtime,mode] of [['php','shared_php'],['static','static'],['static','docker']])
  assert.throws(()=>checkWordPressRequest(true,runtime,mode,'Blog'),/WORDPRESS_RUNTIME/);
 checkWordPressRequest(true,'php','docker','Blog');
 assert.deepEqual(wordpressInput.parse(admin),admin);
 for(const invalid of [{login:'Admin'},{login:'../x'},{password:'tiny'},{password:'bad\nline-feed-secret'},{email:'none'},{hostname:'other.example.org'},{database:'other'}])
  assert.equal(wordpressInput.safeParse({...admin,...invalid}).success,false);
});

test('missing or insufficient free space or inodes never starts the installation',()=>{
 const minimum={available:200*1024*1024,files_available:5000};
 checkWordPressSpace(minimum);
 for(const disk of [null,{}, {available:minimum.available},{...minimum,available:minimum.available-1},{...minimum,files_available:4999}])
  assert.throws(()=>checkWordPressSpace(disk),/WORDPRESS_SPACE/);
});

function frame(data:string,channel=1){
 const bytes=Buffer.from(data),header=Buffer.alloc(8);
 header[0]=channel;header.writeUInt32BE(bytes.length,4);
 return Buffer.concat([header,bytes]);
}
function fixture(response:Buffer,exitCode=0){
 const calls:any[]=[];
 const container={exec:async(spec:any)=>{
  calls.push(spec);
  return {start:async(options:any)=>{
   calls.push(options);
   return new Duplex({read(){},write(chunk,_,done){
    calls.push(JSON.parse(chunk.toString()));
    this.push(response.subarray(0,5));this.push(response.subarray(5));this.push(null);done();
   }});
  },inspect:async()=>({Running:false,ExitCode:exitCode})};
 }};
 return {run:()=>installWordPress(container as any,job),calls};
}
test('secrets go over non-TTY stdin only and fragmented success requires a clean exit',async()=>{
 const f=fixture(Buffer.concat([frame('ZSTI_'),frame('WP_OK\n')]));
 await f.run();
 assert.equal(f.calls[0].Tty,false);
 assert.equal(f.calls[1].Tty,false);
 assert.equal(f.calls[0].User,'1000:1000');
 for(const secret of [job.password,job.adminPassword,job.email])assert.ok(!JSON.stringify(f.calls.slice(0,2)).includes(secret));
 assert.deepEqual(f.calls[2],job);
});
test('unconfirmed Docker output and stderr always fail closed without leaking diagnostics',async()=>{
 const ok=frame('ZSTI_WP_OK\n');
 for(const f of [fixture(ok,1),fixture(frame('ZSTI_WP_OK\n',2)),fixture(frame(job.adminPassword)),fixture(Buffer.alloc(513)),fixture(ok.subarray(0,10)),fixture(Buffer.alloc(0))])
  await assert.rejects(f.run(),{message:'WORDPRESS_INSTALL_FAILED',statusCode:503});
});

test('only one installation queues at once and failure releases its slot',async()=>{
 const {wordpressAdmission}=await import('../src/wordpress.js');
 const admit=wordpressAdmission();
 let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const first=admit(true,async()=>{await wait;throw Error('interrupted');},()=>false);
 assert.equal(await admit(true,async()=>assert.fail('second installer admitted'),()=>false),false);
 assert.equal(await admit(false,async()=>true,()=>false),true);
 release();
 await assert.rejects(first,/interrupted/);
 assert.equal(await admit(true,async()=>true,()=>false),true);
});
