import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import OpenAI from 'openai';
import { createVoiceInstructions, expressionTriggers, speechEagerness, voice } from './voice';

function readApiKey() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (key || app.isPackaged) return key;

  // 개발용 .env는 메인에서만 읽고 process.env에 복사하지 않음.
  const path = join(app.getAppPath(), '.env');
  if (!existsSync(path)) return;

  try {
    return parseEnv(readFileSync(path, 'utf8')).OPENAI_API_KEY?.trim();
  } catch {
    console.warn('[OpenAI] .env 파일을 읽을 수 없습니다.');
  }
}

const apiKey = readApiKey();
export const openai = apiKey ? new OpenAI({ apiKey }) : null;

export type LiveAnswer = { sdp: string } | { error: string };

// GPT-Live 세션 생성.
export async function createLiveSession(sdp: string, signal: AbortSignal): Promise<LiveAnswer> {
  if (!openai) {
    const target = app.isPackaged ? '환경 변수' : '.env';
    return { error: `${target}에 OPENAI_API_KEY를 설정하고 앱을 다시 실행해 주세요.` };
  }

  try {
    const result = await openai.live.create(
      {
        session: {
          model: 'gpt-live-1.2',
          audio: { output: { voice } },
          speech_eagerness: speechEagerness,
          instructions: createVoiceInstructions(),
          triggers: expressionTriggers, // 표정 트리거 설정
          store: false,
        },
        transport: { type: 'webrtc', sdp },
      },
      { signal, timeout: 15_000, maxRetries: 0 },
    );
    return { sdp: result.transport.sdp };
  } catch (error) {
    // OpenAI API 오류 처리.
    if (error instanceof OpenAI.APIError) {
      if (error.status === 401) return { error: 'OpenAI API 키를 확인해 주세요.' };
      if (error.status === 403) return { error: 'GPT-Live 사용 권한을 확인해 주세요.' };
      if (error.status === 429) return { error: 'OpenAI API 사용 한도를 확인해 주세요.' };
    }
    return { error: 'GPT-Live 세션을 만들지 못했어요.' };
  }
}
