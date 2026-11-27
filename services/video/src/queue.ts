import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { getConfig } from './config.js';
import { VideoTranscodeJob } from './types.js';

let redisConnection: Redis | null = null;

export function getRedisConnection(): Redis {
  if (!redisConnection) {
    const config = getConfig();
    redisConnection = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times) => Math.min(times * 200, 2000),
    });
    redisConnection.on('error', (err) => {
      console.warn('[Redis] Connection warning:', err.message);
    });
  }
  return redisConnection;
}

let transcodeQueue: Queue<VideoTranscodeJob> | null = null;

export function getTranscodeQueue(): Queue<VideoTranscodeJob> {
  if (!transcodeQueue) {
    const connection = getRedisConnection();
    transcodeQueue = new Queue<VideoTranscodeJob>('video-transcode', {
      connection: connection as any,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: true,
        removeOnFail: false,
      },
    });
  }
  return transcodeQueue;
}
