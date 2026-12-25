import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import OpenAI from 'openai';

function readApiKey() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (key || app.isPackaged) return key;

  // 개발용 .env는 메인에서만 읽고 process.env에 복사하지 않는다.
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
