import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { uid } from '../../core/defaults';
import type { PhotoRecord } from '../../core/types';
import { useMessages } from '../../i18n';
import { prepareStoredImage } from '../../services/importers';
import { useEditor } from '../store';
import { Icon, IconButton } from '../ui';
import { editorMessages } from './messages';
import { thumbUrl } from './thumbs';

/** Full-size decodes held in memory at once. */
const DECODE_CONCURRENCY = 3;

/** Turns picked files into photo records ready to store. Files this browser cannot decode are left out. */
export async function photosFromFiles(files: File[]): Promise<PhotoRecord[]> {
  const photos: PhotoRecord[] = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < files.length) {
      const index = nextIndex++;
      const file = files[index];
      try {
        photos[index] = { id: uid(), ...(await prepareStoredImage(file)), name: file.name };
      } catch (error) {
        console.warn(`Could not read the photo ${file.name}`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DECODE_CONCURRENCY, files.length) }, worker));
  // Skipped files leave holes; flat() closes them and keeps the picked order.
  return photos.flat();
}

interface StopPhotosProps {
  stopIndex: number;
  stopName: string;
  photoIds: string[];
  photos: Record<string, PhotoRecord>;
}

/** A stop's photos in showing order. Pick one to move it or take it off; the first is the one on the map. */
export const StopPhotos = memo(function StopPhotos({ stopIndex, stopName, photoIds, photos }: StopPhotosProps) {
  const t = useMessages(editorMessages);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const focusAfterMove = useRef<string | null>(null);
  const selectedIndex = selectedId === null ? -1 : photoIds.indexOf(selectedId);

  // React re-inserts the thumbnail that moved, which drops its focus; put it back.
  useLayoutEffect(() => {
    const photoId = focusAfterMove.current;
    if (!photoId) return;
    focusAfterMove.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-photo-id="${photoId}"]`)?.focus();
  }, [photoIds]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= photoIds.length) return;
    if (listRef.current?.contains(document.activeElement)) focusAfterMove.current = photoIds[from];
    useEditor.getState().moveStopPhoto(stopIndex, from, to);
  };

  const remove = (index: number) => {
    setSelectedId(photoIds[index + 1] ?? photoIds[index - 1] ?? null);
    useEditor.getState().removeStopPhoto(stopIndex, photoIds[index]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const index = photoIds.indexOf((event.target as HTMLElement).dataset.photoId ?? '');
    if (index < 0) return;
    if (event.key === 'Delete' || event.key === 'Backspace') remove(index);
    else if (event.altKey && event.key === 'ArrowLeft') move(index, index - 1);
    else if (event.altKey && event.key === 'ArrowRight') move(index, index + 1);
    else return;
    // Also keeps the editor shortcut from deleting the selected stop instead.
    event.preventDefault();
  };

  return (
    <div className="stop-photos" role="group" aria-label={t.stopPhotos(stopName)}>
      <ul className="stop-photos__list" ref={listRef} onKeyDown={onKeyDown}>
        {photoIds.map((photoId, index) => {
          const photo: PhotoRecord | undefined = photos[photoId];
          return (
            <li key={photoId}>
              <button
                type="button"
                className="stop-photos__thumb"
                data-photo-id={photoId}
                aria-pressed={photoId === selectedId}
                aria-label={t.photoLabel(index + 1, index === 0)}
                title={t.photoTitle}
                data-map-badge={index === 0 ? t.photoOnMapBadge : undefined}
                onClick={() => setSelectedId(photoId === selectedId ? null : photoId)}
              >
                {photo ? <img src={thumbUrl(photo)} alt="" width={44} height={44} decoding="async" draggable={false} /> : <Icon name="photo" size={16} />}
              </button>
            </li>
          );
        })}
      </ul>
      {selectedIndex >= 0 ? (
        <div className="stop-photos__actions">
          <span className="stop-photos__position">
            {selectedIndex + 1}/{photoIds.length}
          </span>
          <IconButton label={t.movePhotoEarlier} icon="back" disabled={selectedIndex === 0} onClick={() => move(selectedIndex, selectedIndex - 1)} />
          <IconButton label={t.movePhotoLater} icon="chevron" disabled={selectedIndex === photoIds.length - 1} onClick={() => move(selectedIndex, selectedIndex + 1)} />
          <IconButton label={t.removePhoto} icon="trash" onClick={() => remove(selectedIndex)} />
        </div>
      ) : null}
    </div>
  );
});
