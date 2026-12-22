'use strict';

// Starts backend API (port 3000) and frontend Vite dev server (port 5173) together.
const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';

const procs = [
  {
    name: 'backend',
    cmd: process.execPath,
    args: ['server.js'],
    cwd: path.join(root, 'backend'),
    env: { ...process.env },
  },
  {
    name: 'frontend',
    cmd: process.execPath,
    args: [
      path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
      '--host',
      'localhost',
      '--port',
      '5173',
      '--strictPort',
    ],
    cwd: path.join(root, 'frontend'),
    env: { ...process.env },
  },
];

const children = [];

function stopAll(code = 0) {
  for (const child of children) {
    if (!child.killed) {
      if (isWin) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    }
  }
  setTimeout(() => process.exit(code), 300);
}

for (const spec of procs) {
  const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${spec.name}] exited with code ${code}`);
      stopAll(code);
    }
  });
  child.on('error', (err) => {
    console.error(`[${spec.name}] failed to start: ${err.message}`);
    stopAll(1);
  });
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
