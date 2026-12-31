import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

// Bind the encrypted payload to its purpose so that a record or a reply
// cannot be substituted for a different one.
export function seal(key,scope,data) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(scope));
  const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
}
export function unseal(key,scope,text) {
  const data=Buffer.from(text,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  cipher.setAAD(Buffer.from(scope));
  cipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]);
}
