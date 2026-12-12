import { straightLegCount, useEditor } from '../store';
import { Icon } from '../ui';
import { ImportActions } from './ImportActions';
import { PlaceSearch } from './PlaceSearch';
import { StopList } from './StopList';

export function RoutePanel() {
  const hasStops = useEditor((state) => (state.film?.stops.length ?? 0) > 0);
  const straightLegs = useEditor((state) => straightLegCount(state.film));
  return (
    <div className="route-panel">
      {straightLegs > 0 ? (
        <div className="route-straight" role="status">
          <Icon name="warning" size={16} />
          <span className="route-straight__text">길을 못 찾은 구간 {straightLegs}개는 직선으로 그려져요</span>
          <button type="button" className="route-straight__retry" onClick={() => useEditor.getState().rerouteStraightLegs()}>
            다시 찾기
          </button>
        </div>
      ) : null}
      <PlaceSearch />
      {hasStops ? (
        <StopList />
      ) : (
        <div className="route-empty">
          <h3>어디로 떠나나요?</h3>
          <ol>
            <li>위 검색창에서 장소를 찾아 순서대로 추가해요.</li>
            <li>지도를 누르면 그 자리가 바로 장소로 들어가요.</li>
            <li>사진, GPX 파일, Google 지도 링크에서 경로를 가져와요.</li>
          </ol>
          <p>장소가 두 곳이 되면 경로가 그려지고 바로 재생해 볼 수 있어요.</p>
        </div>
      )}
      <ImportActions />
    </div>
  );
}
