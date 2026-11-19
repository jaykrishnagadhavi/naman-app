import { startWorker } from './worker.js';

console.log('[Worker] Launching ABrainoConscious video transcoding worker...');
const worker = startWorker();

process.on('SIGTERM', async () => {
  console.log('[Worker] Shutting down gracefully...');
  await worker.close();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('[Worker] Shutting down gracefully...');
  await worker.close();
  process.exit(0);
});

