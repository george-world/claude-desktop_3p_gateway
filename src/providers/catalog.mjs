import { supported } from '../routes.mjs';

// A catalog check only establishes that the key can read that endpoint.
// Do not infer permissions to run a model and never return account metadata.
export function catalogs(send, providers, access, signal) {
  const cache = new Map(), pending = new Map();

  async function load(provider) {
    const auth = access.authorization(provider);
    if (!auth) return {status:503};
    const router = provider === 'openrouter';
    const url = router ? 'https://openrouter.ai/api/v1/key' : providers[provider].models;
    const response = await send(url,{
      headers:{authorization:auth},redirect:'error',cache:'no-store',
      signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])
    });
    if (!response.ok) {
      await response.body?.cancel();
      return {status:[401,403,429].includes(response.status) ? response.status : 502};
    }
    const {data} = await response.json();
    if (router ? !data || typeof data !== 'object' || Array.isArray(data) : !Array.isArray(data))
      return {status:502};
    const models = router ? [] : supported[provider]
      .filter(id=>data.some(item=>item?.id===id))
      .map(id=>({id,name:id}));
    return {status:200,models,updatedAt:Date.now()};
  }
  return {
    async check(provider, refresh) {
      if (!access.multi || typeof provider !== 'string' || !Object.hasOwn(providers,provider)) return {status:400};
      const recent = cache.get(provider);
      if (recent && !refresh && Date.now()-recent.updatedAt<300000) return recent;
      if (!pending.has(provider)) {
        cache.delete(provider);
        const promise = load(provider).catch(()=>({status:502})).then(result=>{
          if (result.status===200) cache.set(provider,result);
          return result;
        }).finally(()=>pending.delete(provider));
        pending.set(provider,promise);
      }
      return pending.get(provider);
    },
    listed:(provider,id)=>cache.get(provider)?.models.some(m=>m.id===id)
  };
}
