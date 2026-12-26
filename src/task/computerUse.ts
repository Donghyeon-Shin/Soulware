import { globalShortcut, nativeImage } from 'electron';
import type OpenAI from 'openai';
import type { ComputerAction } from 'openai/resources/responses/responses';
import type { ScreenDecision } from '../../app/lib/status/computerUse';
import { analyzeScreen } from '../computerUse/analyze.ts';
import type { askScreenInWindow } from '../computerUse/approval';
import type { ScreenFrame, setupWindowCapture } from '../computerUse/capture.ts';
import type { InputReview, setupInput } from '../computerUse/click.ts';
import { repeatedClick, requiresApproval, type ScreenStep } from '../computerUse/navigation.ts';
import type { createTaskManager } from './index';
import { llmLiveResult, screenFailure } from './liveResult.ts';
import type { Task, TaskReport, TaskUpdate } from './types';

const maxSteps = 5;

export function computerUseReport(task: Task): TaskReport {
  const { id, number, status, result, error } = task;
  return {
    id,
    number,
    status,
    selectedExecutor: 'computerUse',
    sourceTaskNumber:
      task.analysis?.intent === 'retry' ? (task.analysis.targetTaskNumber ?? undefined) : undefined,
    result,
    error,
    liveResult: llmLiveResult(task),
  };
}

function encodeScreen({ rgba, width, height }: ScreenFrame) {
  // Canvas 미리보기용 RGBA를 보존하고 Windows nativeImage용 BGRA로 복사한다.
  const bitmap = Buffer.from(new Uint8Array(rgba));
  for (let i = 0; i < bitmap.length; i += 4) {
    const red = bitmap[i];
    bitmap[i] = bitmap[i + 2];
    bitmap[i + 2] = red;
  }
  const png = nativeImage.createFromBitmap(bitmap, { width, height }).toPNG();
  return Uint8Array.from(png).buffer;
}

