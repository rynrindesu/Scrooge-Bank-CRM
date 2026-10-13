'use strict';
// Prepare a CloudFormation-only update from the deployed template, preserving
// invitation changes still pending separately in infrastructure/cognito.yaml.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const [profile,region,stack]=process.argv.slice(2);
if(!profile||!region||!stack)throw Error('Usage: node user-service/scripts/prepare-recovery-hook.js PROFILE REGION COGNITO_STACK');
let body=JSON.parse(execFileSync('aws',['cloudformation','get-template','--stack-name',stack,
  '--profile',profile,'--region',region,'--output','json'],{encoding:'utf8'})).TemplateBody;
if(typeof body!=='string')throw Error('Expected the existing YAML template; review this stack manually');
if(body.includes('LambdaConfig:')&&!body.includes('PostConfirmation: !Ref RecoveryAuditFunctionArn'))
  throw Error('Pool already has another Lambda configuration; merge deliberately instead of overwriting it');
if(!body.includes('RecoveryAuditFunctionArn:')){
  for(const marker of ['Parameters:\n','Conditions:\n','      UserPoolTier: LITE\n'])
    if(body.split(marker).length!==2)throw Error('Template structure changed; review manually');
  body=body.replace('Parameters:\n',"Parameters:\n  RecoveryAuditFunctionArn:\n    Type: String\n    Default: ''\n    Description: Recovery confirmation function ARN.\n");
  body=body.replace('Conditions:\n',"Conditions:\n  HasRecoveryAudit: !Not [!Equals [!Ref RecoveryAuditFunctionArn, '']]\n");
  body=body.replace('      UserPoolTier: LITE\n',"      UserPoolTier: LITE\n      LambdaConfig: !If\n        - HasRecoveryAudit\n        - PostConfirmation: !Ref RecoveryAuditFunctionArn\n        - !Ref AWS::NoValue\n");
}
if(!body.includes('PostConfirmation: !Ref RecoveryAuditFunctionArn'))throw Error('Review the existing recovery parameter manually');
const destination=path.resolve(__dirname,'../../infrastructure/packaged-recovery-cognito.yaml');
fs.writeFileSync(destination,body);
console.log(`Prepared ${destination}; review and deploy through CloudFormation. No AWS resources changed.`);
