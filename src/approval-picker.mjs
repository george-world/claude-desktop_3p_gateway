import {randomUUID} from 'node:crypto';
import {relative} from 'node:path';

const labels={
  'zh-CN':{
    header:'本地审批',
    question:'这个项目还没有审批设置。选择后将记住，之后可在网关 Dashboard 修改。要使用哪种模式？',
    follow:['跟随全局','当前为{mode}。全局模式更改时，本项目一起更新。'],
    cautious:['谨慎模式','固定使用。普通源码可读写，配置、联网和测试需确认。'],
    development:['开发模式','固定使用。允许普通项目文件、本地提交和公开网页查询。测试、安装、推送需确认。'],
    autonomous:['自主模式','仅用于可信项目。还允许运行任务、安装依赖和少量可恢复删除。推送仍需确认。']
  },
  en:{
    header:'Approvals',
    question:'Choose local approvals for this project. Your choice will be saved and can be changed in the gateway Dashboard.',
    follow:['Follow global','Currently {mode}. This project follows future changes.'],
    cautious:['Cautious','Fixed. Edit ordinary source files. Confirm configuration, network access and tests.'],
    development:['Development','Fixed. Allow ordinary files, local commits and public web lookups. Review tests, installs and pushes.'],
    autonomous:['Autonomous','Trusted projects only. Also allow tasks, installs and small recoverable deletions. Review pushes.']
  }
};
const choices=['follow','cautious','development','autonomous'];
const prefix='toolu_gwapproval_';
const localId=id=>typeof id==='string'&&id.startsWith(prefix)&&/^[a-f0-9]{32}$/.test(id.slice(prefix.length));

// An authenticated hook registers the Manual session. A model request alone
// cannot opt into a policy, nor can a model's own AskUserQuestion grant one.
export function approvalPicker(){
  const pending=new Map();
  function forgetFolder(root){
    for(const [session,item] of pending)if(!relative(root,item.root))pending.delete(session);
  }
  function register(session,root){
    const previous=pending.get(session);
    if(previous?.root===root){
      if(!previous.id)previous.at=Date.now();
      return;
    }
    if(pending.size>=256)pending.delete(pending.keys().next().value);
    pending.set(session,{root,at:Date.now()});
  }
  function offer(session,input,settings){
    const current=pending.get(session);
    if(!current||current.id||Date.now()-current.at>120000||input.stream!==true||
      !input.tools?.some(t=>t.name==='AskUserQuestion')||input.tool_choice&&input.tool_choice.type!=='auto')return;
    const last=input.messages.at(-1);
    if(last?.role!=='user'||!(typeof last.content==='string'||Array.isArray(last.content)&&
        last.content.some(x=>x?.type==='text')&&!last.content.some(x=>x?.type==='tool_result')))return;
    const t=labels[settings.language];
    const options=choices.map(mode=>({label:t[mode][0],description:t[mode][1].replace('{mode}',t[settings.mode][0])}));
    const question={question:t.question,header:t.header,options,multiSelect:false};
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
