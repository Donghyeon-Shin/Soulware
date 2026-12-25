import type { Mouth } from '../vrm/lipSync';
import { defaultExpression, type Expression } from './expression';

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
