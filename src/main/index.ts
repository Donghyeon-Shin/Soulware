import {
  app,
  BrowserWindow,
  globalShortcut,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getTaskPose } from '../../app/lib/status/avatar';
import { taskActivity } from '../../app/lib/status/taskLabels';
import { defaultExpression, isExpression } from '../../app/lib/status/expression';
import { isTaskContext } from '../../app/lib/transcript';
import { isAlwaysAllowed, setAlwaysAllow } from '../approval/settings';
import { checkCodexLogin } from '../codex';
import { askInWindow } from '../codex/approval';
import { setupScreenAnalysis } from '../computerUse/analyze';
import { askScreenInWindow } from '../computerUse/approval';
import { setupWindowCapture } from '../computerUse/capture';
import { setupInput } from '../computerUse/click';
import { createInputEffect } from '../computerUse/effect';
import { prepareApp } from '../computerUse/prepareApp';
import { createTaskManager, managerReport } from '../task';
import { analyzeTask } from '../task/analyze';
import { createAppLauncher } from '../task/appLauncher';
import { createAppCandidateLookup, createAppLookup, lookupStartApp } from '../task/appLookup';
import { tryCodexSlot } from '../task/codex';
import { setupComputerUse } from '../task/computerUse';
import { startOrchestrator } from '../task/orchestrator';
import { createScreenPlanner } from '../task/screenPlanner';
import { resolveWorkingDirectory } from '../task/workingDirectory';
import { createVrmWindow } from '../vrm';
import { createLiveSession, openai } from './openai';

