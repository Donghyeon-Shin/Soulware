import type { ComputerAction } from 'openai/resources/responses/responses';
import type { ScreenFrame } from '../../../src/computerUse/capture';
import type { InputOffer } from '../../../src/computerUse/click';

export type ScreenApproval = {
  kind: 'computerUse';
  taskNumber: number;
  reason: string;
  frame: ScreenFrame;
  actions: ComputerAction[];
  input: Exclude<InputOffer, { reason: string }>;
};

export type ScreenDecision =
  | 'cancel'
  | 'decline'
  | { kind: 'pointer' | 'keyboard'; windowIndex?: number };
