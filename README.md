# Soulware

> Giving your desktop a soul.

Soulware는 Windows 바탕화면에서 한국어로 대화하고 PC 작업을 돕는 3D AI 비서입니다. 투명 창의 VRM 아바타가 목소리에 맞춰 입을 움직이고, 요청을 생각하거나 작업할 때 표정과 자세를 바꿉니다.

음성 패널에서 **라이브**를 선택한 뒤 **Ctrl + Alt + Backspace**로 대화를 시작하고 “다운로드 폴더에 PDF가 몇 개야?”라고 물어보세요. 결과를 들은 뒤 “그중 가장 최근 파일 이름은?”처럼 앞선 작업을 이어갈 수 있습니다. 이벤트 로그에서 요청 원문, 선택한 도구, 진행 상태와 결과를 확인할 수 있습니다.

## 시작하기

Windows에서 Node.js 22.12 이상과 npm을 사용합니다. 아바타만 확인할 때는 API 키나 Codex 로그인이 필요하지 않습니다.

### 1. 의존성과 아바타 준비

프로젝트 루트에서 실행하세요.

```powershell
npm ci
New-Item -ItemType Directory -Force -Path .\model\vrm
```

사용 권한이 있는 VRM 모델을 `model/vrm/MANUKA.vrm`에 놓으세요. 모델 파일은 저장소에 포함되지 않습니다. 현재 카메라, 표정과 손동작은 해당 모델에 맞춰져 있어 다른 모델을 사용하면 조정이 필요할 수 있습니다.

```powershell
npm run dev:vrm:preview
```

미리보기에서 표정과 자세를 확인한 뒤 창을 닫으세요.

### 2. 음성과 작업 도구 설정

루트에 `.env`가 없다면 예시 파일을 복사합니다.

```powershell
Copy-Item -LiteralPath .\.env.example -Destination .\.env -NoClobber
```

- **음성 및 화면 분석**을 사용하려면 `.env`에 `OPENAI_API_KEY`를 설정하고 마이크 접근을 허용하세요. 같은 이름의 시스템 환경 변수가 우선합니다. 키를 변경하면 앱을 다시 시작하세요.
- **파일 작업과 앱 실행**에는 ChatGPT 계정으로 로그인된 Codex가 필요합니다. Soulware는 PATH의 `codex`를 먼저 찾고, 없으면 Windows용 Codex 앱의 내장 CLI를 찾습니다. 연결에는 `codex app-server`를 사용합니다.

### 3. 실행과 조작

```powershell
npm run dev
```

처음에는 화면 왼쪽 아래에 아바타만 나타납니다. 아바타 위에 마우스를 올리고 **패널**을 누르세요. 기본값인 **데모**에서는 음성 연결 없이 화면을 살펴볼 수 있습니다. 마이크로 대화하려면 **라이브**를 선택하세요.

| 조작 | 동작 |
| --- | --- |
| 이동 아이콘 드래그 | 아바타 위치 변경 |
| − / + / 크기 표시 클릭 | 10%씩 축소·확대하거나 기본 크기로 복원 |
| 패널 버튼 | 음성 패널 열기·숨기기 |
| Ctrl + Alt + Backspace | 선택한 모드의 시작·취소·종료 버튼 실행 |
| 승인 창에서 Tab / Enter | 버튼 선택 및 실행 |
| Esc | 승인 취소 또는 진행 중인 화면 조작 중지 |

## 요청이 처리되는 방식

GPT-Live가 대화를 담당하고, 작업이 필요하면 [Task Manager](src/task/analyze.ts)가 요청과 최근 대화를 해석합니다. [오케스트레이터](src/task/orchestrator.ts)는 선택한 도구를 실행하고 결과를 음성으로 돌려줍니다.

| 요청 예시 | 처리 방식 |
| --- | --- |
| “이 프로젝트에서 테스트가 실패하는 이유를 찾아줘.” | Codex가 로컬 파일과 코드를 확인합니다. |
| “이 주제의 최근 소식을 출처와 함께 요약해 줘.” | LLM이 웹을 검색하고 이벤트 로그에 출처를 표시합니다. |
| “이 앱을 열고 설정 화면을 찾아줘.” | 앱 창을 찾거나 실행한 후 Computer Use가 화면을 확인하며 조작합니다. |
| “아니, 방금 말한 폴더 말고 다른 폴더야.” | 이전 작업과 연결해 정정한 조건을 반영하고, 불분명한 부분은 다시 묻습니다. |

앱의 표시 이름과 실행 파일명이 다르면 Windows 시작 메뉴 정보를 대조합니다. 필요하면 Codex로 실행 중인 앱과 설치 정보를 조회합니다. 후보를 확정하기 어려우면 사용자에게 앱 이름을 확인합니다.

## 승인과 화면 전송

> **화면 작업을 요청하면 대상 모니터 전체가 OpenAI로 전송될 수 있습니다.** 대상 앱 이외의 창과 알림도 포함될 수 있으니 민감한 정보는 미리 가려 주세요.

- 읽기 목적의 화면 탐색은 자동으로 진행될 수 있습니다. 같은 창에서 순서가 분명한 입력은 묶어서 실행하고, 새 화면으로 결과를 확인합니다. 화면 배치나 포커스가 바뀌면 조작이 중단될 수 있습니다.
- **항상 허용**은 기본적으로 꺼져 있습니다. 켜면 앱을 종료할 때까지 Codex 명령·파일 변경·추가 권한과 Computer Use 입력을 승인 창 없이 허용할 수 있습니다. 중지해도 이미 실행한 동작은 되돌아가지 않습니다.
- 실시간 음성, 표정 판단, 요청 분석, 웹 검색, 화면 분석과 재확인에는 API 비용이 발생할 수 있습니다. Codex는 별도 로그인 계정의 사용량을 사용합니다.

## 개발

Electron과 TypeScript로 Windows 앱을 구성하고, React와 Tailwind CSS로 패널을 구현했습니다. 3D 렌더링에는 Three.js와 `@pixiv/three-vrm`, Windows 창과 입력 제어에는 Koffi를 사용합니다. 버전과 전체 의존성은 [package.json](package.json)과 [package-lock.json](package-lock.json)에서 확인할 수 있습니다.

| 명령 | 용도 |
| --- | --- |
| `npm run dev:vrm` | 음성 패널 없이 투명 아바타 창 실행 |
| `npm run check` | TypeScript 타입 검사 |
| `npm run build` / `npm start` | 빌드 후 로컬 미리보기 실행 |
| `npm run test:task` | 작업 분석, 앱 조회와 실행, 웹 검색 테스트 |
| `npm run test:capture` | 화면 판단, 입력, 결과 확인 테스트 |
| `npm run test:voice` / `npm run test:vrm` | 표정·음성 반응과 아바타 창 크기 테스트 |
| `npm run test:codex:connection` | 모의 Codex 연결과 승인 테스트 |
| `npm run test:codex` | 실제 Codex 연결 테스트. 계정 사용량이 발생할 수 있습니다. |
