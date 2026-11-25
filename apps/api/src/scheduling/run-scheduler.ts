import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ScheduleInput, ScheduleResult } from '@medspread/contracts';
import { limitedSchedule } from './scheduler';
import type { SchedulerMessage } from './scheduler.worker';

const budgetMs = 1950;

export function runScheduler(input: ScheduleInput): Promise<{ result: ScheduleResult; solverMs: number }> {
  const compiled = resolve(__dirname, 'scheduler.worker.js');
  const built = existsSync(compiled);
  const worker = new Worker(built ? compiled : resolve(__dirname, 'scheduler.worker.ts'), {
    workerData: input,
    execArgv: built ? [] : ['-r', require.resolve('ts-node/register/transpile-only')],
    env: built ? undefined : { ...process.env, TS_NODE_PROJECT: resolve(__dirname, '../../tsconfig.build.json') },
  });
  return new Promise((resolvePromise, reject) => {
    let incumbent: ScheduleResult | undefined;
    let timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('Schedule worker did not start.'));
    }, 10_000);
    worker.on('message', (message: SchedulerMessage) => {
      switch (message.type) {
        case 'started':
          clearTimeout(timer);
          timer = setTimeout(() => {
            void worker.terminate();
            resolvePromise({ result: incumbent ?? limitedSchedule(input), solverMs: budgetMs });
          }, budgetMs);
          break;
        case 'incumbent':
          incumbent = message.result;
          break;
        case 'complete':
          clearTimeout(timer);
          resolvePromise({ result: message.result, solverMs: message.solverMs });
          break;
      }
    });
    worker.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Schedule worker exited before returning a result (code ' + code + ').'));
    });
  });
}
