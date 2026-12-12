import assert from 'node:assert/strict';
import test from 'node:test';
import { previewProgress } from '../../electron/preview-progress';

test('preview reports actual encoded time, including hours, and reserves completion for the saved file', () => {
  const updates: [number, string][] = [];
  const read = previewProgress(7_200_000, (percent, message) => updates.push([percent, message]));
  for (const line of [
    'frame=24', 'out_time_us=N/A', 'out_time_us=-100', 'out_time_ms=345000000',
    'out_time_us=900000000', 'out_time_us=900100000', 'out_time_us=500000000',
    'out_time_us=3600000000', 'out_time_us=7205000000', 'progress=end',
  ]) read(line);
  assert.deepEqual(updates, [
    [0, '转码中 0:00 / 2:00:00'],
    [12, '转码中 15:00 / 2:00:00'],
    [50, '转码中 1:00:00 / 2:00:00'],
    [99, '转码中 2:00:00 / 2:00:00'],
  ]);
});
