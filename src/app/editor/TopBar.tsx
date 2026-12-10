import type { Aspect } from '../../core/types';
import { navigate } from '../router';
import { useEditor } from '../store';
import { Button, Icon, IconButton, Segmented } from '../ui';
import { InlineText } from './InlineText';

const ASPECT_OPTIONS: { value: Aspect; label: string }[] = [
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' },
  { value: '1:1', label: '1:1' },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const UNDO_LABEL = `되돌리기 (${isMac ? '⌘Z' : 'Ctrl+Z'})`;
const REDO_LABEL = `다시하기 (${isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`;

export function TopBar() {
  const name = useEditor((state) => state.film?.name ?? '');
  const aspect = useEditor((state) => state.film?.settings.aspect ?? '16:9');
  const canUndo = useEditor((state) => state.canUndo);
  const canRedo = useEditor((state) => state.canRedo);
  const { rename, undo, redo, setSettings, setTab } = useEditor.getState();

  return (
    <header className="topbar">
      <IconButton label="뒤로" icon="back" onClick={() => navigate({ name: 'library' })} />
      <InlineText className="topbar__name" value={name} label="영상 이름" onCommit={rename} />
      <div className="topbar__history">
        <IconButton label={UNDO_LABEL} icon="undo" disabled={!canUndo} onClick={undo} />
        <IconButton label={REDO_LABEL} icon="redo" disabled={!canRedo} onClick={redo} />
      </div>
      <div className="topbar__aspect">
        <Segmented label="화면 비율" value={aspect} options={ASPECT_OPTIONS} onChange={(value) => setSettings({ aspect: value })} />
      </div>
      <Button variant="primary" className="topbar__export" onClick={() => setTab('export')}>
        <Icon name="download" size={16} />
        <span className="topbar__export-label">내보내기</span>
      </Button>
    </header>
  );
}
