import { getConfig } from './config.js';
import { createServer } from './server.js';

const config = getConfig();
const server = createServer();

async function start() {
  try {
    await server.listen({
      port: config.PORT,
      host: '0.0.0.0',
    });
    console.log(`\n🚀 Video API listening on port ${config.PORT}`);
    console.log(`📁 Data directory: ${config.DATA_DIR}`);
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();

