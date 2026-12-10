import type { ReactNode } from 'react';
import { Button, Icon, type IconName } from '../ui';
import { setTab } from './editorState';

/** Shown instead of controls that have nothing to act on yet; always says why and offers the way out. */
export function PanelEmpty({ icon, title, children, offerRouteTab = false }: { icon: IconName; title: string; children: ReactNode; offerRouteTab?: boolean }) {
  return (
    <div className="panel-empty">
      <Icon name={icon} size={20} />
      <p className="panel-empty__title">{title}</p>
      <p className="panel-empty__text">{children}</p>
      {offerRouteTab ? (
        <Button size="sm" onClick={() => setTab('route')}>
          경로 탭 열기
        </Button>
      ) : null}
    </div>
  );
}

export function NoFilm() {
  return (
    <div className="panel">
      <PanelEmpty icon="file" title="열린 영상이 없어요">
        보관함에서 영상을 열면 여기에서 설정할 수 있어요.
      </PanelEmpty>
    </div>
  );
}
