import { useMessages } from '../../i18n';
import { straightLegCount, useEditor } from '../store';
import { Icon } from '../ui';
import { ImportActions } from './ImportActions';
import { PlaceSearch } from './PlaceSearch';
import { editorMessages } from './messages';
import { StopList } from './StopList';

export function RoutePanel() {
  const t = useMessages(editorMessages);
  const hasStops = useEditor((state) => (state.film?.stops.length ?? 0) > 0);
  const straightLegs = useEditor((state) => straightLegCount(state.film));
  return (
    <div className="route-panel">
      {straightLegs > 0 ? (
        <div className="route-straight" role="status">
          <Icon name="warning" size={16} />
          <span className="route-straight__text">{t.straightLegs(straightLegs)}</span>
          <button type="button" className="route-straight__retry" onClick={() => useEditor.getState().rerouteStraightLegs()}>
            {t.findRoutesAgain}
          </button>
        </div>
      ) : null}
      <PlaceSearch />
      {hasStops ? (
        <StopList />
      ) : (
        <div className="route-empty">
          <h3>{t.emptyTitle}</h3>
          <ol>
            {t.emptySteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>{t.emptyFooter}</p>
        </div>
      )}
      <ImportActions />
    </div>
  );
}
