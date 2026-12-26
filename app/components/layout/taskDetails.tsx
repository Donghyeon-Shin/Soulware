import { useLayoutEffect, useRef } from 'react';
import { Bot, FileText, UserRound, X } from 'lucide-react';
import { Button } from '~/components/ui/button';
import LlmAnswer from './llmAnswer';
import type { TaskPreview } from '~/hooks/useLiveSession';
import { executorLabels, intentLabels, taskStatusLabels } from '~/lib/status/taskLabels';

type TaskDetailsProps = {
  task: TaskPreview;
  onClose: () => void;
};

export default function TaskDetails({ task, onClose }: TaskDetailsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { originalRequest, recentConversation, analysis, changedBy } = task;
  const executor = task.status !== 'analyzed' && task.selectedExecutor;

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      closedby='any'
      onClose={onClose}
      aria-labelledby='task-title'
      className='m-auto w-[calc(100%-3rem)] max-w-md overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl backdrop:bg-black/65'
    >
      <div className='flex max-h-[80vh] flex-col'>
        <header className='flex items-center gap-2.5 border-b border-border py-3 pr-3 pl-5'>
          <FileText className='text-primary' />
          <h2 id='task-title' className='text-base font-semibold'>
            {task.title}
          </h2>
          <span className='rounded-md bg-secondary px-2 py-0.5 font-mono text-xs text-muted-foreground'>
            {taskStatusLabels[task.status]}
          </span>
          <span className='ml-auto text-xs text-muted-foreground'>{task.elapsed}</span>
          <Button
            variant='ghost'
            size='icon-sm'
            aria-label='작업 상세 닫기'
            onClick={() => dialog.current?.close()}
          >
            <X />
          </Button>
        </header>
        <div className='entries space-y-5 px-5 py-5'>
          <section>
            <h3 className='mb-2 font-semibold text-primary'>요청 원문</h3>
            <p className='rounded-lg bg-primary/8 px-3.5 py-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground'>
              {originalRequest ?? '연결된 사용자 자막이 없어요.'}
            </p>
          </section>
          <section className='space-y-2 wrap-anywhere'>
            <h3 className='flex flex-wrap items-center gap-2 font-semibold text-foreground'>
              {executor ? 'GPT 분석' : 'Task Manager'}
              {analysis && (
                <span className='rounded-md bg-primary/10 px-2 py-0.5 text-xs text-primary'>
                  {intentLabels[analysis.intent]}
                  {analysis.targetTaskNumber && ` · 위임 #${analysis.targetTaskNumber}`}
                </span>
              )}
              {task.selectedExecutor && (
                <span className='rounded-md bg-secondary px-2 py-0.5 text-xs'>
                  {executorLabels[task.selectedExecutor]} 선택
                </span>
              )}
            </h3>
            {task.status === 'analyzing' && <p>요청과 이전 작업을 확인하고 있어요.</p>}
            {task.status === 'cancelled' && !changedBy && !executor && (
              <p>라이브가 종료되어 분석을 중단했어요.</p>
            )}
            {changedBy && (
              <p className='text-primary'>
                위임 #{changedBy.number}에서{' '}
                {changedBy.intent === 'cancel' ? '취소했어요.' : '이 요청을 대체했어요.'}
              </p>
            )}
            {task.status === 'clarifying' && !originalRequest && (
              <p>요청 원문이 없어 분석을 건너뛰었어요.</p>
            )}
            {!executor && task.error && (
              <div className='space-y-1'>
                <p className='text-destructive'>{task.error}</p>
                <p className='text-muted-foreground'>
                  요청 분석에서 중단되어 실행 도구는 호출하지 않았어요.
                </p>
              </div>
            )}
            {analysis?.answerTo && (
              <p className='text-primary'>
                위임 #{analysis.answerTo}의 확인 질문에 대한 답변이에요.
              </p>
            )}
            {analysis && <p>{analysis.summary}</p>}
            {analysis?.intent === 'followUp' && task.status === 'analyzed' && (
              <p className='text-primary'>후속 작업으로 분류했어요. 아직 실행하지 않았어요.</p>
            )}
            {!executor && task.question && <p className='text-primary'>{task.question}</p>}
            {!executor && task.result && <p className='text-primary'>{task.result}</p>}
            {task.capabilityAnswer && (
              <p className='text-muted-foreground'>
                가능 여부만 답변했어요. 이 요청으로 시작한 작업은 없어요.
              </p>
            )}
          </section>
          {executor && (
            <section className='space-y-2 wrap-anywhere'>
              <h3 className='font-semibold text-primary'>{executorLabels[executor]} 작업</h3>
              {task.screenProgress && (
                <p className='text-xs text-muted-foreground'>
                  화면 판단 · {task.screenProgress.model}
                  {task.screenProgress.inputs > 0 && ` · ${task.screenProgress.inputs}단계 입력`}
                </p>
              )}
              {task.windowStatus && <p className='text-primary'>{task.windowStatus}</p>}
              {task.status === 'queued' && <p>대기열에 있어요. 자리가 나면 순서대로 시작해요.</p>}
              {task.status === 'running' && <p>실행 중이에요.</p>}
              {task.status === 'awaitingApproval' && (
                <p>승인창에서 내용을 확인하고 Enter로 허용하거나 Esc로 취소할 수 있어요.</p>
              )}
              {task.status === 'cancelled' && <p>작업이 취소됐어요.</p>}
              {task.error && <p className='text-destructive'>{task.error}</p>}
              {task.result &&
                (executor === 'llm' ? (
                  <LlmAnswer result={task.result} sources={task.sources} />
                ) : (
                  <p className='whitespace-pre-wrap text-foreground'>{task.result}</p>
                ))}
              {task.question && <p className='text-primary'>{task.question}</p>}
            </section>
          )}
          <section>
            <h3 className='mb-2 font-semibold text-foreground'>
              이전 대화{' '}
              <span className='ml-1 text-muted-foreground'>{recentConversation.length}개</span>
            </h3>
            {!recentConversation.length && (
              <p className='text-muted-foreground'>이전 대화가 없어요.</p>
            )}
            <ol className='space-y-2'>
              {recentConversation.map(({ speaker, text }, index) => (
                <li key={index} className='grid grid-cols-[2.5rem_1fr] gap-2'>
                  <span
                    className='flex h-lh items-center gap-1 font-medium text-foreground data-[speaker=AI]:text-primary'
                    data-speaker={speaker}
                  >
                    {speaker === 'AI' ? <Bot /> : <UserRound />}
                    {speaker}:
                  </span>
                  <span className='wrap-anywhere whitespace-pre-wrap'>{text}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </dialog>
  );
}
