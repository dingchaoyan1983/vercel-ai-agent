import { spawn, spawnSync } from 'node:child_process';

// shell: true so Windows resolves npm.cmd (spawning .cmd directly throws EINVAL)
// NODE_ENV here replaces the old `NODE_ENV=...` script prefix, which cmd.exe can't parse.
const children = [
  spawn('npm run dev:server', { stdio: 'inherit', shell: true, env: { ...process.env, NODE_ENV: 'development' } }),
  spawn('npm run dev:client', { stdio: 'inherit', shell: true, env: { ...process.env, NODE_ENV: 'development' } }),
];

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    if (process.platform === 'win32') {
      // Killing cmd.exe alone leaves npm's dev processes running.
      spawnSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', stop);
