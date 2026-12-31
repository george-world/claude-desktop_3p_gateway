import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { childEnvironment, credentials, pairCode, validToken } from '../src/credentials.mjs';
import { configDir, initializeRoutes, loadRoutes } from '../src/routes.mjs';
import { managedPort } from '../src/ports.mjs';

async function setup() {
  const token = process.env.CLAUDE_GATEWAY_TOKEN;
  if (token && !validToken(token)) throw Error('Use 32–128 URL-safe characters for CLAUDE_GATEWAY_TOKEN.');
  if (credentials({routes:[]},process.env).error==='invalidKey')
    throw Error('Check provider key formatting and use separate keys for each provider and the gateway.');
  if (!token) {
    if (process.platform !== 'win32') throw Error('Set CLAUDE_GATEWAY_TOKEN before setup.');
    // Check the current files before creating a persistent user variable.
    if ((await loadRoutes()).error) throw Error('Restore routes.local.json before setup.');
    // Only an explicit setup command may create a user variable. Never print or replace it.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$name = 'CLAUDE_GATEWAY_TOKEN'",
      "if ($null -ne [Environment]::GetEnvironmentVariable($name,'User') -or $null -ne [Environment]::GetEnvironmentVariable($name,'Machine')) { exit 2 }",
      "$bytes = New-Object byte[] 32",
      "[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)",
      "[Environment]::SetEnvironmentVariable($name,[BitConverter]::ToString($bytes).Replace('-',''),'User')"
    ].join('\n');
    try {
      execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:'ignore',env:childEnvironment()});
    } catch (error) {
      throw Error(error.status === 2 ? 'A gateway token already exists. Open a fresh terminal and retry.' :
        'Cannot set CLAUDE_GATEWAY_TOKEN. Set it in your user environment and retry.');
    }
    console.log('Created the local token in your Windows user environment. Open a fresh terminal before starting.');
  }
  const created = await initializeRoutes();
  console.log(created ? 'Initialized config/routes.local.json from your existing menu.' : 'Kept your existing route menu.');
  console.log('Stop any previous gateway, start a fresh instance, then run npm run pair.');
}

async function pair() {
  const token = process.env.CLAUDE_GATEWAY_TOKEN;
  if (!validToken(token)) throw Error('Missing local token. Run npm run setup:multi and open a fresh terminal.');
  let challenge;
  try {
    const {port} = JSON.parse(await readFile(new URL('port.local.json',configDir),'utf8'));
    if (!managedPort(port)) throw Error();
    const response = await fetch('http://127.0.0.1:'+port+'/dashboard/identity',{
      redirect:'error',signal:AbortSignal.timeout(3000)
    });
    const data = await response.json();
    if (!response.ok || data.gateway !== 'claude-desktop-3p-gateway' || data.port !== port ||
        typeof data.challenge !== 'string' || !/^[a-f0-9-]{36}$/.test(data.challenge)) throw Error();
    challenge = data.challenge;
  } catch {
    throw Error('Start the multi-provider gateway from this directory before pairing.');
  }
  console.log('Single-use dashboard code (valid for 1–2 minutes): '+pairCode(token,challenge));
}

try {
  if (process.argv[2] === 'setup') await setup();
  else if (process.argv[2] === 'pair') await pair();
  else throw Error('Use npm run setup:multi or npm run pair.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
