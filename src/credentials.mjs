import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const variables = {openrouter:'OPENROUTER_API_KEY', deepseek:'DEEPSEEK_API_KEY', openai:'OPENAI_API_KEY'};
const secrets = new Set(['CLAUDE_GATEWAY_TOKEN',...Object.values(variables)]);
export const validToken = token => typeof token === 'string' && /^[\w-]{32,128}$/.test(token);

export function childEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key])=>!secrets.has(key.toUpperCase())));
}

function matches(actual, expected) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false;
  const value = Buffer.from(actual);
  return value.length === Buffer.byteLength(expected) && timingSafeEqual(value,Buffer.from(expected));
}

// Only a short-lived, single-use challenge response passes through the browser.
export function pairCode(token, challenge, now = Date.now()) {
  return createHmac('sha256',token).update('dashboard:'+challenge+':'+Math.floor(now/60000))
    .digest('base64url').slice(0,12);
}

export function credentials(picker, env) {
  const token = env.CLAUDE_GATEWAY_TOKEN;
  const sessions = new Map();
  const hasSession=(session,now=Date.now())=>sessions.get(session)>now;
  const expires=session=>sessions.get(session);
  function openSession(now=Date.now()) {
    if (sessions.size >= 8) sessions.delete(sessions.keys().next().value);
    const id = randomUUID();
    sessions.set(id,now+1800000);
    return id;
  }
  if (!picker.routes && !token) {
    return {
      multi:false,openSession,hasSession,expires,
      authorize:header=>typeof header === 'string' && /^Bearer sk-or-[\w-]+$/.test(header),
      authorization:(provider,header)=>provider === 'openrouter' ? header : undefined,
      manages:()=>true
    };
  }

  let error = picker.error || (!picker.routes ? 'setupRequired' : !validToken(token) ? 'invalidToken' : null);
  const keys = new Map();
  for (const [provider, variable] of Object.entries(variables)) {
    const key = env[variable];
    if (!key?.trim()) continue;
    // A duplicate could disclose one provider's credential to a different host.
    if (!/^[\x21-\x7e]{1,2048}$/.test(key) || key === token || [...keys.values()].includes('Bearer '+key))
      error = 'invalidKey';
    else keys.set(provider,'Bearer '+key);
  }
  let challenge = randomUUID();
  let failures = [];
  return {
    multi:true, error,
    configured:Object.fromEntries(Object.keys(variables).map(p=>[p,keys.has(p)])),
    authorize:header=>!error && matches(header,'Bearer '+token),
    authorization:provider=>error ? undefined : keys.get(provider),
    challenge:()=>challenge,
    // Domain-separated from pairing. Never use a provider key to store chats.
    debugKey:()=>createHmac('sha256',token).update('claude-gateway/debug-log/v1').digest(),
    openSession:()=>error?undefined:openSession(),hasSession,expires,
    mask(text){
      for(const value of [token,...keys.values()].map(v=>v?.replace(/^Bearer /,''))){
        if(value)text=text.replaceAll(value,'[redacted]');
      }
      return text;
    },
    pair(code, now = Date.now()) {
      failures = failures.filter(at=>now-at<60000);
      if (error || failures.length >= 5) return;
      if (![now,now-60000].some(at=>matches(code,pairCode(token,challenge,at)))) {
        failures.push(now);
        return;
      }
      challenge = randomUUID();
      failures = [];
      return openSession(now);
    },
    manages:hasSession
  };
}
