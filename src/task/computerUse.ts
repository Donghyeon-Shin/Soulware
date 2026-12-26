import { globalShortcut, nativeImage } from 'electron';
import type OpenAI from 'openai';
import type { ComputerAction } from 'openai/resources/responses/responses';
import type { ScreenDecision } from '../../app/lib/status/computerUse';
import { analyzeScreen } from '../computerUse/analyze.ts';
import type { askScreenInWindow } from '../computerUse/approval';
import type { ScreenFrame, setupWindowCapture } from '../computerUse/capture.ts';
import type { InputReview, setupInput } from '../computerUse/click.ts';
import { repeatedClick, requiresApproval, type ScreenStep } from '../computerUse/navigation.ts';
import { prepareApp, type ReadyApp } from '../computerUse/prepareApp.ts';
import { screenFailure } from './liveResult.ts';
import type { TaskAnalysis } from './types';
import type { OpenMissingApp } from './appLauncher';
import { appNames } from './appName.ts';

const maxSteps = 5;

type ScreenRequest = {
  taskNumber: number;
  goal: string;
  screenMode: NonNullable<TaskAnalysis['screenMode']>;
  targetApp: string | null;
  targetAppName: string | null;
  windowAction: TaskAnalysis['windowAction'];
  windowMove: TaskAnalysis['windowMove'];
  useForeground: boolean;
  openMissing?: OpenMissingApp;
  originalRequest?: string;
  previousRequest?: string;
  previousSteps?: readonly ScreenStep[];
};

type BlockReason =
  | 'window'
  | 'capture'
  | 'analysis'
  | 'input'
  | 'verification'
  | 'limit'
  | 'unexpected';

// 여러 번의 화면 입력을 포함할 수 있는 Computer Use 실행 한 번의 결과.
export type ComputerUseOutcome =
  | { kind: 'done'; result: string }
  | { kind: 'ask'; question: string }
  | { kind: 'blocked'; reason: BlockReason; error: string; screenSteps: ScreenStep[] }
  | { kind: 'denied' }
  | { kind: 'cancelled' };

