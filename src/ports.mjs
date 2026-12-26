import { once } from 'node:events';
import { readFile, rename, writeFile } from 'node:fs/promises';

export const defaultPort = 38681;
export const lastPort = 38780;
export const legacyPort = 6868;
export const managedPort = port => Number.isInteger(port) && port >= defaultPort && port <= lastPort;

// Probe local listeners without credentials or redirects. Check the legacy port only on upgrade.
async function existing(port) {
  try {
    // Older builds lack the identity endpoint. Match their published discovery record.
    const legacy = port === legacyPort;
    const response = await fetch('http://127.0.0.1:'+port+(legacy?'/v1/models':'/dashboard/identity'), {
      redirect:'error', signal:AbortSignal.timeout(600)
    });
    if (!response.ok) { await response.body?.cancel(); return false; }
    const info = await response.json();
    return legacy ? info.data?.[0]?.id === 'openrouter-free/claude-sonnet-4-5'
      && info.data[0].display_name === 'OpenRouter Free (non-Claude)'
      : info.gateway === 'claude-desktop-3p-gateway' && info.port === port;
  } catch { return false; }
}

// Bind first to avoid a gap between probing a vacant port and claiming it.
// Only a verified gateway counts as a successful duplicate launch.
// Return true for a new listener and false for an existing gateway. An unrelated
// listener remains an error so the caller can try another port.
export async function listenOnce(server,port=defaultPort) {
  try {
    server.listen({host:'127.0.0.1',port,exclusive:true});
    await once(server,'listening');
    return true;
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (await existing(port)) return false;
    throw Object.assign(Error('Port '+port+' is busy'),{code:'EADDRINUSE'});
  }
}

// Try ports in the same order and recognize concurrent launches on conflicts.
export async function startGateway(server,file,ports=Array.from({length:lastPort-defaultPort+1},(_,i)=>defaultPort+i),checkLegacy=true) {
  let saved;
  try { saved=JSON.parse(await readFile(file,'utf8'))?.port; }
  catch (error) { if(error.code!=='ENOENT' && !(error instanceof SyntaxError))throw error; }
  // Probe the legacy port only when there is no current installation preference.
  if(!ports.includes(saved) && checkLegacy && await existing(legacyPort))return {started:false,port:legacyPort};
  // Preserve the remembered port even when a lower port becomes available.
  // Set keeps insertion order and removes the second attempt at that port.
  for(const port of new Set(ports.includes(saved)?[saved,...ports]:ports)){
    let started;
    try { started=await listenOnce(server,port); }
    catch(error){
      // A Windows port reservation may return EACCES even with no visible listener.
      if(['EADDRINUSE','EACCES'].includes(error.code))continue;
      throw error;
    }
    // Only the process that owns the socket may publish the chosen port.
    if(started && saved!==port){
      const temp=file+'.'+process.pid+'.tmp';
      try {
        await writeFile(temp,JSON.stringify({port})+'\n',{flag:'wx'});
        await rename(temp,file);
      } catch(error){server.close();throw error}
    }
    return {started,port};
  }
  throw Error('No available gateway port in '+ports[0]+'–'+ports.at(-1));
}
