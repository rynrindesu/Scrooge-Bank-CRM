'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');

for (const [name,eol] of [['LF','\n'],['CRLF','\r\n']]) test(`actual forwarder and recovery suites pass with ${name} YAML files`,()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'crm-inline-yaml-'));
  try {
    fs.cpSync(path.join(root,'user-service/src'),path.join(temp,'user-service/src'),{recursive:true});
    fs.mkdirSync(path.join(temp,'user-service/tests'),{recursive:true});
    fs.cpSync(path.join(root,'user-service/tests/fixtures'),path.join(temp,'user-service/tests/fixtures'),{recursive:true});
    fs.symlinkSync(path.join(root,'node_modules'),path.join(temp,'node_modules'),process.platform==='win32'?'junction':'dir');
    for (const file of ['infrastructure/services/user-service.yaml','infrastructure/recovery-audit.yaml']) {
      fs.mkdirSync(path.dirname(path.join(temp,file)),{recursive:true});
      const source=fs.readFileSync(path.join(root,file),'utf8').replace(/\r?\n/g,eol);
      fs.writeFileSync(path.join(temp,file),source);
      assert.equal(source.includes('\r\n'),name==='CRLF');
    }
    const suites=['event-forwarder.test.js','recovery-audit.test.js'].map(file=>{
      const target=path.join(temp,'user-service/tests',file);
      fs.copyFileSync(path.join(__dirname,file),target);return target;
    });
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    const result=execFileSync(process.execPath,['--test','--test-reporter=tap',...suites],{cwd:temp,env,encoding:'utf8',timeout:30000});
    assert.match(result,/# fail 0/);
    assert.match(result,/# tests 14\b/);
  } finally {
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
