const apiProc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
  stdout: 'inherit',
  stderr: 'inherit',
  stdin: 'inherit',
});

const webProc = Bun.spawn(['bun', './node_modules/vite/bin/vite.js'], {
  stdout: 'inherit',
  stderr: 'inherit',
  stdin: 'inherit',
});

function shutdown() {
  try {
    apiProc.kill();
  } catch {
    // Ignore
  }
  try {
    webProc.kill();
  } catch {
    // Ignore
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await Promise.race([apiProc.exited, webProc.exited]);
shutdown();
export {};
