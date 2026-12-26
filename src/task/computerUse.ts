import { globalShortcut, nativeImage } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { ComputerAction } from 'openai/resources/responses/responses';
import type { ScreenDecision } from '../../app/lib/status/computerUse';
import { isAlwaysAllowed } from '../approval/settings.ts';
import type { createScreenPlanner } from './screenPlanner';
import type { askScreenInWindow } from '../computerUse/approval';
import type { ScreenFrame, setupWindowCapture } from '../computerUse/capture.ts';
import type { InputReview, setupInput } from '../computerUse/click.ts';
import {
  repeatedClick,
  requiresApproval,
  sameAttempt,
  type ScreenStep,
} from '../computerUse/navigation.ts';
import { prepareApp, type ReadyApp, type ResolveMissingApp } from '../computerUse/prepareApp.ts';
import { screenFailure } from './liveResult.ts';
import type { TaskAnalysis } from './types';

// 화면 판단에 남기는 최근 이력 길이. 실행 횟수를 제한하지 않는다.
const historySize = 12;

type ScreenRequest = {
  taskNumber: number;
  goal: string;
  screenMode: NonNullable<TaskAnalysis['screenMode']>;
  names: readonly string[];
  onAppVerified?: () => void;
  windowAction: TaskAnalysis['windowAction'];
  windowMove: TaskAnalysis['windowMove'];
  useForeground: boolean;
  resolveMissing?: ResolveMissingApp;
  originalRequest?: string;
  previousRequest?: string;
  previousResult?: string;
  onScreen?: (inputs: number) => void;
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

// 화면 배치가 바뀔 수 있는 입력까지 보낸 뒤 다음 좌표는 새 화면에서 판단한다.
function untilScreenChange(actions: ComputerAction[]) {
  for (const [i, action] of actions.entries()) {
    if (i && (action.type === 'screenshot' || action.type === 'wait')) return actions.slice(0, i);
    if (action.type === 'scroll' || action.type === 'drag') return actions.slice(0, i + 1);
    if (action.type === 'keypress') {
      const keys = action.keys.join('+').replace(/\s/g, '');
      if (/^(?:enter|return|esc(?:ape)?|(?:ctrl|control)\+n|page[_-]?(?:up|down))$/i.test(keys))
        return actions.slice(0, i + 1);
    }
  }
  return actions;
}

export function setupComputerUse(
  planScreen: ReturnType<typeof createScreenPlanner>,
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
    let executed = 0;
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
      const screenSteps = steps.map(({ before, sent, message }) => ({
        before,
        sent: sent.map(({ type }) => ({ type })),
        message,
      }));
      return { kind: 'blocked', reason, error, screenSteps };
    }

    async function run(): Promise<ComputerUseOutcome> {
      if (signal.aborted) return { kind: 'cancelled' };
      if (mode !== 'describe') watchingEscape = globalShortcut.register('Escape', cancel);
      const { names = [], windowAction } = request;
      const targetApp = names[0];
      let app: ReadyApp | undefined;
      if (windowAction === 'close' && (!targetApp || screenMode !== 'actions'))
        return blocked('window', '종료할 앱을 확인하지 못했어요.');
      if (mode !== 'describe' && targetApp) {
        const prepared = await prepareApp(
          names,
          signal,
          request.useForeground,
          windowAction,
          request.resolveMissing,
        );
        if (signal.aborted) return { kind: 'cancelled' };
        if ('error' in prepared) return blocked('window', prepared.error);
        if ('stopped' in prepared) return { kind: prepared.stopped };
        if ('question' in prepared) return { kind: 'ask', question: prepared.question };
        request.onAppVerified?.();
        onProgress('running', `${targetApp} · ${prepared.action}`);
        if ('result' in prepared) return { kind: 'done', result: prepared.result };
        app = prepared;
        if (windowAction === 'close') {
          const appName = names.at(-1) ?? targetApp;
          if (!isAlwaysAllowed() || !watchingEscape) {
            releaseEscape();
            onProgress('awaitingApproval');
            const choice = await askApproval({ kind: 'closeApp', taskNumber, appName }, signal);
            if (signal.aborted || choice === 'cancel') return { kind: 'cancelled' };
            if (choice !== 'accept') return { kind: 'denied' };
            onProgress('running');
            // 승인창이 닫히고 기존 창에 포커스가 돌아올 시간을 준다.
            await delay(120, undefined, { signal });
          }
          if (signal.aborted) return { kind: 'cancelled' };
          const result = await app.close();
          if (result === 'closed')
            return { kind: 'done', result: `${targetApp} 종료를 확인했어요.` };
          if (result === 'changed') return blocked('window', '종료할 창이 바뀌어 닫지 않았어요.');
          if (result === 'unavailable')
            return blocked('input', 'Windows에 정상 종료를 요청하지 못했어요.');
          return blocked(
            'verification',
            result === 'pending'
              ? '정상 종료를 요청했지만 앱이 아직 실행 중이에요. 저장이나 종료 확인창이 있는지 확인해 주세요.'
              : '정상 종료를 요청했지만 프로세스 종료를 확인하지 못했어요.',
          );
        }
      }
      let frame = await capture.captureForTask(signal, mode !== 'describe', app?.displayId);
      if (signal.aborted) return { kind: 'cancelled' };
      if (!frame) return blocked('capture', '마우스가 있는 모니터를 캡처하지 못했어요.');

      let review: InputReview | undefined;
      let lastWindow: string | undefined;
      const recentActions: { title?: string; fact?: string; actions: ComputerAction[] }[] = [];
      request.onScreen?.(executed);
      while (!signal.aborted) {
        const target = app?.foreground(!!review);
        if (app && !target)
          return blocked('window', '대상 앱의 전경 창을 확인하지 못해 화면 전송을 중단했어요.');
        const png = encodeScreen(frame);
        const result = await planScreen({
          image: png,
          goal,
          mode,
          signal,
          review,
          steps,
          previousResult: request.previousResult,
        });
        if (signal.aborted || 'cancelled' in result) return { kind: 'cancelled' };
        if ('error' in result) {
          const stage = executed ? `${executed}단계 입력 후` : '첫 입력 전';
          return blocked('analysis', `Astra 화면 판단 · ${stage} · ${result.error}`);
        }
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
        const { navigation } = result;
        const actions = untilScreenChange(result.actions);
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
        const windowIndex = 'windows' in input ? input.defaultWindowIndex : undefined;
        const title = 'title' in input ? input.title : input.windows[windowIndex ?? -1];
        if (lastWindow === title && review && repeatedClick(review.sent.slice(-1), actions[0]))
          return blocked(
            'limit',
            '같은 위치를 다시 클릭하려고 해서 멈췄어요. 대상이 열렸는지 확인해 주세요.',
          );
        lastWindow = title;
        // 같은 관찰과 같은 동작이 되풀이되는 순환을 막는다. 이전 위임의 입력은 포함하지 않는다.
        const repeats = recentActions.filter(
          (item) =>
            item.title === title &&
            item.fact === result.before?.fact &&
            item.actions.length === actions.length &&
            item.actions.every((action, i) => sameAttempt(action, actions[i])),
        ).length;
        if (repeats >= 3)
          return blocked('limit', '같은 창에서 비슷한 동작이 세 번 반복되어 멈췄어요.');

        // 설정은 매 단계 다시 확인한다. 입력할 창 선택과 Esc 중지 가능 여부는 별도로 확인한다.
        const alwaysAllow = isAlwaysAllowed();
        let approvalReason: string | undefined;
        if (!alwaysAllow && input.batch) approvalReason = '순서대로 실행할 동작을 확인해 주세요.';
        else if (!alwaysAllow && input.keyboard) approvalReason = '키보드 입력을 확인해 주세요.';
        else if (!alwaysAllow && sensitive && navigation !== 'scroll')
          approvalReason = '변경이 가능한 작업이라 클릭 전에 확인이 필요해요.';
        else if (!alwaysAllow && !navigation) approvalReason = '자동 탐색 범위 밖의 조작이에요.';
        else if (!watchingEscape)
          approvalReason = 'Esc 중지를 사용할 수 없어 직접 확인이 필요해요.';
        else if (
          !title ||
          (result.windowTitle && !title.toLowerCase().includes(result.windowTitle.toLowerCase()))
        )
          approvalReason = '예상한 창과 실제 대상 창이 일치하는지 확인해 주세요.';
        releaseEscape();
        let decision: ScreenDecision = input.batch
          ? { kind: 'batch', windowIndex }
          : input.keyboard
            ? { kind: 'keyboard', windowIndex }
            : { kind: 'pointer' };
        if (approvalReason) {
          onProgress('awaitingApproval');
          decision = await askApproval(
            {
              kind: 'computerUse',
              taskNumber,
              reason: `${goal}\n${executed + 1}단계 · ${approvalReason}`,
              frame,
              input,
              actions,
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
        const receipt = sent.frame && inputs.takeReview(sent.frame.id);
        if (!sent.frame || !receipt) {
          if (sent.sentTypes?.length) {
            steps.push({ before: result.before, sent: sent.sentTypes, message: sent.message });
            request.onScreen?.(executed + sent.sentTypes.length);
          }
          if (sent.frame === undefined) return blocked('input', sent.message);
          return blocked('verification', sent.message + ' 실행 후 화면을 확인하지 못했어요.');
        }
        executed += receipt.sent.length;
        request.onScreen?.(executed);
        frame = sent.frame;
        recentActions.push({ title, fact: result.before?.fact, actions: receipt.sent });
        if (recentActions.length > historySize) recentActions.shift();
        review = receipt;
        // 이번 위임 안에서만 조작 직전의 관찰과 실제 전송한 입력을 이어간다.
        steps.push({ before: result.before, sent: receipt.sent, message: receipt.message });
        // 처음 확인한 사실은 읽음 표시처럼 조작 뒤 사라질 수 있으므로 오래된 이력 중에서도 보존한다.
        if (steps.length > historySize) steps.splice(steps[0].before?.matched ? 1 : 0, 1);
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