// Electron 애플리케이션 초기화
app.whenReady().then(() => {
  console.info(openai ? '[OpenAI] 클라이언트 초기화 완료' : '[OpenAI] OPENAI_API_KEY 미설정');

  const win = new BrowserWindow({
    width: 510,
    height: 734,
    minWidth: 420,
    minHeight: 610,
    title: 'Soulware',
    show: false, // 처음에는 아바타만 표시하고, 조작바에서 음성 패널 열기
    frame: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });

  const { ipc, session } = win.webContents;
  // 라이브가 종료돼도 로그에 남은 검색 출처는 기본 브라우저에서 열 수 있음
  const sourceUrls = new Set<string>();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sourceUrls.has(url) && /^https?:\/\//i.test(url)) {
      void shell.openExternal(url).catch(() => console.warn('검색 출처를 열지 못했어요.'));
    }
    return { action: 'deny' };
  });
  win.webContents.on('did-start-loading', () => sourceUrls.clear());
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  ipc.on('window:minimize', () => win.minimize());
  ipc.on('window:close', () => win.close());

  // 버튼 조작 Command (Ctrl + Alt + Backspace)
  const voiceShortcut = 'Ctrl+Alt+Backspace';
  const registered = globalShortcut.register(voiceShortcut, () => {
    win.webContents.send('voice:toggle');
  });
  if (registered) {
    win.once('closed', () => globalShortcut.unregister(voiceShortcut));
  } else {
    console.warn(
      `[단축키] ${voiceShortcut} 등록에 실패했어요. 다른 앱에서 사용 중인지 확인해 주세요.`,
    );
  }

  const devURL = process.env.ELECTRON_RENDERER_URL;
  const pageURL =
    !app.isPackaged && devURL
      ? new URL(devURL).href
      : pathToFileURL(join(__dirname, '../renderer/index.html')).href;

  function isAppFrame(event: IpcMainEvent | IpcMainInvokeEvent) {
    return (
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.url === pageURL
    );
  }

  ipc.handle('approval:get-always-allow', (event) => isAppFrame(event) && isAlwaysAllowed());
  ipc.handle('approval:set-always-allow', (event, enabled: unknown) => {
    if (!isAppFrame(event) || !win.isFocused() || !win.isVisible() || typeof enabled !== 'boolean')
      throw new Error('음성 패널에서 직접 설정해 주세요.');
    return setAlwaysAllow(enabled);
  });

  ipc.on('task:clear-sources', (event) => {
    if (isAppFrame(event)) sourceUrls.clear();
  });

  // 같은 창에서 동시에 여러 App Server를 띄우지 않음
  let codexCheck: AbortController | undefined;
  ipc.handle('codex:check-login', async (event) => {
    if (!isAppFrame(event) || codexCheck) return 'failed';
    codexCheck = new AbortController();
    try {
      return await checkCodexLogin(app.getVersion(), codexCheck.signal);
    } finally {
      codexCheck = undefined;
    }
  });
  win.webContents.on('did-start-loading', () => codexCheck?.abort());
  win.webContents.on('render-process-gone', () => codexCheck?.abort());
  win.once('closed', () => codexCheck?.abort());

  // 수동 미리보기와 음성 위임이 서로의 캡처 및 입력 제안을 덮어쓰지 않게 한다.
  const devMode = !app.isPackaged && !!devURL;
  function isPreviewFrame(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return devMode && isAppFrame(event) && !computerUse.busy();
  }
  const effect = createInputEffect(win, pageURL, (point) => avatar.setPointingTarget(point));
  const capture = setupWindowCapture(win, pageURL, isPreviewFrame, (id, display, task) => {
    inputs.captured(id, display, task);
    if (display) effect.prepare();
  });
  const inputs = setupInput(win, isAppFrame, capture.recapture, effect.start, isPreviewFrame);
  const previewAnalysis = devMode && setupScreenAnalysis(win, openai, isPreviewFrame, inputs);
  const prepareLaunch = createAppLauncher(app.getVersion());
  const prepareLookup = createAppLookup(app.getVersion());
  const lookupWithCodex = createAppCandidateLookup(app.getVersion());
  const computerUse = setupComputerUse(
    createScreenPlanner(openai),
    capture,
    inputs,
    askScreenInWindow,
    () => effect.previewing() || (previewAnalysis && previewAnalysis.busy()),
  );
  if (devMode) {
    ipc.handle('computer-use:preview', (event, play: unknown) => {
      if (!isAppFrame(event) || !win.isVisible() || win.isMinimized() || typeof play !== 'boolean')
        return 'stopped';
      if (play && computerUse.busy()) return 'busy';
      return effect.previewEffect(play);
    });

    // Codex 승인 미리보기에는 고정된 예시만 표시하고, 서버에 명령을 보내지 않음.
    let preview: AbortController | undefined;
    ipc.handle('codex:preview-approval', async (event) => {
      if (!isAppFrame(event) || preview) return 'cancel';
      preview = new AbortController();
      try {
        return await askInWindow(
          {
            preview: true,
            kind: 'command',
            reason: '선택한 폴더에 PDF 파일이 몇 개 있는지 확인하려고 해요.',
            cwd: 'D:\\Demo\\자료',
            details: '(Get-ChildItem -File -Filter *.pdf).Count',
          },
          preview.signal,
        );
      } finally {
        preview = undefined;
      }
    });
    win.webContents.on('did-start-loading', () => preview?.abort());
    win.webContents.on('render-process-gone', () => preview?.abort());
    win.once('closed', () => preview?.abort());
  }

  let pendingSession: AbortController | undefined;
  let taskManager: ReturnType<typeof createTaskManager> | undefined;
  let taskController = new AbortController();
  let taskUpdate: NodeJS.Immediate | undefined;

  // 연달아 바뀌는 상태는 마지막 목록 하나로 표시와 자세를 함께 갱신한다.
  function scheduleTaskUpdate() {
    taskUpdate ??= setImmediate(() => {
      taskUpdate = undefined;
      const tasks = taskManager?.list() ?? [];
      if (!win.isDestroyed()) win.webContents.send('task:activity', taskActivity(tasks));
      if (!avatar.isDestroyed()) avatar.webContents.send('vrm:pose', getTaskPose(tasks));
    });
  }

  ipc.handle('live:connect', async (event, sdp: unknown) => {
    if (
      !isAppFrame(event) ||
      typeof sdp !== 'string' ||
      !sdp.startsWith('v=0') ||
      sdp.length > 65_536
    ) {
      return { error: '잘못된 음성 연결 요청이에요.' };
    }
    if (pendingSession) return { error: '이미 연결 중이에요.' };
    if (taskManager) return { error: '이미 연결된 라이브 세션이 있어요.' };

    pendingSession = new AbortController();
    try {
      const answer = await createLiveSession(sdp, pendingSession.signal);
      if ('sdp' in answer && !pendingSession.signal.aborted) {
        taskManager = createTaskManager(scheduleTaskUpdate);
      }
      return answer;
    } finally {
      pendingSession = undefined;
    }
  });

  // 라이브 세션별로 위임을 등록
  ipc.handle('task:register', (event, delegationId: unknown, context: unknown) => {
    if (!isAppFrame(event) || !taskManager || !isTaskContext(context)) return;
    if (typeof delegationId !== 'string' || delegationId.length > 512 || !delegationId.trim()) {
      return;
    }

    // 작업 생성
    const task = taskManager.create(
      delegationId,
      context.originalRequest,
      context.recentConversation, // 최근 대화 내역
      context.lastResultId,
    );
    const result = { id: task.id, number: task.number, status: task.status };
    // 개발 모드에서만 실제로 등록된 원문과 대화를 확인할 수 있음
    if (!app.isPackaged && devURL) {
      const { originalRequest, recentConversation } = task;
      return { ...result, debugContext: { originalRequest, recentConversation } };
    }
    return result;
  });

  // 마지막 확인 질문은 답변을 해석할 단서로만 사용
  ipc.handle('task:analyze', async (event, id: unknown, lastQuestionId: unknown) => {
    if (!isAppFrame(event) || !openai || !taskManager || typeof id !== 'string') return;
    if (lastQuestionId !== undefined && typeof lastQuestionId !== 'string') return;
    const manager = taskManager;
    const { signal } = taskController;
    const task = await analyzeTask(
      openai,
      manager,
      id,
      signal,
      lastQuestionId,
      async (names, lookupSignal) =>
        (await lookupStartApp(names, lookupSignal)) ??
        tryCodexSlot(() => lookupWithCodex(names, lookupSignal)),
    );
    if (!task) {
      const previous = manager.get(id);
      if (manager !== taskManager && previous && !previous.changedBy) {
        return [{ id, number: previous.number, status: 'cancelled' }];
      }
      return []; // 다른 위임이 중단한 분석은 그 위임의 응답에서 이미 갱신
    }

    if (manager !== taskManager || signal.aborted || manager.get(id) !== task) return [];

    // Orchestrator에서 실행
    const execution = startOrchestrator(manager, task, {
      openai,
      computerUse,
      prepareApp,
      prepareLaunch,
      prepareLookup,
      version: app.getVersion(),
      resolveCwd: (requested, previous) =>
        resolveWorkingDirectory(requested, previous, (folder) => app.getPath(folder)),
      signal,
      onUpdate(report) {
        if (win.isDestroyed() || !isAppFrame(event)) return;
        for (const source of report.sources ?? []) sourceUrls.add(source.url);
        win.webContents.send('task:update', report);
      },
    });

    // 이번 위임과 이 위임이 바꾼 기존 작업을 함께 갱신
    const changed = manager.list().filter((item) => item.changedBy?.number === task.number);
    return [execution?.task ?? task, ...changed].map((item) => {
      const { analysis, result, error } = item;
      const state = item === execution?.task ? execution.report : managerReport(item);
      // 분석 원문은 개발 모드에만 전달
      if (!app.isPackaged && devURL) return { ...state, analysis, result, error };
      return state;
    });
  });

  function disconnectLive() {
    pendingSession?.abort();
    taskController.abort();
    taskController = new AbortController();
    taskManager = undefined;
    scheduleTaskUpdate();
  }

  ipc.on('live:disconnect', (event) => {
    if (isAppFrame(event)) disconnectLive();
  });
  win.webContents.on('did-start-loading', disconnectLive);
  win.webContents.on('render-process-gone', disconnectLive);

  // 개발 패널에서 선택한 화면의 영상 한 번과 기존 마이크 권한만 허용
  session.setPermissionCheckHandler(
    (sender, permission, _origin, details) =>
      sender === win.webContents &&
      details.isMainFrame &&
      details.requestingUrl === pageURL &&
      ((permission === 'media' && details.mediaType === 'audio') ||
        (permission === 'display-capture' && capture.ready())),
  );
  session.setPermissionRequestHandler((sender, permission, allow, details) => {
    allow(
      sender === win.webContents &&
        details.isMainFrame &&
        details.requestingUrl === pageURL &&
        'mediaTypes' in details &&
        details.mediaTypes?.length === 1 &&
        ((permission === 'media' && details.mediaTypes[0] === 'audio') ||
          (permission === 'display-capture' &&
            details.mediaTypes[0] === 'video' &&
            capture.ready())),
    );
  });

  win.loadURL(pageURL);

  // 패널을 최소화해도 아바타는 유지하고, 패널을 닫을 때 함께 종료
  const avatar = createVrmWindow('desktop', win);
  avatar.webContents.on('did-finish-load', scheduleTaskUpdate);
  win.once('closed', () => {
    disconnectLive();
    if (!avatar.isDestroyed()) avatar.close();
  });

  // 표정 초기화
  function resetFace() {
    win.webContents.backgroundThrottling = true;
    if (avatar.isDestroyed()) return;
    avatar.webContents.send('vrm:mouth', null);
    avatar.webContents.send('vrm:expression', defaultExpression);
  }
  win.webContents.on('did-start-loading', resetFace);
  win.webContents.on('render-process-gone', resetFace);
  ipc.on('live:expression', (event, expression) => {
    if (!isAppFrame(event) || !isExpression(expression) || avatar.isDestroyed()) return;
    avatar.webContents.send('vrm:expression', expression);
  });
  ipc.on('live:mouth', (event, mouth) => {
    if (!isAppFrame(event)) return;
    if (mouth === null) return resetFace();
    const { vowel, volume } = mouth ?? {};
    if (!['aa', 'ih', 'ou', 'ee', 'oh'].includes(vowel)) return;
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) return;

    // 최소화 중에도 음성 재생과 입 모양 분석 주기를 유지
    if (win.webContents.backgroundThrottling) win.webContents.backgroundThrottling = false;
    if (!avatar.isDestroyed()) avatar.webContents.send('vrm:mouth', { vowel, volume });
  });
});

app.on('window-all-closed', () => app.quit());
