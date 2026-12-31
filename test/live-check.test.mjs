import test from 'node:test';
import assert from 'node:assert/strict';
import { checkProviders } from '../scripts/check-providers.mjs';

const vars={OPENROUTER_API_KEY:'sk-or-fixture',OPENAI_API_KEY:'fixture-ai',DEEPSEEK_API_KEY:'fixture-ds'};

test('provider check is offline by default and skips unconfigured providers',async()=>{
  const never=()=>assert.fail('Unexpected provider request');
  const planned=await checkProviders(vars,false,never);
  assert.deepEqual(planned.map(r=>r.result),['ready','ready','ready']);
  const empty=await checkProviders({},true,never);
  assert.deepEqual(empty.map(r=>r.result),['missing','missing','missing']);
  assert.doesNotMatch(JSON.stringify(planned),/fixture/);
});

test('live check uses one bounded inference per configured provider through the gateway',async()=>{
  const calls=[];
  const results=await checkProviders(vars,true,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push([url,opts.method,opts.redirect,opts.headers.authorization,body]);
    if (url.includes('deepseek.com')) return new Response('private-detail',{status:429});
    if (url.includes('openai.com')) return Response.json({
      id:'resp_test',status:'completed',model:body.model,output:[{type:'message',content:[{type:'output_text',text:'OK'}]}]
    });
    return Response.json({type:'message',model:'example/model',content:[{type:'text',text:'OK'}]});
  });
  const question=[{role:'user',content:'Reply OK only.'}];
  assert.deepEqual(calls,[
    ['https://openrouter.ai/api/v1/messages','POST','error','Bearer '+vars.OPENROUTER_API_KEY,
      {model:'openrouter/free',max_tokens:16,messages:question}],
    ['https://api.openai.com/v1/responses','POST','error','Bearer '+vars.OPENAI_API_KEY,
      {model:'gpt-6-luna',max_output_tokens:16,input:question,store:false,reasoning:{effort:'none'}}],
    ['https://api.deepseek.com/anthropic/v1/messages','POST','error','Bearer '+vars.DEEPSEEK_API_KEY,
      {model:'deepseek-flash',max_tokens:16,messages:question,thinking:{type:'disabled'}}]
  ]);
  assert.deepEqual(results.map(r=>r.result),['ok','ok','HTTP 429']);
  assert.doesNotMatch(JSON.stringify(results),/private|fixture|Reply|Bearer/);
});

test('provider check fails closed on invalid credentials and malformed replies',async()=>{
  let called=0;
  const only={OPENAI_API_KEY:'fixture-only'};
  const send=async()=>{called++;return Response.json({text:'private'})};
  await assert.rejects(checkProviders({...only,CLAUDE_GATEWAY_TOKEN:only.OPENAI_API_KEY},true,send));
  await assert.rejects(checkProviders({...only,OPENAI_API_KEY:'bad\nfixture'},true,send));
  assert.equal(called,0);
  const status=await checkProviders(only,true,send);
  assert.equal(called,1);
  assert.deepEqual(status.map(r=>r.result),['missing','HTTP 502','missing']);
});
