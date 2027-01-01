// Claude Code starts this entry point directly, with no shell. Keep stdout
// strictly limited to the hook contract. Never echo input or a connection error.
import {consult} from './approval-channel.mjs';
import {interactiveMode} from './approval-policy.mjs';

let pre=false;
async function check(){
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){
    raw+=chunk;
    if(raw.length>16*1024*1024)throw Error('size');
  }
  const {hook_event_name,permission_mode,cwd,tool_name,tool_input,session_id,tool_use_id,tool_response}=JSON.parse(raw);
  if(!interactiveMode(permission_mode))return 'inherit';
  const [directory,project]=process.argv.slice(2);
  const event={hook_event_name,permission_mode,cwd,session_id};
  if(project==='global'){
    event.root=process.env.CLAUDE_PROJECT_DIR;
    // Never send a user's prompt or arbitrary tool responses to the gateway.
    if(hook_event_name==='UserPromptSubmit')return consult(directory,project,event);
    if(hook_event_name==='PostToolUse'&&tool_name==='AskUserQuestion'&&
        typeof tool_use_id==='string'&&tool_use_id.startsWith('toolu_gwapproval_')){
      const answers=tool_response?.answers;
      if(!answers||Object.keys(answers).length!==1)return 'inherit';
      const [[question,answer]]=Object.entries(answers);
      if(typeof answer!=='string'||answer.length>40||question.length>240)return 'inherit';
      return consult(directory,project,{...event,tool_use_id,tool_name,question,answer});
    }
  }
  if(hook_event_name!=='PreToolUse')return 'inherit';
  pre=true;
  // File text and transcript data are never needed for the policy.
  const input=['Read','Edit','Write'].includes(tool_name)?{file_path:tool_input?.file_path}:tool_input;
  return consult(directory,project,{...event,tool_name,tool_input:input});
}

const decision=await check().catch(()=>'ask');
const result=!pre||decision==='inherit'?{}:{hookSpecificOutput:{
  hookEventName:'PreToolUse',permissionDecision:['allow','deny'].includes(decision)?decision:'ask',
  permissionDecisionReason:'Local gateway approval policy'
}};
process.stdout.write(JSON.stringify(result)+'\n');
