import {randomBytes,randomUUID} from 'node:crypto';
import {unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {request} from 'node:http';
import {localText,publish} from './approval-settings.mjs';
import {seal,unseal} from './seal.mjs';

const channelPath=dir=>join(dir,'approval-channel.local.json');
const purpose='pre-tool-use/v1';
export const maxEnvelope=256*1024;

// A project can outlive the gateway or a change of port. Never accept an
// unsigned answer from a different process listening at the old address.
export function startChannel(dir,port,review) {
  const path=channelPath(dir);
  const key=randomBytes(32);
  const info=JSON.stringify({port,key:key.toString('base64')});
  publish(path,info,localText(path,1024));
  const seen=new Map();
  let closed=false;
  return {
    handle(data){
      if(closed||data.length>maxEnvelope)return;
      let msg;
      try{msg=JSON.parse(unseal(key,purpose,data))}catch{return}
      const now=Date.now();
      for(const [id,until] of seen)if(until<=now)seen.delete(id);
      if(!msg||typeof msg.nonce!=='string'||!Number.isSafeInteger(msg.at)||Math.abs(msg.at-now)>10000||
         seen.has(msg.nonce)||seen.size>=4096)return;
      seen.set(msg.nonce,now+21000);
      const result=review(msg.project,msg.event);
      return seal(key,purpose+'/'+msg.nonce,result??'inherit');
    },
    close(){
      closed=true;
      try{if(localText(path,1024)===info)unlinkSync(path)}catch{}
    }
  };
}

export async function consult(dir,project,event) {
  const {port,key:encoded}=JSON.parse(localText(channelPath(dir),1024));
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('port');
  const key=Buffer.from(encoded,'base64'),nonce=randomUUID();
  const body=seal(key,purpose,JSON.stringify({project,event,nonce,at:Date.now()}));
  if(body.length>maxEnvelope)throw Error('size');
  const response=await new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path:'/hooks/pre-tool-use',method:'POST',agent:false,
      headers:{'Content-Type':'application/octet-stream','Content-Length':body.length},signal:AbortSignal.timeout(3500)},res=>{
      let data='';
      res.setEncoding('ascii');
      res.on('error',reject);
      res.on('data',part=>{data+=part;if(data.length>512)res.destroy(Error('size'))});
      res.on('end',()=>res.statusCode===200?resolve(data):reject(Error('status')));
    });
    req.on('error',reject);
    req.end(body);
  });
  return unseal(key,purpose+'/'+nonce,response).toString();
}
