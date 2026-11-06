'use strict';
const { createHash } = require('node:crypto');
const { AppError } = require('@crm/shared');
const v = require('./validation');
const { accessAllowed, publicUser } = require('./policy');
const { identityError } = require('./cognito');
function createAuth(db,identity,users,config) {
  function logoutUrl() {
    const url = new URL(`${config.domain}/logout`);
    url.search = new URLSearchParams({client_id:config.clientId,logout_uri:config.logout}).toString();
    return url.toString();
  }
  async function event(id,name,result,tx=db) {
    await db.writeAudit(tx,{crudAction:'Create',entityId:id || 'auth:unknown',agentId:id || 'system:auth',afterValue:{event:name,result}});
  }
  async function rate(req,label,limit=30) {
    const subject = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
    // IP + optional email buckets; proxy headers are not trusted by default.
    for (const source of [req.ip || 'unknown',...(subject ? [subject] : [])]) {
      const key = createHash('sha256').update(`${label}:${source}`).digest('hex');
      const r = await db.query(`INSERT INTO auth_rate_limit(bucket_key,window_start,hits) VALUES($1,now(),1)
        ON CONFLICT(bucket_key) DO UPDATE SET
        hits=CASE WHEN auth_rate_limit.window_start < now()-interval '10 minutes' THEN 1 ELSE auth_rate_limit.hits+1 END,
        window_start=CASE WHEN auth_rate_limit.window_start < now()-interval '10 minutes' THEN now() ELSE auth_rate_limit.window_start END,
        updated_at=now() RETURNING hits`,[key]);
      if (r.rows[0].hits > limit) throw new AppError('DEPENDENCY_UNAVAILABLE','Too many attempts; wait ten minutes before retrying');
    }
  }
  async function accept(tokens,isLogin) {
    let claims;
    try { claims = await identity.verify(tokens.access_token); }
    catch { throw new AppError('UNAUTHENTICATED'); }
    // GetUser checks revocation at Cognito, which offline signature validation cannot do.
    let cognitoUser;
    try { cognitoUser = await identity.get(tokens.access_token); }
    catch(e) { throw identityError(e); }
    let mfa = (cognitoUser.UserMFASettingList || []).includes('SOFTWARE_TOKEN_MFA');
    // Hosted UI enrollment can leave the preference list empty. Ask Cognito
    // for configured factors; do not infer enrollment from token issuance alone.
    if (!mfa) {
      let factors;
      try { factors = await identity.authFactors(tokens.access_token); }
      catch(e) { throw identityError(e); }
      mfa = (factors.ConfiguredUserAuthFactors || []).includes('SOFTWARE_TOKEN');
    }
    return db.withTransaction(async tx => {
      const user = (await tx.query('SELECT * FROM "user" WHERE user_id=$1 FOR UPDATE',[claims.sub])).rows[0];
      const pending = (await tx.query("SELECT 1 FROM identity_job WHERE user_id=$1 AND kind IN ('DISABLE','SIGN_OUT') AND state='Pending' LIMIT 1",[claims.sub])).rowCount > 0;
      // Only a completed authorization-code login can finish registration.
      // Apply every normal role/revocation check before changing the locked row.
      const registering = isLogin && user?.status === 'PendingRegistration';
      if (pending || !accessAllowed(registering ? {...user,status:'Active'} : user,claims))
        throw new AppError('UNAUTHENTICATED','Account unavailable or session revoked');
      if (!mfa && !config.mfaExemptSubjects?.has(claims.sub))
        throw new AppError('UNAUTHENTICATED','MFA setup is required');
      if (registering) {
        await tx.query('UPDATE "user" SET status=\'Active\',mfa_enabled=$2 WHERE user_id=$1',[claims.sub,mfa]);
        await db.writeAudit(tx,{crudAction:'Update',entityId:claims.sub,agentId:claims.sub,
          attributeName:'status',beforeValue:'PendingRegistration',afterValue:'Active'});
        user.status = 'Active';
      } else if (user.mfa_enabled !== mfa) {
        await tx.query('UPDATE "user" SET mfa_enabled=$2 WHERE user_id=$1',[claims.sub,mfa]);
      }
      user.mfa_enabled = mfa;
      if (isLogin) await event(claims.sub,'LOGIN','Success',tx);
      return { accessToken:tokens.access_token,refreshToken:tokens.refresh_token,
        expiresIn:tokens.expires_in,user:publicUser(user) };
    });
  }
  return {
    rate,
    login(body) {
      v.object(body,['state','codeChallenge']);
      const state = v.text(body.state,'state',128,32);
      const challenge = v.text(body.codeChallenge,'codeChallenge',43,43);
      if (!/^[A-Za-z0-9_-]+$/.test(state) || !/^[A-Za-z0-9_-]+$/.test(challenge)) v.invalid('body','invalid OAuth parameters');
      const url = new URL(`${config.domain}/oauth2/authorize`);
      url.search = new URLSearchParams({ response_type:'code',client_id:config.clientId,redirect_uri:config.callback,
        scope:'openid email aws.cognito.signin.user.admin',state,code_challenge:challenge,code_challenge_method:'S256' }).toString();
      return { authorizationUrl:url.toString() };
    },
    async exchange(body) {
      v.object(body,['code','codeVerifier']);
      const code = v.text(body.code,'code',2048);
      const verifier = v.text(body.codeVerifier,'codeVerifier',128,43);
      if (!/^[A-Za-z0-9._~-]+$/.test(verifier)) v.invalid('codeVerifier','invalid PKCE verifier');
      try { return await accept(await identity.tokens({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:config.callback}),true); }
      catch (e) { await event(null,'LOGIN_CALLBACK','Failure'); throw identityError(e); }
    },
    async refresh(body) {
      v.object(body,['refreshToken']);
      const refresh = v.text(body.refreshToken,'refreshToken',8192);
      try { return await accept(await identity.tokens({grant_type:'refresh_token',refresh_token:refresh}),false); }
      catch (e) { throw identityError(e); }
    },
    async logout(actor) {
      const jobId = await db.withTransaction(async tx => { await users.current(tx,actor); return users.revoke(tx,actor.userId,actor.userId,'LOGOUT'); });
      if (jobId) await users.notifyJob(jobId);
      return { logoutUrl:logoutUrl() };
    },
    async change(actor,accessToken,body) {
      v.object(body,['currentPassword','newPassword']);
      const previous = v.password(body.currentPassword,'currentPassword');
      const proposed = v.password(body.newPassword,'newPassword');
      try { await identity.changePassword(accessToken,previous,proposed); }
      catch(e) { throw identityError(e); }
      // The remote password change cannot be rolled back. CloudTrail also imports its outcome.
      const jobId = await db.withTransaction(tx => users.revoke(tx,actor.userId,actor.userId,'PASSWORD_CHANGED'));
      if (jobId) await users.notifyJob(jobId);
      return { message:'Password changed. Sign in again.',logoutUrl:logoutUrl() };
    },
    async forgot(body) {
      v.object(body,['email']); const email = v.email(body.email);
      try { await identity.forgot(email); }
      catch(e) {
        if (!['UserNotFoundException','InvalidParameterException','NotAuthorizedException','LimitExceededException'].includes(e.name)) throw identityError(e);
      }
      await event(null,'RECOVERY_REQUESTED','Accepted');
      return { message:'If the account is eligible, a recovery code will be emailed.' };
    },
    async reset(body) {
      v.object(body,['email','code','newPassword']);
      const email = v.email(body.email);
      const code = v.text(body.code,'code',20);
      const proposed = v.password(body.newPassword,'newPassword');
      try { await identity.confirm(email,code,proposed); }
      catch(e) { await event(null,'RECOVERY_COMPLETED','Failure'); throw identityError(e); }
      const jobId = await db.withTransaction(async tx => {
        const user = (await tx.query('SELECT * FROM "user" WHERE email=$1 FOR UPDATE',[email])).rows[0];
        if (user) return users.revoke(tx,user.user_id,user.user_id,'PASSWORD_RESET');
        else await event(null,'RECOVERY_COMPLETED','Success',tx);
      });
      if (jobId) await users.notifyJob(jobId);
      return { message:'Password reset. Sign in again.' };
    }
  };
}
module.exports = { createAuth };
