import test from 'node:test';
import assert from 'node:assert/strict';
import { planExportVerification, verificationRange } from '../app/shared/export-verification.mjs';

const file = path => ({ name: path.split('/').at(-1), webkitRelativePath: path });

test('assigns episode and variant, preserves duplicates and leaves ambiguous names unassigned', () => {
  const { rows, unassigned } = planExportVerification([
    file('输出/龙骸契约/成片/第22集.mp4'),
    file('输出/龙骸契约/无字幕/第22集.mp4'),
    file('输出/龙骸契约_EP23.mov'),
    file('输出/龙骸契约_EP23 (1).mp4'),
    file('输出/龙骸契约_EP23_no_subtitles.mp4'),
    file('输出/龙骸契约/第二十四集_无字幕成片.mov'),
    file('输出/龙骸契约24.mp4'),
    file('输出/龙骸契约_第22-23集.mp4'),
    file('输出/龙骸契约_第22集-23集.mp4'),
    file('输出/龙骸契约_第22集-EP23.mp4'),
    file('输出/另一个项目_第24集.mp4'),
    file('输出/龙骸契约_第24集.srt'),
  ], { project: '龙骸契约', first: '22', last: '25', dual: true });
  assert.deepEqual(rows.map(row => [row.episode, row.main.length, row.clean.length]), [
    [22, 1, 1], [23, 2, 1], [24, 1, 1], [25, 0, 0],
  ]);
  assert.deepEqual(unassigned, ['输出/龙骸契约_第22-23集.mp4', '输出/龙骸契约_第22集-23集.mp4', '输出/龙骸契约_第22集-EP23.mp4']);
});

test('single-version verification ignores no-subtitle matches and validates episode ranges', () => {
  const { rows } = planExportVerification([file('Output/01.MP4'), file('Output/No Subtitles/01.mp4')], { first: 1, last: 2 });
  assert.deepEqual(rows.map(row => row.main.length), [1, 0]);
  assert.throws(() => verificationRange('', 5), /有效/);
  assert.throws(() => verificationRange(3, 2), /有效/);
  assert.throws(() => verificationRange(1, 501), /500/);
});
