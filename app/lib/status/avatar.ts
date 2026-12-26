import type { Task } from '../../../src/task/types';
import type { Mouth } from '../vrm/lipSync';
import { defaultExpression, type Expression } from './expression.ts';

export const poseOptions = [
  { name: 'thinking', label: '고민하기' },
  { name: 'focus', label: '집중하기' },
  { name: 'pointing', label: '가리키기' },
] as const;

export type FaceState = {
  expression: Expression;
  speaking: boolean;
  mouth?: Mouth;
};

export type PoseState = FaceState & {
  pose: 'idle' | (typeof poseOptions)[number]['name'];
  // Viewer 기준 좌상단 (0, 0), 우하단 (1, 1). 생략하면 마우스를 가리킴
  target?: { x: number; y: number };
};

export const initialPose: PoseState = {
  pose: 'idle',
  expression: defaultExpression,
  speaking: false,
};

// 새 요청을 분석하는 동안에도 이미 실행 중인 작업의 타이핑을 유지
export function getTaskPose(tasks: readonly Task[]): PoseState['pose'] {
  if (tasks.some((task) => task.status === 'running' && task.executor === 'codex')) return 'focus';
  const thinking = tasks.some(
    (task) =>
      task.status === 'pending' ||
      task.status === 'analyzing' ||
      (task.status === 'running' && (task.executor === 'llm' || task.executor === 'computerUse')),
  );
  if (thinking) return 'thinking';
  return 'idle';
}