export function setupComputerUse(
  client: OpenAI | null,
  capture: ReturnType<typeof setupWindowCapture>,
  inputs: ReturnType<typeof setupInput>,
  askApproval: typeof askScreenInWindow,
  previewBusy: () => boolean,
) {
  let active: string | undefined;

  function start(
    manager: ReturnType<typeof createTaskManager>,
    task: Task,
    session: AbortSignal,
    onUpdate: (report: TaskReport) => void,
  ) {
    const { id, number, analysis } = task;
    if (
      task.status !== 'analyzed' ||
      manager.get(id) !== task ||
      analysis?.executor !== 'computerUse'
    )
      return;
    if (session.aborted) return manager.update(id, { status: 'cancelled' });
    const goal = analysis.summary;
    if (!analysis.screenMode || goal.length > 500 || !goal.trim())
      return manager.update(id, { status: 'failed', error: '화면 작업의 목표를 확인해 주세요.' });
    if (active || capture.busy() || inputs.busy() || previewBusy())
      return manager.update(id, {
        status: 'failed',
        error: '먼저 진행 중인 화면 작업을 마치거나 취소해 주세요.',
      });
    const started = manager.startExecution(id, session);
    if (!started) return;
    const { signal } = started;
    const prior = analysis.intent === 'retry' ? started.source : undefined;
    const steps: ScreenStep[] = [...(prior?.screenSteps ?? [])];
    const previousCount = steps.length;
    const sensitive =
      requiresApproval(goal) ||
      requiresApproval(task.originalRequest ?? '') ||
      requiresApproval(prior?.originalRequest ?? '');
    const mode =
      analysis.screenMode === 'describe'
        ? 'describe'
        : analysis.screenMode === 'actions' || sensitive
          ? 'operate'
          : 'navigate';
    const plan = { executor: 'computerUse', instruction: goal } as const;
    active = id;
    let watchingEscape = false;

    function update(change: TaskUpdate) {
      const updated = manager.update(id, change);
      if (updated) onUpdate(computerUseReport(updated));
    }

    // 분석 중에는 작업이, 입력 중에는 기존 커서 효과가 Esc를 담당한다.
    function releaseEscape() {
      if (watchingEscape) globalShortcut.unregister('Escape');
      watchingEscape = false;
    }

    function finish(change: TaskUpdate) {
      if (active !== id) return;
      active = undefined;
      releaseEscape();
      signal.removeEventListener('abort', cancel);
      inputs.cancel();
      if (manager.get(id)?.status !== 'cancelled') update(change);
    }

    function cancel() {
      finish({ status: 'cancelled' });
    }
    function fail(error: string) {
      // 재시도는 새 캡처에서 판단한다. 좌표, 키 입력 원문, 승인 정보는 넘기지 않는다.
      const screenSteps = steps.slice(-maxSteps).map(({ before, sent, message }) => ({
        before,
        sent: sent.map(({ type }) => ({ type })),
        message,
      }));
      finish({ status: 'failed', error, screenSteps });
    }

    async function run() {
      if (signal.aborted) return;
      if (mode !== 'describe') watchingEscape = globalShortcut.register('Escape', cancel);
      let frame = await capture.captureForTask(signal, mode !== 'describe');
      if (signal.aborted) return;
      if (!frame) return fail('마우스가 있는 모니터를 캡처하지 못했어요.');

      let review: InputReview | undefined;
      let lastWindow: string | undefined;
      let previous: ComputerAction[] = [];
      while (!signal.aborted) {
        const png = encodeScreen(frame);
        const result = await analyzeScreen(client, png, goal, signal, mode, review, steps);
        if (signal.aborted || 'cancelled' in result) return cancel();
        if ('error' in result) return fail(result.error);
        if ('answer' in result) {
          if (mode === 'describe' || result.status === 'completed')
            return finish({ status: 'completed', result: result.answer });
          const reason = review ? '목표 달성을 확인하지 못했어요.' : '동작을 실행하지 않았어요.';
          return fail(screenFailure(reason, result.answer));
        }
        // 다섯 번째 입력의 결과는 확인하되 여섯 번째 동작은 준비하지 않는다.
        const step = steps.length - previousCount + 1;
        if (step > maxSteps) return fail('화면 조작 5단계 안에 목표를 확인하지 못해 멈췄어요.');

        const { actions, navigation } = result;
        const input = await inputs.prepare(frame.id, png, actions, signal, {
          goal,
          call: result.call,
        });
        if (signal.aborted) return;
        if ('reason' in input) return fail(input.reason);
        const title = 'title' in input ? input.title : undefined;
        if (lastWindow !== title) previous = [];
        if (repeatedClick(previous, actions[0]))
          return fail('같은 위치를 다시 클릭하려고 해서 멈췄어요. 대상이 열렸는지 확인해 주세요.');
        lastWindow = title;

        // 승인 여부는 매 단계 실제 동작을 기준으로 판단한다.
        let approvalReason: string | undefined;
        if (input.keyboard) approvalReason = '키보드 입력을 확인해 주세요.';
        else if (sensitive && navigation !== 'scroll')
          approvalReason = '변경이 가능한 작업이라 클릭 전에 확인이 필요해요.';
        else if (!navigation) approvalReason = '자동 탐색 범위 밖의 조작이에요.';
        else if (!watchingEscape)
          approvalReason = 'Esc 중지를 사용할 수 없어 직접 확인이 필요해요.';
        else if (
          !title ||
          (result.windowTitle && !title.toLowerCase().includes(result.windowTitle.toLowerCase()))
        )
          approvalReason = '예상한 창과 실제 대상 창이 일치하는지 확인해 주세요.';
        releaseEscape();
        let decision: ScreenDecision = { kind: 'pointer' };
        if (approvalReason) {
          update({ status: 'awaitingApproval', ...plan });
          decision = await askApproval(
            {
              kind: 'computerUse',
              taskNumber: number,
              reason: `${goal}\n${step}/${maxSteps}단계 · ${approvalReason}`,
              frame,
              input,
              actions: actions.slice(0, 'title' in input && input.keyboard ? 2 : 1),
            },
            signal,
          );
          if (signal.aborted || decision === 'cancel' || decision === 'decline') return cancel();
          update({ status: 'running', ...plan });
        }
        const sent = await inputs.runTaskInput(
          input.id,
          decision.kind,
          decision.windowIndex,
          signal,
          !approvalReason,
        );
        if (signal.aborted || sent.cancelled) return cancel();
        if (sent.frame === undefined) return fail(sent.message);
        const receipt = sent.frame && inputs.takeReview(sent.frame.id);
        if (!sent.frame || !receipt) {
          steps.push({ before: result.before, sent: [], message: sent.message });
          return fail(sent.message + ' 실행 후 화면을 확인하지 못했어요.');
        }
        frame = sent.frame;
        previous.push(...receipt.sent);
        review = receipt;
        // 이번 위임 안에서만 조작 직전의 관찰과 실제 전송한 입력을 이어간다.
        steps.push({ before: result.before, sent: receipt.sent, message: receipt.message });
        watchingEscape = globalShortcut.register('Escape', cancel);
      }
    }

    signal.addEventListener('abort', cancel, { once: true });
    setImmediate(() => {
      void run().catch(() => fail('화면 작업이 중단됐어요. 현재 화면을 확인해 주세요.'));
    });
    return started.task;
  }

  return { start, busy: () => !!active };
}
