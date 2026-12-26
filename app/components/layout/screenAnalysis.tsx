import { useEffect, useRef, useState, type RefObject } from 'react';
import { LoaderCircle, MousePointerClick, ScanText, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { ActionList } from './screenActions';
import type { ScreenAnalysis, ScreenMode } from '../../../src/computerUse/analyze';

// 미리보기와 함께 닫힘
// Computer Use 시연용 화면 분석 패널
export default function ScreenAnalysisPanel({
  canvas,
  captureId,
  result,
  setResult,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  captureId: number;
  result?: ScreenAnalysis;
  setResult: (result: ScreenAnalysis | undefined) => void;
}) {
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<'analysis' | 'click'>();
  const [clickStatus, setClickStatus] = useState('');
  const request = useRef<AbortController | null>(null);
  const proposal = result && 'actions' in result ? result : undefined;
  const click = proposal?.click;

  function cancel() {
    request.current?.abort();
    request.current = null;
    window.windowCapture?.cancelAnalysis();
  }

  useEffect(() => cancel, []);

  async function analyze(mode: ScreenMode) {
    const image = canvas.current;
    const bridge = window.windowCapture;
    if (!image || !bridge || request.current) return;
    if (click && 'id' in click) cancel();
    const controller = new AbortController();
    request.current = controller;
    setPending('analysis');
    setClickStatus('');
    setResult(undefined);
    try {
      // 확대 비율과 관계없이 미리보기의 원본 한 장만 전송, 다시 캡처하지 않음.
      const png = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('PNG 변환 실패');
      const bytes = await png.arrayBuffer();
      if (controller.signal.aborted) return;
      const response = await bridge.analyze(bytes, question, mode, captureId);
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

  async function clickOnce() {
    const bridge = window.windowCapture;
    if (!bridge || !proposal || !click || !('id' in click) || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending('click');
    // 실행 여부와 관계없이 이 제안은 다시 사용할 수 없다.
    setResult({ actions: proposal.actions });
    try {
      const message = await bridge.clickOnce(click.id);
      if (!controller.signal.aborted) setClickStatus(message);
    } catch {
      if (!controller.signal.aborted)
        setClickStatus('클릭 결과를 확인할 수 없어요. 화면을 확인해 주세요.');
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
            if (click && 'id' in click) cancel();
            setQuestion(event.target.value);
            setClickStatus('');
            setResult(undefined);
          }}
        />
        {pending === 'click' ? (
          <Button variant='outline' onClick={() => window.windowCapture?.cancelAnalysis()}>
            <Square className='size-3 fill-current' /> 중지 (Esc)
          </Button>
        ) : pending === 'analysis' ? (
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
        {pending === 'analysis' && (
          <p className='mb-2 flex items-center gap-2 text-[13px] text-primary'>
            <LoaderCircle className='size-4 animate-spin' /> OpenAI에 전송하고 분석하는 중이에요.
          </p>
        )}
        {result && 'answer' in result && (
          <div className='entries mb-2 max-h-[22vh] space-y-1.5 rounded-lg bg-primary/5 px-3'>
            <h3 className='font-semibold text-primary'>분석 결과</h3>
            <p className='wrap-anywhere whitespace-pre-wrap text-foreground'>{result.answer}</p>
          </div>
        )}
        {proposal && <ActionList actions={proposal.actions} />}
        {click && 'id' in click && (
          <div className='mb-2 flex items-center gap-2'>
            <span className='min-w-0 flex-1 truncate text-[13px]' title={click.title}>
              대상 창 · {click.title}
            </span>
            <Button size='sm' onClick={clickOnce}>
              1번 위치 왼쪽 클릭
            </Button>
          </div>
        )}
        {click && 'reason' in click && <p className='mb-2 text-[13px]'>{click.reason}</p>}
        {pending === 'click' && (
          <p className='mb-2 text-[13px] text-primary'>
            0.8초 뒤에 한 번 클릭해요. Esc를 누르거나 다른 창으로 전환하면 중지해요.
          </p>
        )}
        {clickStatus && <p className='mb-2 text-[13px]'>{clickStatus}</p>}
        {result && 'error' in result && (
          <p className='mb-2 text-[13px] text-destructive'>{result.error}</p>
        )}
        <p className='text-xs leading-relaxed text-muted-foreground'>
          OpenAI에 이 이미지와 입력 내용을 보내요. 동작 제안은 최대 2회 과금될 수 있어요. 클릭
          버튼을 누르면 마우스가 이동해 한 번 클릭해요.
        </p>
      </div>
    </section>
  );
}
