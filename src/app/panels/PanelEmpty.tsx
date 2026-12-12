import type { ReactNode } from 'react';
import { useMessages } from '../../i18n';
import { Button, Icon, type IconName } from '../ui';
import { setTab } from './editorState';
import { panelMessages } from './messages';

/** Shown instead of controls that have nothing to act on yet; always says why and offers the way out. */
export function PanelEmpty({ icon, title, children, offerRouteTab = false }: { icon: IconName; title: string; children: ReactNode; offerRouteTab?: boolean }) {
  const copy = useMessages(panelMessages);
  return (
    <div className="panel-empty">
      <Icon name={icon} size={20} />
      <p className="panel-empty__title">{title}</p>
      <p className="panel-empty__text">{children}</p>
      {offerRouteTab ? (
        <Button size="sm" onClick={() => setTab('route')}>
          {copy.openRouteTab}
        </Button>
      ) : null}
    </div>
  );
}

export function NoFilm() {
  const copy = useMessages(panelMessages);
  return (
    <div className="panel">
      <PanelEmpty icon="file" title={copy.noFilmTitle}>
        {copy.noFilmText}
      </PanelEmpty>
    </div>
  );
}
