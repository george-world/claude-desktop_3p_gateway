// Bodies never enter the monitor, request log, public dashboard or disk.
// One management session owns a capture. Clearing invalidates in-flight taps.
export function createDebug(access, {limit=64*1024*1024, maxEntries=20, ttl=15*60000}={}) {
  const records=new Map();
  let owner, expiresAt, timer, used=0, version=0;

  function discard(record){
    used-=record.size;
    record.parts.clear();
    records.delete(record.id);
  }
  function clear(){
    for(const record of records.values())discard(record);
    version++;
  }
  function stop(){
    clearTimeout(timer);
    owner=expiresAt=undefined;
    clear();
  }
  function active(){
    if(owner&&(Date.now()>=expiresAt||!access.hasSession(owner)))stop();
    return !!owner;
  }
  function state(){
    return {enabled:active(),version,expiresAt};
  }
  function summary(record){
    const {time,provider,route,status,duration}=record.row;
    return {id:record.id,time,provider,route,status,duration,finished:record.finished,
      truncated:record.truncated,upstreamStatus:record.upstreamStatus,endpoint:record.endpoint};
  }
  function read(record){
    const detail=summary(record);
    for(const [name,chunks] of record.parts){
      // Do not return an in-flight response ending halfway through a secret.
      if(!record.finished&&(name==='response'||name==='upstreamResponse'))continue;
      // Redact after reassembly: secrets and UTF-8 characters can span frames.
      let text=Buffer.concat(chunks).toString();
      if(access.mask)text=access.mask(text);
      detail[name]=text.replace(/\bsk-[\w-]{8,}/gi,'[redacted]')
        .replace(/\bBearer [\w.~-]+/gi,'Bearer [redacted]')
        .replace(/("(?:authorization|x-api-key|api[_-]?key|password|access_token|refresh_token|cookie)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,'$1"[redacted]"');
    }
    return detail;
  }
  function command({action,id,confirmed},session){
    if(!access.hasSession(session))return [403];
    if(action==='stop'){stop();return [200,state()]}
    if(action==='start'){
      if(confirmed!==true)return [400];
      if(active())return [409];
      owner=session;
      expiresAt=Math.min(Date.now()+ttl,access.expires(session));
      timer=setTimeout(stop,expiresAt-Date.now()).unref();
      version++;
      return [200,state()];
    }
    if(!active())return [404];
    if(session!==owner)return [403];
    if(action==='release'){stop();return [200,state()]}
    if(action==='clear'){clear();return [200,state()]}
    if(action==='list')return [200,{...state(),items:[...records.values()].reverse().map(summary)}];
    if(action==='read')return records.has(id)?[200,read(records.get(id))]:[404];
    return [400];
  }

  function begin(row){
    if(!active())return;
    if(records.size>=maxEntries)discard(records.values().next().value);
    const record={id:row.requestId,row,parts:new Map(),size:0,finished:false,truncated:false};
    records.set(record.id,record);
    version++;
    function append(name,chunk){
      if(!records.has(record.id)||record.truncated)return;
      const size=Buffer.byteLength(chunk)+96;
      while(used+size>limit){
        const oldest=records.values().next().value;
        if(oldest===record){record.truncated=true;return}
        discard(oldest);
      }
      used+=size;
      record.size+=size;
      if(!record.parts.has(name))record.parts.set(name,[]);
      record.parts.get(name).push(Buffer.from(chunk));
    }
    function observe(name,response){
      if(name==='upstreamResponse')record.upstreamStatus=response.status;
      if(!response.body||!records.has(record.id))return response;
      pending++;
      const body=response.body.pipeThrough(new TransformStream({
        transform(chunk,controller){append(name,chunk);controller.enqueue(chunk)},
        flush(){pending--}
      }));
      return new Response(body,{status:response.status,headers:response.headers});
    }
    let pending=0;
    return {append,observe,
      async drainError(response){
        if(!response.body)return;
        const reader=response.body.getReader();
        const timeout=setTimeout(()=>{record.truncated=true;reader.cancel().catch(()=>{})},1500);
        try {
          while(!record.truncated&&records.has(record.id)){
            if((await reader.read()).done)return;
          }
          await reader.cancel();
        } catch {record.truncated=true}
        finally {clearTimeout(timeout)}
      },
      upstream(url,body){record.endpoint=url;append('upstreamRequest',body)},
      finish(){
        if(!records.has(record.id))return;
        if(pending||row.outcome==='interrupted'||row.status===413)record.truncated=true;
        record.finished=true;
        version++;
      }
    };
  }
  return {begin,command,state,stop};
}
