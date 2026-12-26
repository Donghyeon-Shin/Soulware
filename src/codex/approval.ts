import type { ApprovalDecision, CodexApproval } from '../../app/lib/status/codex';

export type AskForApproval = (
  request: CodexApproval,
  signal: AbortSignal,
) => Promise<ApprovalDecision>;

// CLI 테스트에서는 Electron을 불러오지 않음.
export async function askInWindow(
  request: CodexApproval,
  signal: AbortSignal,
): Promise<ApprovalDecision> {
  const { showApproval } = await import('../approval/window.ts');
  return showApproval(request, signal, { width: 452, maxHeight: 540 }, (value) =>
    value === 'accept' ? 'accept' : undefined,
  );
}

type Change = {
  path: string;
  kind: { type: 'add' | 'delete' | 'update'; move_path?: string };
  diff: string;
};

export type ApprovalItem = {
  type: 'commandExecution' | 'fileChange';
  command?: string;
  cwd?: string;
  changes?: Change[];
};

type ApprovalParams = {
  reason?: string;
  command?: string;
  cwd?: string;
  kind?: string;
  networkApprovalContext?: { host: string; protocol: string };
  availableDecisions?: unknown[];
  grantRoot?: string;
  permissions?: {
    network?: { enabled: boolean };
    fileSystem?: {
      read?: string[];
      write?: string[];
      entries?: { access: 'read' | 'write' | 'deny'; path: { type: string; path?: string } }[];
    };
  };
};

// 명령과 파일 변경은 한 번만 결정. 추가 권한은 표시한 범위를 이번 턴에만 부여.
export function approvalResult(
  kind: CodexApproval['kind'],
  params: ApprovalParams,
  decision: ApprovalDecision,
) {
  if (kind !== 'permissions') return { decision };
  if (decision !== 'accept' || !params.permissions) return { permissions: {}, scope: 'turn' };
  const { network, fileSystem } = params.permissions;
  const permissions = {
    network: network?.enabled === true ? { enabled: true } : undefined,
    fileSystem: fileSystem
      ? {
          read: fileSystem.read,
          write: fileSystem.write,
          entries: fileSystem.entries,
        }
      : undefined,
  };
  return { permissions, scope: 'turn' };
}

// 실제 실행 내용은 서버가 보낸 명령과 변경 목록에서만 가져옴.
export function readApproval(
  method: string,
  params: ApprovalParams,
  item?: ApprovalItem,
): CodexApproval | undefined {
  const reason = typeof params.reason === 'string' ? params.reason : undefined;
  if (method === 'item/commandExecution/requestApproval') {
    const choices = params.availableDecisions;
    // 샌드박스 밖의 명령은 거절 대신 턴 취소만 제공하기도 함.
    const cancelOnDecline = choices && !choices.includes('decline');
    if (
      choices &&
      (!choices.includes('accept') || (cancelOnDecline && !choices.includes('cancel')))
    )
      return;
    const rejection = cancelOnDecline ? { cancelOnDecline: true } : {};
    const network = params.networkApprovalContext;
    if (network) {
      if (!network.host || !network.protocol) return;
      return {
        kind: 'network',
        reason,
        details: `${network.protocol}://${network.host}`,
        ...rejection,
      };
    }
    if (params.kind && params.kind !== 'command') return;
    const details = params.command ?? item?.command;
    const cwd = params.cwd ?? item?.cwd;
    if (!details?.trim() || !cwd?.trim()) return;
    return { kind: 'command', reason, details, cwd, ...rejection };
  }

  if (method === 'item/fileChange/requestApproval') {
    if (params.grantRoot || item?.type !== 'fileChange' || !item.changes?.length) return;
    const labels = { add: '추가', delete: '삭제', update: '수정' };
    const changes = [];
    for (const { path, kind, diff } of item.changes) {
      if (!path || !labels[kind.type] || typeof diff !== 'string') return;
      const target = kind.move_path ? `${path} → ${kind.move_path}` : path;
      changes.push(`[${labels[kind.type]}] ${target}\n${diff}`);
    }
    return { kind: 'files', reason, details: changes.join('\n\n') };
  }

  if (method === 'item/permissions/requestApproval' && params.permissions) {
    const { fileSystem, network } = params.permissions;
    const details = [];
    if (network?.enabled === true) details.push('네트워크 접근 허용');
    if (fileSystem) {
      const labels = { read: '읽기', write: '쓰기', deny: '접근 차단' };
      for (const path of fileSystem.read ?? []) details.push(`[읽기] ${path}`);
      for (const path of fileSystem.write ?? []) details.push(`[쓰기] ${path}`);
      for (const { access, path } of fileSystem.entries ?? []) {
        if (path.type !== 'path' || !path.path || !labels[access]) return;
        details.push(`[${labels[access]}] ${path.path}`);
      }
    }
    if (!details.length) return;
    return {
      kind: 'permissions',
      reason,
      cwd: params.cwd,
      details: [...new Set(details)].join('\n'),
    };
  }
}
