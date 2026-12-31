import { debugLog } from './debug-log.mjs';

// Only in-flight captures live here. Completed, masked bodies have a separate
// encrypted log. Never attach them to the public request rows or snapshots.
export function createDebug(access, {dir,fileLimit,limit=64*1024*1024,maxEntries=20,ttl=15*60000}={}) {
  const log=dir&&debugLog(dir,access.debugKey,fileLimit);
  const records=new Map();
  let owner, expiresAt, timer, used=0, version=0, warning=false, closed=false;
  let pending=Promise.resolve(), stopVersion=0;
  function queue(task){
    pending=pending.then(task).catch(()=>{
      // Neither a storage failure nor a diagnostic may reach inference or stdout.
      warning=true;
      version++;
      return [500];
    });
    return pending;
  }
  function release(record){
    used-=record.size;
    record.parts.clear();
  }
  function discard(record){
    records.delete(record.id);
    release(record);
  }
  function stop(){
    clearTimeout(timer);
    stopVersion++;
    owner=expiresAt=undefined;
    // Keep the complete request but never collect a reply after Stop.
    for(const record of records.values())finish(record,true);
    version++;
  }
  function active(){
    if(owner&&(Date.now()>=expiresAt||!access.hasSession(owner)))stop();
    return !!owner;
  }
  function state(){
    const stats=log?.stats();
    return {enabled:active(),version,expiresAt,...stats,warning:warning||!!stats?.warning};
  }
  function summary(record){
    const {time,provider,route,status,duration,effort,outcome}=record.row;
    const item={id:record.id,time,provider,route,effort,status,duration,outcome,finished:record.finished,
      truncated:record.truncated,upstreamStatus:record.upstreamStatus,endpoint:record.endpoint};
    return Object.fromEntries(Object.entries(item).filter(([,value])=>value!==undefined));
  }
  function bodies(record){
    const result={};
    for(const [name,chunks] of record.parts){
      // Do not persist or show a response ending halfway through a secret.
      if((!record.finished||record.truncated)&&(name==='response'||name==='upstreamResponse'))continue;
      // Redact after reassembly: secrets and UTF-8 characters can span frames.
      let text=Buffer.concat(chunks).toString();
      if(access.mask)text=access.mask(text);
      result[name]=text.replace(/\bsk-[\w-]{8,}/gi,'[redacted]')
        .replace(/\bBearer [\w.~-]+/gi,'Bearer [redacted]')
        .replace(/("(?:authorization|x-api-key|api[_-]?key|password|access_token|refresh_token|cookie)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,'$1"[redacted]"');
    }
    return result;
  }
  function finish(record,partial){
    if(records.get(record.id)!==record)return;
    records.delete(record.id);
    if(partial)record.truncated=true;
    record.finished=true;
    const item=summary(record);
    queue(async()=>{
      try{await log.append(item,bodies(record))}
      finally{release(record);version++}
    });
  }
  function command({action,id,confirmed},session){
    if(!log||!access.hasSession(session))return [403];
    if((action==='start'||action==='clear')&&confirmed!==true)return [400];
    if(active()&&action!=='stop'&&session!==owner)return [action==='start'?409:403];
    const startedBefore=stopVersion;
    if(action==='stop'||action==='release')stop();
    if(action==='clear'){
      for(const record of records.values())discard(record);
    }
    return queue(async()=>{
      if(closed||!access.hasSession(session))return [403];
      if(action==='stop'||action==='release')return [200,state()];
      // A different tab can finish opening the archive while this waits.
      if(active()&&session!==owner)return [action==='start'?409:403];
      if(action==='clear'){
        await log.clear();
        warning=false;
        version++;
        return [200,state()];
      }
      if(!['start','list','read'].includes(action))return [400];
      await log.prepare();
      if(closed||!access.hasSession(session))return [403];
      if(action==='start'){
        // Closing a tab during key retrieval must cancel its pending start.
        if(active()||startedBefore!==stopVersion)return [409];
        owner=session;
        expiresAt=Math.min(Date.now()+ttl,access.expires(session));
        timer=setTimeout(stop,expiresAt-Date.now()).unref();
        version++;
        return [200,state()];
      }
      if(action==='list'){
        const items=[...records.values()].reverse().map(summary).concat(log.list());
        items.sort((a,b)=>String(b.time??'').localeCompare(String(a.time??'')));
        return [200,{...state(),items}];
      }
      const record=records.get(id);
      const detail=record?{...summary(record),...bodies(record)}:await log.read(id);
      if(!access.hasSession(session))return [403];
      return detail?[200,detail]:[404];
    });
  }

  function begin(row){
    if(!active())return;
    if(records.size>=maxEntries)discard(records.values().next().value);
    const record={id:row.requestId,row,parts:new Map(),size:0,finished:false,truncated:false};
    records.set(record.id,record);
    version++;
    function append(name,chunk){
      if(records.get(record.id)!==record||record.truncated)return;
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
      pendingStreams.add(name);
      const body=response.body.pipeThrough(new TransformStream({
        transform(chunk,controller){append(name,chunk);controller.enqueue(chunk)},
        flush(){pendingStreams.delete(name)}
      }));
      return new Response(body,{status:response.status,headers:response.headers});
    }
    const pendingStreams=new Set();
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
        // A protocol adapter stops reading at the terminal SSE event and
        // cancels its upstream reader. That bypasses TransformStream.flush.
        // Require a completed downstream reply and exclude any partial tail.
        if(row.stream&&row.outcome==='ok'&&pendingStreams.size===1&&pendingStreams.has('upstreamResponse')){
          const bytes=Buffer.concat(record.parts.get('upstreamResponse')??[]);
          const boundary=Math.max(bytes.lastIndexOf('\n\n'),bytes.lastIndexOf('\n\r\n'));
          if(boundary>=0){
            record.parts.set('upstreamResponse',[bytes.subarray(0,bytes.indexOf('\n',boundary+1)+1)]);
            pendingStreams.delete('upstreamResponse');
          }
        }
        finish(record,pendingStreams.size||row.outcome==='interrupted'||row.status===413);
      }
    };
  }
  function shutdown(){
    closed=true;
    stop();
    return pending;
  }
  return {begin,command,state,shutdown};
}
