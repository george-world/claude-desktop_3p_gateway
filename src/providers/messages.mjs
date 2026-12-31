export function messagesBody(input, model) {
  const body = {model};
  for (const key of ['messages','system','max_tokens','stream','temperature','top_p','stop_sequences','tools','tool_choice']) {
    if (Object.hasOwn(input,key)) body[key] = input[key];
  }
  return body;
}

// Direct providers share a deliberately small text and client-tool contract.
export class Unsupported extends Error {}
function requireValid(ok, message) {
  if (!ok) throw new Unsupported(message);
}

export function textContent(value) {
  if (typeof value === 'string') return value;
  requireValid(Array.isArray(value) && value.every(b => b?.type==='text' && typeof b.text==='string'),
    'Only text content is supported on this route');
  return value.map(b=>b.text).join('\n');
}

const object = value => value && typeof value==='object' && !Array.isArray(value);
const validId = id => typeof id==='string' && /^[\w-]{1,128}$/.test(id);

export function directInput(input,{adaptive=false,deepThinking=false,systemTurns=false}={}) {
  requireValid(input.messages.length>0 && (input.stream===undefined || typeof input.stream==='boolean') &&
    (input.max_tokens===undefined || (Number.isSafeInteger(input.max_tokens) && input.max_tokens>0)),
    'Invalid Messages parameters');
  requireValid((input.temperature===undefined || (Number.isFinite(input.temperature) && input.temperature>=0 && input.temperature<=1)) &&
    (input.top_p===undefined || (Number.isFinite(input.top_p) && input.top_p>=0 && input.top_p<=1)) &&
    input.top_k===undefined, 'Unsupported sampling parameters');
  requireValid(input.output_config?.format===undefined && input.output_format===undefined &&
    input.mcp_servers===undefined, 'Structured output and server tools are not supported on this route');
  // Desktop sends an automatic budget on ordinary Chat turns. Newer profiles
  // can request adaptive thinking. Never forward arbitrary custom budgets.
  const desktopDefault = input.stream && input.thinking?.type==='enabled' &&
    input.max_tokens>1 && input.thinking.budget_tokens===input.max_tokens-1;
  const adaptiveDefault=adaptive&&input.thinking?.type==='adaptive'&&input.thinking.budget_tokens===undefined;
  requireValid(!input.thinking || input.thinking.type==='disabled' || desktopDefault || adaptiveDefault,
    'Extended thinking is not available on this route');
  // A deferred tool is not available to the model yet. Never turn it into an
  // immediately callable tool. A forced choice must name a visible tool below.
  if (input.tools?.some(tool=>tool.defer_loading===true)) {
    input = {...input,tools:input.tools.filter(tool=>tool.defer_loading!==true)};
  }
  if (input.system!==undefined) textContent(input.system);
  const names = new Set();
  for (const tool of input.tools ?? []) {
    requireValid(validId(tool.name) && !names.has(tool.name) && object(tool.input_schema) &&
      tool.input_schema.type==='object' && !tool.defer_loading && !tool.strict, 'Invalid client tool schema');
    names.add(tool.name);
  }
  const choice = input.tool_choice;
  if (choice) requireValid(['none','auto'].includes(choice.type) || (names.size && (choice.type==='any' ||
    (choice.type==='tool' && names.has(choice.name)))), 'Unsupported tool choice');

  const pending = new Set();
  const calls = new Set();
  for (const message of input.messages) {
    const role = message?.role;
    // Only the Responses adapter normalizes inline system turns. Never
    // accept tool calls or let an instruction interrupt a pending result.
    if(systemTurns&&role==='system'){
      requireValid(!pending.size&&typeof message.content==='string','Invalid system message');
      continue;
    }
    requireValid(role==='assistant' || role==='user','Unsupported message role');
    const results = pending.size>0;
    const content = typeof message.content==='string' ? [{type:'text',text:message.content}] : message.content;
    requireValid(Array.isArray(content) && content.length>0,'Empty or invalid content');
    for (const block of content) {
      if(deepThinking&&block?.type==='thinking'){
        requireValid(role==='assistant'&&!results&&typeof block.thinking==='string'&&
          (block.signature===undefined||typeof block.signature==='string'),'Invalid DeepSeek thinking block');
      } else if (block?.type==='tool_result') {
        requireValid(role==='user' && pending.delete(block.tool_use_id),'Unexpected tool result');
        textContent(block.content ?? '');
      } else if (block?.type==='tool_use') {
        requireValid(role==='assistant' && !results && validId(block.id) && !calls.has(block.id) &&
          validId(block.name) && object(block.input),'Invalid tool call');
        pending.add(block.id);
        calls.add(block.id);
      } else {
        requireValid(!results || !pending.size,'Tool results must precede new text');
        textContent([block]);
      }
    }
    requireValid(!results || !pending.size, 'Missing tool result');
  }
  requireValid(!pending.size,'Missing final tool result');
  return input;
}

