import { randomUUID } from 'node:crypto';
import { Unsupported, checkedMessage, messageStream, readDiagnostic, textContent } from './messages.mjs';
import { levels } from '../effort.mjs';
const isLuna = model => /-luna(?:-|$)/.test(model);
// Reasoning models such as Sol can reject sampling controls and effort=none.
function sampling(input,model) {
  if (!isLuna(model) && !model.startsWith('gpt-4')) return {};
  return {temperature:input.temperature,top_p:input.top_p};
}

const endpoint = 'https://api.openai.com/v1/responses';
export const models = 'https://api.openai.com/v1/models';

// Code can append instructions after a user turn and keep older effort
// changes in the conversation. Preserve the role and position of text.
// An effort-only marker changes the next generation, not the prompt.
export function desktopTurns(input) {
  if(!input.messages.some(m=>m?.role==='system'))return input;
  const messages=[];
  const lastUser=input.messages.findLastIndex(m=>m?.role==='user');
  let previous,output_config=input.output_config;
  for(const [index,message] of input.messages.entries()){
    if(message?.role!=='system'){
      if(previous==='system'&&message?.role!=='assistant')throw new Unsupported('Invalid system turn placement');
      messages.push(message);
      previous=message?.role;
      continue;
    }
    const {content,output_config:config,clear_at:clear}=message;
    if(config!==undefined){
      if(!levels.includes(config?.effort)||Object.keys(config).length!==1||clear!==undefined)
        throw new Unsupported('Invalid per-message effort');
      output_config={...output_config,effort:config.effort};
      if(content===''||Array.isArray(content)&&!content.length)continue;
    }
    if(previous!=='user'&&previous!=='system')throw new Unsupported('Invalid system turn placement');
    if(clear!==undefined&&clear!=='next_user_message')throw new Unsupported('Unsupported system message scope');
    const text=textContent(content);
    if(!text)throw new Unsupported('Empty system message');
    if(!clear||index>lastUser)messages.push({role:'system',content:text});
    previous='system';
  }
  return {...input,messages,output_config};
}

// Desktop checks a model change with a one-token, non-streaming text request.
// Choose the API before sending. Never raise that budget or replay a failed call.
export function operation(input) {
  if (input.max_tokens===1 && !input.stream && input.messages.length===1 && input.messages[0]?.role==='user' &&
      !input.tools?.length && !input.tool_choice && input.stop_sequences==null) return oneToken;
  return {endpoint,prepare,adapt};
}

const oneToken = {
  endpoint:'https://api.openai.com/v1/chat/completions',
  prepare(input,model) {
    const messages=[];
    if (input.system!==undefined) messages.push({role:'system',content:textContent(input.system)});
    messages.push({role:'user',content:textContent(input.messages[0].content)});
    return {model,store:false,max_completion_tokens:1,messages,...sampling(input,model),
      ...(isLuna(model) ? {reasoning_effort:'none'} : {})};
  },
  // OpenAI can report an exhausted one-token budget as HTTP 400 before
  // producing any text. Preserve truncation without inventing usage or retrying.
  async truncation(response,model) {
    if (response.status!==400 || model.startsWith('gpt-4')) return;
    const diagnostic = await readDiagnostic(response);
    if (diagnostic?.error?.type !== 'invalid_request_error' ||
        diagnostic.error.message !== 'Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.') return;
    return Response.json({...header({id:'msg_'+randomUUID(),model}),stop_reason:'max_tokens',usage:{}});
  },
  async adapt(response) {
    const data=await response.json();
    const choice=data.choices?.[0], text=choice?.message?.content ?? choice?.message?.refusal;
    if (choice?.finish_reason==='length' && choice.message?.content===null && text==null && !choice.message.tool_calls)
      return Response.json({...header(data),stop_reason:'max_tokens',
        usage:{input_tokens:data.usage?.prompt_tokens,output_tokens:data.usage?.completion_tokens}});
    if (typeof text!=='string' || !['length','stop'].includes(choice.finish_reason)) throw Error();
    return Response.json({...header(data),content:[{type:'text',text}],
      stop_reason:choice.finish_reason==='length'?'max_tokens':'end_turn',
      usage:{input_tokens:data.usage?.prompt_tokens,output_tokens:data.usage?.completion_tokens}});
  }
};

function* history(messages) {
  for (const {role,content} of messages) {
    if (typeof content==='string') {
      yield {role,content};
      continue;
    }
    for (const block of content) {
      switch (block.type) {
        case 'text':
          yield {role,content:block.text};
          break;
        case 'tool_use':
          yield {type:'function_call',call_id:block.id,name:block.name,arguments:JSON.stringify(block.input)};
          break;
        case 'tool_result':
          yield {type:'function_call_output',call_id:block.tool_use_id,
            output:(block.is_error?'Tool error: ':'')+textContent(block.content ?? '')};
          break;
        default: throw new Unsupported('Unsupported input block');
      }
    }
  }
}

