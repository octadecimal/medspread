import { parentPort, workerData } from 'node:worker_threads';
import type { ScheduleInput, ScheduleResult } from '@medspread/contracts';
import { searchSchedule } from './scheduler';

export type SchedulerMessage =
  | { type: 'started' }
  | { type: 'incumbent'; result: ScheduleResult }
  | { type: 'complete'; result: ScheduleResult; solverMs: number };

const port = parentPort!;
const send = (message: SchedulerMessage) => port.postMessage(message);
const input = workerData as ScheduleInput;
const start = performance.now();
send({ type: 'started' });
const result = searchSchedule({ ...input, searchLimit: input.searchLimit ?? Infinity }, () => performance.now() - start >= 1750,
  (incumbent) => send({ type: 'incumbent', result: incumbent }));
send({ type: 'complete', result, solverMs: performance.now() - start });