// Inspect only bounded error bodies. Never forward or log their contents.
export async function readDiagnostic(response) {
  if (!response.body) return;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) return;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch { return; }
}

export function failure(status, retry) {
  const type = ({400:'invalid_request_error',401:'authentication_error',403:'permission_error',
    404:'not_found_error',413:'request_too_large',429:'rate_limit_error',529:'overloaded_error'})[status] ?? 'api_error';
  const headers = retry && /^\d+$/.test(retry) ? {'retry-after':retry} : {};
  return Response.json({type:'error',error:{type,message:'Provider request failed (HTTP '+status+')'}},{status,headers});
}

// Decode before framing: a split can occur inside a code point or the CRLF delimiter.
async function* events(body) {
  let pending = '';
  const limit = 4 * 1024 * 1024;
  for await (const text of body.pipeThrough(new TextDecoderStream('utf-8',{fatal:true}))) {
    const blocks = (pending+text).split(/\r?\n\r?\n/);
    pending = blocks.pop();
    if (pending.length>limit) throw Error();
    for (const block of blocks) {
      if (block.length>limit) throw Error();
      const payload = block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
      if (payload && payload!=='[DONE]') yield JSON.parse(payload);
    }
  }
}

// Validate against this request's visible tools before handing a call to the client.
function blockCheck({tools=[],tool_choice:choice},thinking) {
  const names = new Set(tools.map(tool=>tool.name));
  const ids = new Set();
  return block=>{
    if (block?.type==='text' && typeof block.text==='string') return;
    if (thinking && block?.type==='thinking' && typeof block.thinking==='string') return;
    if (block?.type!=='tool_use' || !validId(block.id) || ids.has(block.id) || !object(block.input) ||
        !names.has(block.name) || choice?.type==='none' ||
        (choice?.type==='tool' && choice.name!==block.name)) throw Error();
    ids.add(block.id);
  };
}

export function checkedMessage(message,request,thinking=false) {
  if (message?.type!=='message' || !Array.isArray(message.content)) throw Error();
  message.content.forEach(blockCheck(request,thinking));
  if (message.content.some(block=>block.type==='tool_use') && message.stop_reason!=='tool_use') throw Error();
  return Response.json(message);
}

// A pull-based stream keeps backpressure and cancellation across protocol conversion.
export function messageStream(body, convert, request,thinking=false) {
  const check = request && blockCheck(request,thinking);
  const frame = event => Buffer.from('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
  async function* encode() {
    let started = false, open = false, finished = false, index = 0;
    try {
      for await (const event of convert(events(body))) {
        if (event.type==='ping') { yield frame({type:'ping'}); continue; }
        if ((event.type==='message_start') === started) throw Error();
        // A terminal frame alone cannot prove that a block was complete.
        switch (event.type) {
          case 'message_start':
            started = true;
            break;
          case 'content_block_start':
            if (finished || open || event.index!==index) throw Error();
            check?.(event.content_block);
            open = true;
            break;
          case 'content_block_delta':
          case 'content_block_stop':
            if (!open || event.index!==index) throw Error();
            if (event.type==='content_block_stop') { open=false; index++; }
            break;
          case 'message_delta':
            if (open) throw Error();
            if (event.delta?.stop_reason) finished=true;
            break;
          case 'message_stop':
            if (!finished) throw Error();
            break;
          default: throw Error();
        }
        yield frame(event);
        if (event.type==='message_stop') return;
      }
    } catch { /* Never include the upstream error, request, or credentials. */ }
    yield frame({type:'error',error:{type:'api_error',message:'Provider stream failed or ended early'}});
  }
  return new Response(ReadableStream.from(encode()),{headers:{'content-type':'text/event-stream'}});
}
