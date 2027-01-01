import {randomUUID} from 'node:crypto';
import {relative} from 'node:path';

const labels={
  'zh-CN':{
    header:'本地审批',
    question:'这个项目还没有本地审批设置。全局默认是{mode}。要使用哪种模式？选择后会记住，跳过则由 Claude 审批。',
    native:'当前为 {native}。要让网关自动允许操作，请切换到 Manual。',
    follow:['跟随全局','当前为{mode}。全局模式更改时，本项目一起更新。'],
    cautious:['谨慎模式','固定使用。普通源码可读写，配置、联网和测试需确认。'],
    development:['开发模式','固定使用。允许普通项目文件、本地提交和公开网页查询。测试、安装、推送需确认。'],
    autonomous:['自主模式','仅用于可信项目。还允许运行任务、安装依赖和少量可恢复删除。推送仍需确认。']
  },
  en:{
    header:'Approvals',
    question:'Choose local approvals for this project. The global default is {mode}. Your choice will be saved. Skip to leave checks to Claude.',
    native:'Currently in {native}. Switch to Manual for automatic local approvals.',
    follow:['Follow global','Currently {mode}. This project follows future changes.'],
    cautious:['Cautious','Fixed. Edit ordinary source files. Confirm configuration, network access and tests.'],
    development:['Development','Fixed. Allow ordinary files, local commits and public web lookups. Review tests, installs and pushes.'],
    autonomous:['Autonomous','Trusted projects only. Also allow tasks, installs and small recoverable deletions. Review pushes.']
  }
};
const choices=['follow','cautious','development','autonomous'];
const prefix='toolu_gwapproval_';
const localId=id=>typeof id==='string'&&id.startsWith(prefix)&&/^[a-f0-9]{32}$/.test(id.slice(prefix.length));

// An authenticated hook registers the Code session. A model request alone
// cannot opt into a policy, nor can a model's own AskUserQuestion grant one.
export function approvalPicker(){
  const pending=new Map();
  function forgetFolder(root){
    for(const [session,item] of pending)if(!relative(root,item.root))pending.delete(session);
  }
  function register(session,root,mode){
    const previous=pending.get(session);
    if(previous?.root===root&&previous.id)return;
    pending.delete(session);
    if(pending.size>=256)pending.delete(pending.keys().next().value);
    pending.set(session,{root,mode,at:Date.now()});
  }
  function offer(session,input,settings){
    const current=pending.get(session);
    if(!current||current.id||Date.now()-current.at>120000||input.stream!==true||
      !input.tools?.some(t=>t.name==='AskUserQuestion')||input.tool_choice&&input.tool_choice.type!=='auto')return;
    // Desktop can append system turns (including output_config.effort) to a
    // user message. Never look back past a tool result or assistant response.
    const last=input.messages.findLast(m=>m?.role!=='system');
    if(last?.role!=='user'||!(typeof last.content==='string'||Array.isArray(last.content)&&
        last.content.some(x=>x?.type==='text')&&!last.content.some(x=>x?.type==='tool_result')))return;
    const t=labels[settings.language];
    const options=choices.map(mode=>({label:t[mode][0],description:t[mode][1].replace('{mode}',t[settings.mode][0])}));
    const native={acceptEdits:'Accept edits',auto:'Auto'}[current.mode];
    const prompt=t.question.replace('{mode}',t[settings.mode][0])+(native?' '+t.native.replace('{native}',native):'');
    const question={question:prompt,header:t.header,options,multiSelect:false};
    current.id=prefix+randomUUID().replaceAll('-','');
    current.at=Date.now();
    current.question=question;
    return {type:'tool_use',id:current.id,name:'AskUserQuestion',input:{questions:[question]}};
  }
  function answer(session,root,event){
    const current=pending.get(session);
    if(!current?.id||relative(current.root,root)||current.id!==event.tool_use_id||
       event.tool_name!=='AskUserQuestion'||Date.now()-current.at>30*60000)return;
    const {question,options}=current.question;
    // A free-text reply also consumes this question. A replay must not turn
    // a skipped or unrecognized answer into a later grant.
    current.id='answered';
    if(event.question!==question)return;
    return choices[options.findIndex(option=>option.label===event.answer)];
  }
  return {register,offer,answer,forgetFolder,clear:()=>pending.clear()};
}

// Strip only gateway-generated exchanges, including on resumed conversations.
// Mixed content such as follow-up instructions must reach the chosen model.
export function withoutPicker(messages){
  const local=block=>block?.type==='tool_use'&&block.name==='AskUserQuestion'&&localId(block.id)||
    block?.type==='tool_result'&&localId(block.tool_use_id);
  if(!messages.some(m=>Array.isArray(m?.content)&&m.content.some(local)))return messages;
  return messages.flatMap(m=>{
    if(!Array.isArray(m?.content)||!m.content.some(local))return [m];
    const content=m.content.filter(block=>!local(block));
    return content.length?[{...m,content}]:[];
  });
}

export function pickerStream(tool,model){
  const message={id:'msg_'+randomUUID().replaceAll('-',''),type:'message',role:'assistant',model,content:[],
    stop_reason:null,stop_sequence:null,usage:{input_tokens:0,output_tokens:0}};
  return [
    {type:'message_start',message},
    {type:'content_block_start',index:0,content_block:{...tool,input:{}}},
    {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(tool.input)}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:0}},
    {type:'message_stop'}
  ].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');
}
