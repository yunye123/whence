import { useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import { hasShare, revokeShare, shareLink } from '../agent-share';
import InspectorDialog from '../InspectorDialog';
import type { Workspace } from '../model';
import { showToast } from '../shell/Toasts';

export function canShareLocally() {
  return typeof window !== 'undefined' && !!window.fieldAgentBoard && window.location.hostname === '127.0.0.1' && !!window.location.port;
}

type Selection = { boardId: string; cardId?: string };
let openLink: ((target: Selection) => void) | undefined;

export function copyAgentLink(boardId: string, cardId?: string) {
  openLink?.({ boardId, cardId });
}

export function AgentLinkDialog({ workspace, readOnly }: { workspace: Workspace | null; readOnly: boolean }) {
  const [target, setTarget] = useState<Selection>();
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    openLink = selection => { setTarget(selection); setEdit(false); setError(''); };
    return () => { openLink = undefined; };
  }, []);
  if (!target) return null;
  const board = workspace?.boards.find(b => b.id === target.boardId);
  const card = target.cardId === undefined ? undefined : board?.nodes.find(n => n.id === target.cardId);
  const single = target.cardId !== undefined;
  const label = single ? '卡片' : '画布';
  const mode = edit ? '编辑' : '只读';
  const close = () => setTarget(undefined);
  const selection = { ...target, edit };
  let exists = false;
  try { exists = hasShare(selection); } catch { /* Copy reports unavailable storage. */ }
  const copy = async () => {
    setBusy(true);
    try {
      const link = shareLink(window.location.origin, selection.boardId, selection.cardId, localStorage, edit);
      await navigator.clipboard.writeText(link);
      close();
      showToast(`${label}${mode}链接已复制，请保持来处打开。`, { tone: 'success' });
    } catch {
      setError('未复制，请检查本机存储和剪贴板权限。');
    } finally { setBusy(false); }
  };
  const revoke = () => {
    try {
      revokeShare(selection);
      close();
      showToast(`这张${label}的${mode}链接已停用。`, { tone: 'success' });
    } catch { setError('停用失败，请检查本机存储权限。'); }
  };
  return <InspectorDialog title={`复制${label}链接`} className="agent-link-dialog" onCancel={close}>
    <p className="agent-link-name">{single ? card?.data.title || '未命名卡片' : board?.title || '未命名画布'}</p>
    <div role="radiogroup" aria-label="智能体权限">
      <label><input type="radio" name="agent-permission" data-autofocus checked={!edit} onChange={() => setEdit(false)}/>
        <span>只读<small>可读取{single ? '这张卡片' : '整张画布'}的文字、图片和视频，适合提取资料、做汇总。</small></span>
      </label>
      <label><input type="radio" name="agent-permission" checked={edit} onChange={() => setEdit(true)}/>
        <span>允许编辑<small>{single ? '可读取并修改这张卡片的标题、正文和位置。' : '可读取整张画布，修改标题、简介和卡片，新增笔记。'}</small></span>
      </label>
    </div>
    <p>仅在来处打开时供本机使用，内容实时更新。{edit ? '持有编辑链接即可写入，请只发给信任的智能体。' : '只读和编辑链接分别生效。'}</p>
    {edit && readOnly && <p>当前窗口只读，暂时无法复制编辑链接。</p>}
    {error && <p role="alert">{error}</p>}
    <footer>
      {exists && <button type="button" className="btn btn--line" disabled={busy} onClick={revoke}>停用{mode}链接</button>}
      <button type="button" className="btn btn--primary" disabled={busy || !board || (single && !card) || (edit && readOnly)} onClick={() => void copy()}><Link2 size={16}/>复制{mode}链接</button>
    </footer>
  </InspectorDialog>;
}
