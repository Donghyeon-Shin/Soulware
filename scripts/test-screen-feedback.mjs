import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTaskFeedback } from '../app/lib/liveTaskFeedback.ts';
import { getTaskPose } from '../app/lib/status/avatar.ts';
import { taskLabel } from '../app/lib/status/taskLabels.ts';

const task = { id: 'screen', number: 1, selectedExecutor: 'computerUse' };

function screenFeedback(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const feedback = createLiveTaskFeedback(
    { send: (event) => sent.push(JSON.parse(event)) },
    () => {},
  );
  feedback.trackTask(task.id, 'live-screen');
  return { feedback, sent };
}

test('화면 분석과 동작 승인 대기는 로그에만 표시하고 완료 결과만 같은 음성 위임에 한 번 보낸다', (t) => {
  const { feedback, sent } = screenFeedback(t);
  const running = { ...task, status: 'running' };
  const waiting = { ...task, status: 'awaitingApproval' };
  feedback.send('live-screen', [running]);
  feedback.onTaskUpdate(waiting);
  feedback.onTaskUpdate(running);
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 0);
  assert.equal(taskLabel(running), 'Computer Use 화면 작업 중');
  assert.equal(taskLabel(waiting), 'Computer Use 동작 승인 대기 중');
  const result = '검색창에 문구를 입력했어요.';
  const liveResult = { content: '작업 결과\n' + result };
  const completed = { ...task, status: 'completed', result, liveResult };
  assert.equal(taskLabel(completed), 'Computer Use 완료');
  feedback.onTaskUpdate(completed);
  feedback.onTaskUpdate(completed);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].delegation_id, 'live-screen');
  assert.equal(sent[0].content, liveResult.content);
});

test('화면 캡처 실패와 직접 취소는 음성으로 알리고 정정된 작업은 건너뛴다', (t) => {
  const { feedback, sent } = screenFeedback(t);
  feedback.send('live-screen', [{ ...task, status: 'failed', error: '캡처 실패' }]);
  feedback.trackTask('cancel', 'live-cancel');
  feedback.onTaskUpdate({ ...task, id: 'cancel', status: 'cancelled' });
  feedback.trackTask('old', 'live-old');
  feedback.onTaskUpdate({
    ...task,
    id: 'old',
    status: 'cancelled',
    changedBy: { number: 4, intent: 'correct' },
  });
  for (let i = 0; i < 3; i++) t.mock.timers.tick(1000);
  assert.deepEqual(
    sent.map((event) => event.content),
    ['작업 실패\n캡처 실패', '작업 취소 완료'],
  );
});

test('화면을 분석할 때 고민하고 승인 대기 시 쉬며 Codex가 실행 중이면 집중을 유지한다', () => {
  const screen = { executor: 'computerUse', status: 'running' };
  assert.equal(getTaskPose([screen]), 'thinking');
  assert.equal(getTaskPose([{ ...screen, status: 'awaitingApproval' }]), 'idle');
  assert.equal(getTaskPose([screen, { executor: 'codex', status: 'running' }]), 'focus');
});
