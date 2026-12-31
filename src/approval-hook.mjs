// Claude Code starts this entry point directly, with no shell. Keep stdout
// strictly limited to the hook contract. Never echo input or a connection error.
import {consult} from './approval-channel.mjs';

async function check(){
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){
    raw+=chunk;
    if(raw.length>16*1024*1024)throw Error('size');
  }
  const {hook_event_name,permission_mode,cwd,tool_name,tool_input,session_id}=JSON.parse(raw);
  if(hook_event_name!=='PreToolUse'||permission_mode!=='default')return 'inherit';
  // File text and transcript data are never needed for the policy.
  const input=['Read','Edit','Write'].includes(tool_name)?{file_path:tool_input?.file_path}:tool_input;
  return consult(process.argv[2],process.argv[3],{hook_event_name,permission_mode,cwd,tool_name,tool_input:input,session_id});
}

const decision=await check().catch(()=>'ask');
const result=decision==='inherit'?{}:{hookSpecificOutput:{
  hookEventName:'PreToolUse',permissionDecision:['allow','deny'].includes(decision)?decision:'ask',
  permissionDecisionReason:'Local gateway approval policy'
}};
process.stdout.write(JSON.stringify(result)+'\n');