function prepare(input,model,effort) {
  if (input.stop_sequences != null && (!Array.isArray(input.stop_sequences) || input.stop_sequences.length))
    throw new Unsupported('OpenAI Responses does not support stop sequences');
  const body = {model,store:false,input:[...history(input.messages)]};
  if (effort!=='default') body.reasoning = {effort};
  if (input.system !== undefined) body.instructions = textContent(input.system);
  if (input.max_tokens !== undefined) body.max_output_tokens = input.max_tokens;
  if (effort==='none'||effort==='default') Object.assign(body,sampling(input,model));
  if (input.stream!==undefined) body.stream=input.stream;
  if (input.tools?.length) {
    body.tools = input.tools.map(tool=>({
      type:'function',name:tool.name,description:tool.description,parameters:tool.input_schema,strict:false
    }));
    const choice = input.tool_choice;
    if (choice) {
      body.tool_choice = choice.type==='tool' ? {type:'function',name:choice.name} :
        choice.type==='any' ? 'required' : choice.type;
      if (choice.disable_parallel_tool_use) body.parallel_tool_calls = false;
    }
  }
  return body;
}

function usage(data) {
  return {input_tokens:data?.input_tokens,output_tokens:data?.output_tokens};
}

function header(response) {
  if (!response?.id || !response.model) throw Error();
  return {id:response.id,type:'message',role:'assistant',model:response.model,
    content:[],stop_reason:null,stop_sequence:null};
}

function toolCall(item) {
  const input = JSON.parse(item.arguments);
  if (!item.call_id || !item.name || !input || typeof input!=='object' || Array.isArray(input)) throw Error();
  return {type:'tool_use',id:item.call_id,name:item.name,input};
}

function outputText(part) {
  const text = part.type==='refusal' ? part.refusal : part.type==='output_text' ? part.text : null;
  if (typeof text!=='string') throw Error();
  return text;
}

function truncated(response) {
  if (response.status==='completed') return false;
  if (response.status==='incomplete' && response.incomplete_details?.reason==='max_output_tokens') return true;
  throw Error();
}

function message(response) {
  const result = header(response);
  const partial = truncated(response);
  let tools = false;
  for (const item of response.output) {
    if (item.type==='reasoning') continue;
    if (item.type==='function_call') {
      if (partial) continue;
      result.content.push(toolCall(item));
      tools = true;
    } else if (item.type==='message') {
      for (const part of item.content) result.content.push({type:'text',text:outputText(part)});
    } else throw Error();
  }
  if (!partial && !result.content.length) throw Error();
  result.stop_reason = partial ? 'max_tokens' : tools ? 'tool_use' : 'end_turn';
  result.usage = usage(response.usage);
  return result;
}

const start = (index,content_block) => ({type:'content_block_start',index,content_block});
const delta = (index,delta) => ({type:'content_block_delta',index,delta});
const stop = index => ({type:'content_block_stop',index});

// Text is provisional. Hold tool calls until the terminal event validates the
// complete arguments, so a truncated response cannot cause a client-side action.
async function* convert(events) {
  let id, active, buffered = 0;
  const streamed = [];
  const calls = new Map();
  for await (const event of events) {
    if (event.type==='response.created') {
      const initial = header(event.response);
      id = initial.id;
      yield {type:'message_start',message:{...initial,usage:{input_tokens:0,output_tokens:0}}};
    } else if (event.type==='response.output_item.added' && event.item.type==='function_call') {
      calls.set(event.output_index,{id:event.item.call_id,parts:[]});
    } else if (event.type==='response.function_call_arguments.delta') {
      const call = calls.get(event.output_index);
      if (!call || typeof event.delta!=='string') throw Error();
      buffered += event.delta.length;
      if (buffered>4*1024*1024) throw Error();
      call.parts.push(event.delta);
    } else if (event.type==='response.output_text.delta' || event.type==='response.refusal.delta') {
      // Text following a pending tool is emitted with the ordered final output.
      if (calls.size) continue;
      if (!id || typeof event.delta!=='string') throw Error();
      const key = event.output_index+':'+event.content_index;
      if (active!==key) {
        if (active!==undefined) yield stop(streamed.length-1);
        active = key;
        yield start(streamed.length,{type:'text',text:''});
        streamed.push('');
      }
      streamed[streamed.length-1] += event.delta;
      yield delta(streamed.length-1,{type:'text_delta',text:event.delta});
    } else if (event.type==='response.completed' || event.type==='response.incomplete') {
      const result = message(event.response);
      if (!id || result.id!==id || streamed.length>result.content.length) throw Error();
      const parts = new Map();
      if (result.stop_reason==='tool_use') {
        for (const [index,call] of calls) {
          const item = event.response.output[index];
          if (item.call_id!==call.id || (call.parts.length && call.parts.join('')!==item.arguments)) throw Error();
          if (call.parts.length) parts.set(call.id,call.parts);
        }
      }
      for (const [index,block] of result.content.entries()) {
        if (index<streamed.length) {
          if (block.type!=='text' || block.text!==streamed[index]) throw Error();
          if (index<streamed.length-1) continue;
        } else if (block.type==='text') {
          yield start(index,{type:'text',text:''});
          yield delta(index,{type:'text_delta',text:block.text});
        } else {
          yield start(index,{...block,input:{}});
          for (const partial_json of parts.get(block.id) ?? [JSON.stringify(block.input)])
            yield delta(index,{type:'input_json_delta',partial_json});
        }
        yield stop(index);
      }
      yield {type:'message_delta',delta:{stop_reason:result.stop_reason,stop_sequence:null},usage:result.usage};
      yield {type:'message_stop'};
      return;
    } else if (event.type==='response.failed' || event.type==='error') throw Error();
  }
}

async function adapt(response, request) {
  if (request.stream) return messageStream(response.body,convert,request);
  return checkedMessage(message(await response.json()),request);
}
