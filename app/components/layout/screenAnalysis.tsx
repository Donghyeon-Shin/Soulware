import { useEffect, useRef, useState, type RefObject } from 'react';
import { LoaderCircle, MousePointerClick, ScanText, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { ActionList, pointerLabel } from './screenActions';
import type { ScreenAnalysis, ScreenMode } from '../../../src/computerUse/analyze';
import type { ScreenFrame } from '../../../src/computerUse/capture';

const reviewLabels = { completed: '목표 달성', blocked: '진행 불가', uncertain: '확인 필요' };

// 미리보기와 함께 닫힘
// Computer Use 시연용 화면 분석 패널
export default function ScreenAnalysisPanel({
  canvas,
  captureId,
  result,
  setResult,
  onRecapture,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  captureId: number;
  result?: ScreenAnalysis;
  setResult: (result: ScreenAnalysis | undefined) => void;
  onRecapture: (frame: ScreenFrame | null, message: string) => boolean;
}) {
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<'analysis' | 'input' | 'review'>();
  const [inputStatus, setInputStatus] = useState('');
  const [windowIndex, setWindowIndex] = useState<number>();
  const request = useRef<AbortController | null>(null);
  const proposal = result && 'actions' in result ? result : undefined;
  const offer = proposal?.input;
  const pointer = pointerLabel(proposal?.actions[0]);

  function cancel() {
    request.current?.abort();
    request.current = null;
    window.windowCapture?.cancelAnalysis();
  }

  useEffect(() => cancel, []);

  function clearProposal() {
    if (offer && 'id' in offer) cancel();
    setWindowIndex(undefined);
    setInputStatus('');
    setResult(undefined);
  }

  async function analyze(mode: ScreenMode, id = captureId) {
    const image = canvas.current;
    const bridge = window.windowCapture;
    if (!image || !bridge || request.current) return;
    if (mode !== 'review') clearProposal();
    const controller = new AbortController();
    request.current = controller;
    setPending(mode === 'review' ? 'review' : 'analysis');
    try {
      // 확대 비율과 관계없이 미리보기의 원본 한 장만 전송, 다시 캡처하지 않음.
      const png = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('PNG 변환 실패');
      const bytes = await png.arrayBuffer();
      if (controller.signal.aborted) return;
      const response = await bridge.analyze(bytes, question, mode, id);
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted)
        setResult({ error: '분석을 요청하지 못했어요. 다시 시도해 주세요.' });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  }

  async function runInput(kind: 'pointer' | 'keyboard') {
    const bridge = window.windowCapture;
    if (!bridge || !proposal || !offer || !('id' in offer) || request.current) return;
    if ('windows' in offer && (kind !== 'keyboard' || windowIndex === undefined)) return;
    if (kind === 'keyboard' && !offer.keyboard) return;
    const controller = new AbortController();
    request.current = controller;
    setPending('input');
    setInputStatus('');
    // 실행 여부와 관계없이 이 제안은 다시 사용할 수 없음.
    setResult({ actions: proposal.actions });
    try {
      const { message, frame } = await bridge.runInput(
        offer.id,
        kind,
        'windows' in offer ? windowIndex : undefined,
      );
      if (controller.signal.aborted) return;
      setInputStatus(frame ? `${message} 실행 후 화면으로 갱신했어요.` : message);
      if (frame === undefined) return;
      setWindowIndex(undefined);
      if (onRecapture(frame, message) && frame) {
        // 캔버스는 이미 갱신됐지만 React의 captureId는 아직 실행 전 값이다.
        request.current = null;
        await analyze('review', frame.id);
      }
    } catch {
      if (!controller.signal.aborted)
        setInputStatus('입력 결과를 확인할 수 없어요. 화면을 확인해 주세요.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  }

  return (
    <section aria-label='화면 분석' className='space-y-2.5 border-t border-border px-4 py-3'>
      <div className='flex items-center gap-2'>
        <input
          type='text'
          aria-label='화면에 관한 질문 또는 작업 목표'
          placeholder='질문 또는 작업 목표'
          className='h-9 min-w-0 flex-1 select-text rounded-md border border-input bg-background px-3 text-[13px] placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'
          value={question}
          maxLength={500}
          disabled={!!pending}
          onChange={(event) => {
            setQuestion(event.target.value);
            clearProposal();
          }}
        />
        {pending === 'input' ? (
          <Button variant='outline' onClick={() => window.windowCapture?.cancelAnalysis()}>
            <Square className='size-3 fill-current' /> 중지 (Esc)
          </Button>
        ) : pending ? (
          <Button
            variant='outline'
            onClick={() => {
              cancel();
              setPending(undefined);
            }}
          >
            <Square className='size-3 fill-current' /> 취소
          </Button>
        ) : (
          <>
            <Button
              variant='outline'
              size='sm'
              title='질문을 비우면 화면을 요약해요'
              onClick={() => analyze('describe')}
            >
              <ScanText className='max-[480px]:hidden' /> 화면 분석
            </Button>
            <Button size='sm' disabled={!question.trim()} onClick={() => analyze('actions')}>
              <MousePointerClick className='max-[480px]:hidden' /> 동작 제안
            </Button>
          </>
        )}
      </div>
      <div aria-live='polite'>
        {(pending === 'analysis' || pending === 'review') && (
          <p className='mb-2 flex items-center gap-2 text-[13px] text-primary'>
            <LoaderCircle className='size-4 animate-spin' />
            {pending === 'review'
              ? 'AI가 새 화면에서 실행 결과를 확인하고 있어요.'
              : 'OpenAI에 전송하고 분석하는 중이에요.'}
          </p>
        )}
        {result && 'answer' in result && (
          <div className='entries mb-2 max-h-[22vh] space-y-1.5 rounded-lg bg-primary/5 px-3'>
            <h3 className='font-semibold text-primary'>
              {result.status ? reviewLabels[result.status] : '분석 결과'}
            </h3>
            <p className='wrap-anywhere whitespace-pre-wrap text-foreground'>{result.answer}</p>
          </div>
        )}
        {proposal && <ActionList actions={proposal.actions} next={proposal.next} />}
        {offer && 'title' in offer && pointer && (
          <div className={offer.keyboard ? 'mb-2 space-y-2' : 'mb-2 flex items-center gap-2'}>
            <span className='block min-w-0 flex-1 truncate text-[13px]' title={offer.title}>
              대상 창 · {offer.title}
            </span>
            <div className='flex flex-wrap gap-2'>
              <Button size='sm' onClick={() => runInput('pointer')}>
                {pointer}
              </Button>
              {offer.keyboard && (
                <Button size='sm' variant='outline' onClick={() => runInput('keyboard')}>
                  클릭 후 {offer.keyboard}
                </Button>
              )}
            </div>
          </div>
        )}
        {offer && 'windows' in offer && (
          <div className='mb-2 flex items-center gap-2'>
            <select
              aria-label='입력할 창'
              className='h-8 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-2 text-[13px]'
              value={windowIndex ?? ''}
              title={windowIndex === undefined ? undefined : offer.windows[windowIndex]}
              onChange={(event) =>
                setWindowIndex(event.target.value === '' ? undefined : Number(event.target.value))
              }
            >
              <option value='' disabled>
                입력할 창 선택
              </option>
              {offer.windows.map((title, index) => (
                <option key={index} value={index}>
                  {title}
                </option>
              ))}
            </select>
            <Button
              size='sm'
              disabled={windowIndex === undefined}
              onClick={() => runInput('keyboard')}
            >
              {offer.keyboard}
            </Button>
          </div>
        )}
        {offer && 'reason' in offer && <p className='mb-2 text-[13px]'>{offer.reason}</p>}
        {pending === 'input' && (
          <p className='mb-2 text-[13px] text-primary'>
            0.8초 대기 후 실행하고 화면을 갱신해요. 대기 중 Esc로 취소할 수 있어요.
          </p>
        )}
        {inputStatus && <p className='mb-2 text-[13px]'>{inputStatus}</p>}
        {result && 'error' in result && (
          <p className='mb-2 text-[13px] text-destructive'>{result.error}</p>
        )}
        <p className='text-xs leading-relaxed text-muted-foreground'>
          OpenAI에 화면과 목표를 보내요. 첫 동작 제안은 최대 2회, 실행 후 새 화면과 입력 기록으로
          결과를 확인할 때마다 1회 과금될 수 있어요. 다음 동작은 직접 눌러야 실행돼요.
        </p>
      </div>
    </section>
  );
}
