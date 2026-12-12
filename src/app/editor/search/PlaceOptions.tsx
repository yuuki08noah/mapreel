import { useEffect, useRef } from 'react';
import { useLanguage } from '../../../i18n';
import type { Place } from '../../../services/geocode';
import { Icon } from '../../ui';
import { flagEmoji } from '../labels';
import { searchMessages } from './messages';
import { placeKey, placeSubtitle } from './placeText';

interface PlaceOptionsProps {
  id: string;
  label: string;
  places: Place[];
  /** Row the keyboard acts on, or -1 for none. */
  activeIndex: number;
  /** The pointer moved onto a row. */
  onActivate?: (index: number) => void;
  onPick: (place: Place) => void;
}

/** Listbox of places. Every row adds the place it shows; none is ever disabled. */
export function PlaceOptions({ id, label, places, activeIndex, onActivate, onPick }: PlaceOptionsProps) {
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const language = useLanguage();
  const t = searchMessages[language];
  return (
    <ul className="search-options" id={id} role="listbox" aria-label={label} ref={listRef}>
      {places.map((place, index) => {
        const subtitle = placeSubtitle(place, language);
        return (
          <li
            key={`${placeKey(place)}|${index}`}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            aria-label={t.addPlace(place.name, subtitle)}
            className="search-option"
            // Movement only: a list appearing under a resting pointer must not steal the highlight from the top match.
            onPointerMove={onActivate && index !== activeIndex ? () => onActivate(index) : undefined}
            onClick={() => onPick(place)}
          >
            <span className="search-option__flag" aria-hidden="true">
              {flagEmoji(place.countryCode) || <Icon name="pin" size={18} />}
            </span>
            <span className="search-option__text">
              <span className="search-option__name">{place.name}</span>
              {subtitle ? <span className="search-option__subtitle">{subtitle}</span> : null}
            </span>
            <span className="search-option__add" aria-hidden="true">
              <Icon name="plus" size={16} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
