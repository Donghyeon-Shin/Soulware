import { useEffect, useRef, useState, type RefObject } from 'react';
import { LoaderCircle, MousePointerClick, ScanText, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { ActionList } from './screenActions';
import type { ScreenAnalysis, ScreenMode } from '../../../src/computerUse/analyze';

// 미리보기와 함께 닫힘
// Computer Use 시연용 화면 분석 패널
export default function ScreenAnalysisPanel({
  canvas,
  result,
  setResult,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  result?: ScreenAnalysis;
  setResult: (result: ScreenAnalysis | undefined) => void;
}) {
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  function cancel() {
    request.current?.abort();
    request.current = null;
  }

  useEffect(() => cancel, []);

  async function analyze(mode: ScreenMode) {
    const image = canvas.current;
    const bridge = window.windowCapture;
    if (!image || !bridge || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setResult(undefined);
    try {
      // 확대 비율과 관계없이 미리보기의 원본 한 장만 전송, 다시 캡처하지 않음.
      const png = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('PNG 변환 실패');
      const bytes = await png.arrayBuffer();
      if (controller.signal.aborted) return;
      controller.signal.addEventListener('abort', () => bridge.cancelAnalysis(), { once: true });
      const response = await bridge.analyze(bytes, question, mode);
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted)
        setResult({ error: '분석을 요청하지 못했어요. 다시 시도해 주세요.' });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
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
          disabled={pending}
          onChange={(event) => {
            setQuestion(event.target.value);
            setResult(undefined);
          }}
        />
        {pending ? (
          <Button
            variant='outline'
            onClick={() => {
              cancel();
              setPending(false);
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
        {pending && (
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
        {result && 'actions' in result && <ActionList actions={result.actions} />}
        {result && 'error' in result && (
          <p className='mb-2 text-[13px] text-destructive'>{result.error}</p>
        )}
        <p className='text-xs leading-relaxed text-muted-foreground'>
          OpenAI에 이 이미지와 입력 내용을 보내요. 동작 제안은 같은 이미지로 최대 2회 과금될 수
          있어요. 실제 조작은 하지 않아요.
        </p>
      </div>
    </section>
  );
}
