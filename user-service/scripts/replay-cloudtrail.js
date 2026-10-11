'use strict';
const db=require('@crm/shared');
const {settings}=require('../src/settings');
const {createImporter,replayWindow}=require('../src/cloudtrail');
async function main() {
  const [start,end,...extra]=process.argv.slice(2);
  if (extra.length) throw new Error('Usage: replay-cloudtrail.js START END');
  replayWindow(start,end);
  const result=await createImporter(db,settings())({start,end});
  if (result.busy) throw new Error('Importer busy; retry the same window later');
  console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(db.closePool);