function movedAsRequested(direction: NonNullable<TaskAnalysis['windowMove']>, review: InputReview) {
  if (!review.windowDelta) return false;
  const { dx, dy } = review.windowDelta;
  if (direction === 'any') return dx !== 0 || dy !== 0;
  if (direction === 'left' || direction === 'right')
    return Math.abs(dx) >= Math.abs(dy) && (direction === 'left' ? dx < 0 : dx > 0);
  return Math.abs(dy) >= Math.abs(dx) && (direction === 'up' ? dy < 0 : dy > 0);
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
  let active: AbortController | undefined;

  function canStart() {
    return !active && !capture.busy() && !inputs.busy() && !previewBusy();
  }

  function runStep(
    request: ScreenRequest,
    taskSignal: AbortSignal,
    onProgress: (status: 'awaitingApproval' | 'running', windowStatus?: string) => void,
  ): Promise<ComputerUseOutcome> {
    const { taskNumber, goal, screenMode } = request;
    const steps: ScreenStep[] = [...(request.previousSteps ?? [])];
    const previousCount = steps.length;
    const sensitive =
      requiresApproval(goal) ||
      requiresApproval(request.originalRequest ?? '') ||
      requiresApproval(request.previousRequest ?? '');
    const mode =
      screenMode === 'describe'
        ? 'describe'
        : screenMode === 'actions' || sensitive
          ? 'operate'
          : 'navigate';
    const controller = new AbortController();
    const signal = AbortSignal.any([taskSignal, controller.signal]);
    const cancel = () => controller.abort();
    active = controller;
    let watchingEscape = false;

    // 분석 중에는 작업이, 입력 중에는 기존 커서 효과가 Esc를 담당한다.
    function releaseEscape() {
      if (watchingEscape) globalShortcut.unregister('Escape');
      watchingEscape = false;
    }

    function blocked(reason: BlockReason, error: string): ComputerUseOutcome {
      // 재시도는 새 캡처에서 판단한다. 좌표, 키 입력 원문, 승인 정보는 넘기지 않는다.
      const screenSteps = steps.slice(-maxSteps).map(({ before, sent, message }) => ({
        before,
        sent: sent.map(({ type }) => ({ type })),
        message,
      }));
      return { kind: 'blocked', reason, error, screenSteps };
    }

    async function run(): Promise<ComputerUseOutcome> {
      if (signal.aborted) return { kind: 'cancelled' };
      if (mode !== 'describe') watchingEscape = globalShortcut.register('Escape', cancel);
      const { targetApp, targetAppName, windowAction } = request;
      let app: ReadyApp | undefined;
      if (mode !== 'describe' && targetApp && targetAppName) {
        const prepared = await prepareApp(
          appNames(targetApp, targetAppName),
          signal,
          request.useForeground,
          windowAction,
          request.openMissing,
        );
        if (signal.aborted) return { kind: 'cancelled' };
        if ('error' in prepared) return blocked('window', prepared.error);
        if ('stopped' in prepared) return { kind: prepared.stopped };
        if ('question' in prepared) return { kind: 'ask', question: prepared.question };
        onProgress('running', `${targetApp} · ${prepared.action}`);
        if ('result' in prepared) return { kind: 'done', result: prepared.result };
        app = prepared;
      }
      let frame = await capture.captureForTask(signal, mode !== 'describe', app?.displayId);
      if (signal.aborted) return { kind: 'cancelled' };
      if (!frame) return blocked('capture', '마우스가 있는 모니터를 캡처하지 못했어요.');

      let review: InputReview | undefined;
      let lastWindow: string | undefined;
      let previous: ComputerAction[] = [];
      while (!signal.aborted) {
        const target = app?.foreground(!!review);
        if (app && !target)
          return blocked('window', '대상 앱의 전경 창을 확인하지 못해 화면 전송을 중단했어요.');
        const png = encodeScreen(frame);
        const result = await analyzeScreen(client, png, goal, signal, mode, review, steps);
        if (signal.aborted || 'cancelled' in result) return { kind: 'cancelled' };
        if ('error' in result) return blocked('analysis', result.error);
        if (app && app.foreground(!!review)?.root !== target?.root)
          return blocked('window', '화면을 분석하는 동안 대상 창이 바뀌어 작업을 중단했어요.');
        // 창 이동은 드래그 한 번과 같은 창의 실측 결과로만 완료할 수 있다.
        if (request.windowMove && ('answer' in result || result.actions[0]?.type !== 'drag'))
          return blocked('analysis', '창을 옮길 드래그 위치를 확인하지 못해 조작하지 않았어요.');
        if ('answer' in result) {
          if (mode === 'describe' || result.status === 'completed')
            return { kind: 'done', result: result.answer };
          const reason = review ? '목표 달성을 확인하지 못했어요.' : '동작을 실행하지 않았어요.';
          return blocked('verification', screenFailure(reason, result.answer));
        }
        // 다섯 번째 입력의 결과는 확인하되 여섯 번째 동작은 준비하지 않는다.
        const step = steps.length - previousCount + 1;
        if (step > maxSteps)
          return blocked('limit', '화면 조작 5단계 안에 목표를 확인하지 못해 멈췄어요.');

        const { actions, navigation } = result;
        const input = await inputs.prepare(
          frame.id,
          png,
          actions,
          signal,
          { goal, call: result.call },
          target,
        );
        if (signal.aborted) return { kind: 'cancelled' };
        if ('reason' in input) return blocked('input', input.reason);
        const title = 'title' in input ? input.title : undefined;
        if (lastWindow !== title) previous = [];
        if (repeatedClick(previous, actions[0]))
          return blocked(
            'limit',
            '같은 위치를 다시 클릭하려고 해서 멈췄어요. 대상이 열렸는지 확인해 주세요.',
          );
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
          onProgress('awaitingApproval');
          decision = await askApproval(
            {
              kind: 'computerUse',
              taskNumber,
              reason: `${goal}\n${step}/${maxSteps}단계 · ${approvalReason}`,
              frame,
              input,
              actions: actions.slice(0, 'title' in input && input.keyboard ? 2 : 1),
            },
            signal,
          );
          if (signal.aborted || decision === 'cancel') return { kind: 'cancelled' };
          if (decision === 'decline') return { kind: 'denied' };
          onProgress('running');
        }
        const sent = await inputs.runTaskInput(
          input.id,
          decision.kind,
          decision.windowIndex,
          signal,
          !approvalReason,
        );
        if (signal.aborted || sent.cancelled) return { kind: 'cancelled' };
        if (sent.frame === undefined) return blocked('input', sent.message);
        const receipt = sent.frame && inputs.takeReview(sent.frame.id);
        if (!sent.frame || !receipt) {
          steps.push({ before: result.before, sent: [], message: sent.message });
          return blocked('verification', sent.message + ' 실행 후 화면을 확인하지 못했어요.');
        }
        frame = sent.frame;
        previous.push(...receipt.sent);
        review = receipt;
        // 이번 위임 안에서만 조작 직전의 관찰과 실제 전송한 입력을 이어간다.
        steps.push({ before: result.before, sent: receipt.sent, message: receipt.message });
        // 단순 창 이동은 Windows가 확인한 결과로 끝낸다. 같은 드래그를 다시 제안하지 않는다.
        if (request.windowMove && receipt.sent[0]?.type === 'drag') {
          if (movedAsRequested(request.windowMove, receipt))
            return { kind: 'done', result: receipt.message };
          return blocked(
            'verification',
            receipt.message + ' 요청한 이동을 확인하지 못해 다시 옮기지 않았어요.',
          );
        }
        watchingEscape = globalShortcut.register('Escape', cancel);
      }
      return { kind: 'cancelled' };
    }

    // 정정이나 Esc 직후 다음 작업이 시작될 수 있어 늦은 응답은 무시한다.
    return new Promise((resolve) => {
      function finish(outcome: ComputerUseOutcome) {
        if (active !== controller) return;
        active = undefined;
        releaseEscape();
        signal.removeEventListener('abort', stop);
        inputs.cancel();
        resolve(outcome);
      }

      const stop = () => finish({ kind: 'cancelled' });
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      setImmediate(() => {
        void run().then(finish, () =>
          finish(blocked('unexpected', '화면 작업이 중단됐어요. 현재 화면을 확인해 주세요.')),
        );
      });
    });
  }

  return { canStart, runStep, busy: () => !!active };
}
