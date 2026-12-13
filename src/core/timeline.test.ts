import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './defaults';
import { mercatorX, mercatorY, unwrapLongitude } from './geo';
import { buildTimeline, distanceMeters, fitBounds, frameAt, overviewFrame, type FrameState, type Timeline } from './timeline';
import type { Film, Leg, LngLat, Viewport } from './types';

const viewport: Viewport = { width: 960, height: 540 };

function makeFilm(coordinates: LngLat[]): Film {
  return {
    id: 'film', name: 'Journey', createdAt: 0, updatedAt: 0, pinned: false, archived: false,
    settings: { ...DEFAULT_SETTINGS },
    stops: coordinates.map((lngLat, index) => ({ id: `stop-${index}`, name: `Stop ${index}`, lngLat, photoIds: [], pause: null, zoom: null })),
    legs: coordinates.slice(1).map((_, index) => ({
      id: `leg-${index}`, from: `stop-${index}`, to: `stop-${index + 1}`, mode: 'flight', vehicle: 'plane',
      geometry: [], status: 'ok', duration: null, zoom: null, camera: 'auto',
    })),
  };
}

function curvedRoad(): Film {
  const film = makeFilm([[126, 36], [128, 36]]);
  const leg = film.legs[0]!;
  leg.mode = 'drive';
  leg.vehicle = 'car';
  leg.geometry = Array.from({ length: 801 }, (_, index): LngLat => {
    const fraction = index / 800;
    return [126 + fraction * 2, 36 + Math.sin(Math.PI * fraction) * 5 + Math.sin(Math.PI * fraction * 6) * 0.15];
  });
  return film;
}

function moveSegment(timeline: Timeline, index = 0) {
  return timeline.segments.find((segment) => segment.kind === 'move' && segment.legIndex === index)!;
}

function screenOffset(frame: FrameState, point: LngLat, size: Viewport): [number, number] {
  const center = frame.camera.center;
  const x = mercatorX(unwrapLongitude(point[0], center[0])) - mercatorX(center[0]);
  const y = mercatorY(point[1]) - mercatorY(center[1]);
  const scale = 512 * Math.pow(2, frame.camera.zoom);
  return [x * scale / size.width, y * scale / size.height];
}

function projectedPathExtent(frame: FrameState, points: LngLat[], size: Viewport): [number, number] {
  let longitude = points[0]![0];
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    longitude = unwrapLongitude(point[0], longitude);
    const x = mercatorX(longitude);
    const y = mercatorY(point[1]);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const scale = 512 * Math.pow(2, frame.camera.zoom);
  return [(right - left) * scale / size.width, (bottom - top) * scale / size.height];
}

function assertContinuous(film: Film, size = viewport): void {
  const timeline = buildTimeline(film, size);
  let previous = frameAt(film, timeline, size, 0);
  for (let sample = 1; sample <= Math.ceil(timeline.duration * 60); sample++) {
    const frame = frameAt(film, timeline, size, sample / 60);
    const offset = screenOffset(previous, frame.camera.center, size);
    expect(Math.abs(offset[0]), `horizontal camera step at ${frame.t}`).toBeLessThan(0.2);
    expect(Math.abs(offset[1]), `vertical camera step at ${frame.t}`).toBeLessThan(0.2);
    expect(Math.abs(frame.camera.zoom - previous.camera.zoom), `zoom step at ${frame.t}`).toBeLessThan(0.35);
    expect(Math.abs(frame.camera.pitch - previous.camera.pitch)).toBeLessThan(4);
    previous = frame;
  }
  for (const segment of timeline.segments.slice(1)) {
    const before = frameAt(film, timeline, size, segment.start - 0.000001);
    const after = frameAt(film, timeline, size, segment.start + 0.000001);
    const seamOffset = screenOffset(before, after.camera.center, size);
    expect(Math.abs(seamOffset[0])).toBeLessThan(0.0001);
    expect(Math.abs(seamOffset[1])).toBeLessThan(0.0001);
    expect(Math.abs(after.camera.zoom - before.camera.zoom)).toBeLessThan(0.0001);
    expect(Math.abs(after.camera.pitch - before.camera.pitch)).toBeLessThan(0.0001);
  }
}

function vehicleSpeed(film: Film, timeline: Timeline, time: number, seconds = 0.001): number {
  const before = frameAt(film, timeline, viewport, time).vehicle!;
  const after = frameAt(film, timeline, viewport, time + seconds).vehicle!;
  return distanceMeters(before.lngLat, after.lngLat) / seconds;
}

describe('timeline choreography', () => {
  it.each([0, 1, 2, 12])('covers a %i-stop film with positive, contiguous segments', (count) => {
    const film = makeFilm(Array.from({ length: count }, (_, index): LngLat => [index * 8, 30 + index]));
    const timeline = buildTimeline(film, viewport);
    expect(timeline.duration).toBeGreaterThan(0);
    expect(timeline.segments[0]!.start).toBe(0);
    let end = 0;
    for (const segment of timeline.segments) {
      expect(segment.start).toBe(end);
      expect(segment.end).toBeGreaterThan(segment.start);
      end = segment.end;
    }
    expect(end).toBe(timeline.duration);
    expect(timeline.segments.map((segment) => segment.kind)).toEqual(count === 0 ? ['intro'] : [
      'intro', ...new Array<string>(Math.max(0, count - 1)).fill('move'), 'hold', 'outro',
    ]);
    const last = frameAt(film, timeline, viewport, timeline.duration + 10);
    expect(last.t).toBe(timeline.duration);
    expect(last.reachedStops).toBe(count);
    expect(last.legProgress.every((progress) => progress === 1)).toBe(true);
    expect(last.distanceSoFar).toBeCloseTo(timeline.totalDistance, 6);
    expect(frameAt(film, timeline, viewport, -100).t).toBe(0);
  });

  it('is deterministic across rebuilds, seek order, cloned timelines, and viewport changes', () => {
    const film = curvedRoad();
    const timeline = buildTimeline(film, viewport);
    const rebuilt = buildTimeline(structuredClone(film), viewport);
    expect(rebuilt).toEqual(timeline);
    const middle = timeline.duration * 0.57;
    const expected = frameAt(film, timeline, viewport, middle);
    frameAt(film, timeline, viewport, timeline.duration);
    frameAt(film, timeline, { width: 540, height: 960 }, middle);
    frameAt(film, timeline, viewport, 0);
    expect(frameAt(film, timeline, viewport, middle)).toEqual(expected);
    expect(frameAt(film, rebuilt, viewport, middle)).toEqual(expected);
    expect(frameAt(film, structuredClone(timeline), viewport, middle)).toEqual(expected);
  });

  it('applies pace to the whole choreography, including explicit durations', () => {
    const film = makeFilm([[0, 0], [4, 0]]);
    film.settings.title = 'My trip';
    film.stops[0]!.pause = 2.6;
    film.legs[0]!.duration = 7;
    const normal = buildTimeline(film, viewport);
    expect(normal.segments[0]!.end).toBe(1.8);
    expect(normal.segments[1]!.end - normal.segments[1]!.start).toBeCloseTo(2.6);
    expect(moveSegment(normal).end - moveSegment(normal).start).toBe(7);
    film.settings.pace = 0.5;
    const slow = buildTimeline(film, viewport);
    film.settings.pace = 2;
    const fast = buildTimeline(film, viewport);
    expect(slow.duration).toBeCloseTo(normal.duration * 2);
    expect(fast.duration).toBeCloseTo(normal.duration / 2);
    normal.segments.forEach((segment, index) => {
      expect(slow.segments[index]!.end).toBeCloseTo(segment.end * 2);
      expect(fast.segments[index]!.end).toBeCloseTo(segment.end / 2);
    });
  });

  it('slows close-ups progressively down to 0.8×, preserving manual timing, wide shots and holds', () => {
    const film = makeFilm([[0, 0], [0.03, 0], [40, 0], [40.03, 0]]);
    film.settings.pace = 1.5;
    film.legs[2]!.duration = 6;
    film.legs[0]!.zoom = 7.5;
    const wide = buildTimeline(film, viewport);
    const seconds = (segment: Timeline['segments'][number]) => segment.end - segment.start;
    for (const [zoom, speed] of [[null, 0.8], [8, 0.85], [9, 0.825], [10, 0.8], [16, 0.8]] as const) {
      film.legs[0]!.zoom = zoom;
      const close = buildTimeline(film, viewport);
      expect(seconds(moveSegment(wide)) / seconds(moveSegment(close))).toBeCloseTo(speed, 8);
      expect(seconds(moveSegment(close, 2))).toBeCloseTo(4);
      close.segments.forEach((segment, index) => {
        if (segment.legIndex !== 0) expect(seconds(segment)).toBeCloseTo(seconds(wide.segments[index]!), 8);
      });
    }
  });

  it('keeps the close-up timing when a pending route resolves to a wider detour', () => {
    const film = makeFilm([[0, 0], [0.1, 0]]);
    const leg = film.legs[0]!;
    leg.mode = 'drive';
    leg.status = 'pending';
    const pending = buildTimeline(film, viewport);
    leg.status = 'ok';
    leg.geometry = [[0, 0], [0.05, 1.1], [0.1, 0]];
    expect(buildTimeline(film, viewport).segments).toEqual(pending.segments);
  });

  it('grows move duration sublinearly and caps automatic photo holds', () => {
    const durations = [10, 500, 10_000].map((kilometres) => {
      const film = makeFilm([[0, 0], [kilometres / 111.195, 0]]);
      const segment = moveSegment(buildTimeline(film, viewport));
      return segment.end - segment.start;
    });
    expect(durations[0]).toBeGreaterThan(1.8);
    expect(durations[0]).toBeLessThan(2.8);
    expect(durations[1]).toBeGreaterThan(durations[0]!);
    expect(durations[1]).toBeLessThan(4.2);
    expect(durations[2]).toBeGreaterThan(durations[1]!);
    expect(durations[2]).toBeLessThan(6);
    const film = makeFilm([[0, 0], [1, 0], [2, 0]]);
    film.stops[1]!.photoIds = ['a', 'b', 'c', 'd', 'e'];
    const hold = buildTimeline(film, viewport).segments.find((segment) => segment.kind === 'hold' && segment.stopIndex === 1)!;
    expect(hold.end - hold.start).toBeCloseTo(2.5);
  });

  it('measures geometry and uses arc length rather than vertex index', () => {
    const film = makeFilm([[0, 0], [10, 0], [11, 0]]);
    film.legs[0]!.geometry = [[0, 0], [0.01, 0], [0.02, 0], [10, 0]];
    const timeline = buildTimeline(film, viewport);
    expect(timeline.legLengths[0]).toBeCloseTo(distanceMeters([0, 0], [10, 0]), 5);
    expect(timeline.legLengths[1]).toBeCloseTo(distanceMeters([10, 0], [11, 0]), 5);
    const move = moveSegment(timeline);
    const frame = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
    expect(frame.vehicle!.lngLat[0]).toBeCloseTo(10 * frame.legProgress[0]!, 8);
    expect(frame.legProgress[0]).toBeGreaterThan(0);
    expect(frame.legProgress[0]).toBeLessThan(1);
    expect(frame.legProgress[1]).toBe(0);
    expect(frame.distanceSoFar).toBeCloseTo(timeline.legLengths[0]! * frame.legProgress[0]!, 5);
    expect(frame.vehicle!.altitude).toBeCloseTo(Math.sin(Math.PI * frame.legProgress[0]!));
    const secondMove = moveSegment(timeline, 1);
    const second = frameAt(film, timeline, viewport, (secondMove.start + secondMove.end) / 2);
    expect(second.legProgress[0]).toBe(1);
    expect(second.distanceSoFar).toBeCloseTo(timeline.legLengths[0]! + timeline.legLengths[1]! * second.legProgress[1]!, 5);
    expect(second.reachedStops).toBe(2);
  });

  it('reports a flight as the great-circle distance between its stops, however far its drawn arc runs', () => {
    const film = makeFilm([[126.98, 37.57], [139.76, 35.68], [140, 36]]);
    film.legs[0]!.geometry = [[126.98, 37.57], [130, 42], [135, 43], [139.76, 35.68]];
    film.legs[1]!.mode = 'drive';
    film.legs[1]!.geometry = [[139.76, 35.68], [139.9, 35.9], [140, 36]];
    const timeline = buildTimeline(film, viewport);
    const flight = distanceMeters([126.98, 37.57], [139.76, 35.68]);
    const road = distanceMeters([139.76, 35.68], [139.9, 35.9]) + distanceMeters([139.9, 35.9], [140, 36]);
    expect(timeline.legLengths[0]).toBeGreaterThan(flight * 1.1);
    expect(timeline.totalDistance).toBeCloseTo(flight + road, 3);

    const move = moveSegment(timeline);
    expect(frameAt(film, timeline, viewport, move.end).distanceSoFar).toBeCloseTo(flight, 3);
    const halfway = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
    expect(halfway.distanceSoFar).toBeCloseTo(flight * halfway.legProgress[0]!, 3);
    expect(frameAt(film, timeline, viewport, timeline.duration).distanceSoFar).toBeCloseTo(flight + road, 3);
    expect(overviewFrame(film, viewport).distanceSoFar).toBeCloseTo(flight + road, 3);
  });

  it('keeps every segment in place when a pending road leg gets its route', () => {
    const film = makeFilm([[126.98, 37.57], [129.07, 35.18], [126.5, 33.5]]);
    film.legs.forEach((leg) => { leg.mode = 'drive'; leg.vehicle = 'car'; leg.status = 'pending'; });
    const waiting = buildTimeline(film, viewport);
    film.legs[0]!.geometry = [[126.98, 37.57], [127.5, 36.5], [128.6, 35.9], [129.07, 35.18]];
    film.legs[0]!.status = 'ok';
    const routed = buildTimeline(film, viewport);
    expect(routed.segments).toEqual(waiting.segments);
    expect(routed.legLengths[0]).toBeGreaterThan(waiting.legLengths[0]!);
  });

  it('hides disabled vehicles and preserves a stationary zero-length route', () => {
    const film = makeFilm([[10, 10], [10, 10]]);
    film.legs[0]!.geometry = [[10, 10], [10, 10], [10, 10]];
    const timeline = buildTimeline(film, viewport);
    const move = moveSegment(timeline);
    const time = (move.start + move.end) / 2;
    const frame = frameAt(film, timeline, viewport, time);
    expect(frame.vehicle!.lngLat).toEqual([10, 10]);
    expect(frame.vehicle!.bearing).toBe(0);
    expect(Number.isFinite(frame.camera.zoom)).toBe(true);
    expect(frame.distanceSoFar).toBe(0);
    film.legs[0]!.vehicle = 'none';
    expect(frameAt(film, timeline, viewport, time).vehicle).toBeNull();
    expect(frameAt(film, timeline, viewport, move.end).vehicle).toBeNull();
  });

  it('fades cards and transitions the final camera into the route overview', () => {
    const film = makeFilm([[10, 20], [40, 35]]);
    film.settings.title = 'Journey';
    film.settings.terrain3d = true;
    const timeline = buildTimeline(film, viewport);
    expect(frameAt(film, timeline, viewport, 0).intro).toBe(0);
    expect(frameAt(film, timeline, viewport, 1).intro).toBe(1);
    expect(frameAt(film, timeline, viewport, 2.5).intro).toBe(0);
    const outro = timeline.segments[timeline.segments.length - 1]!;
    expect(frameAt(film, timeline, viewport, outro.start).outro).toBe(0);
    const outroLength = outro.end - outro.start;
    expect(frameAt(film, timeline, viewport, outro.start + outroLength * 0.4).outro).toBe(0);
    const settled = frameAt(film, timeline, viewport, outro.start + outroLength * 0.5);
    expect(settled.camera).toEqual(overviewFrame(film, viewport).camera);
    const final = frameAt(film, timeline, viewport, timeline.duration);
    expect(final.outro).toBe(1);
    expect(final.camera).toEqual(overviewFrame(film, viewport).camera);
  });
});

describe('pass-through stops', () => {
  it('keeps speed and camera derivatives continuous without a zoom bounce at a zero-hold stop', () => {
    const film = makeFilm([[0, 0], [1, 0], [4, 2]]);
    film.legs[0]!.duration = 3;
    film.legs[0]!.zoom = 5;
    film.legs[1]!.duration = 6;
    film.legs[1]!.zoom = 3;
    film.settings.terrain3d = true;
    const timeline = buildTimeline(film, viewport);
    const boundary = moveSegment(timeline).end;
    expect(moveSegment(timeline, 1).start).toBe(boundary);
    expect(timeline.segments.some((segment) => segment.kind === 'hold' && segment.stopIndex === 1)).toBe(false);
    const incomingSpeed = vehicleSpeed(film, timeline, boundary - 0.002);
    const outgoingSpeed = vehicleSpeed(film, timeline, boundary + 0.001);
    expect(incomingSpeed).toBeGreaterThan(1000);
    expect(outgoingSpeed).toBeGreaterThan(1000);
    expect(Math.abs(Math.log(outgoingSpeed / incomingSpeed))).toBeLessThan(0.01);
    const before = frameAt(film, timeline, viewport, boundary - 0.0001);
    const at = frameAt(film, timeline, viewport, boundary);
    const after = frameAt(film, timeline, viewport, boundary + 0.0001);
    expect(before.reachedStops).toBe(1);
    expect(at.reachedStops).toBe(2);
    expect(at.activeStop).toBeNull();
    expect(at.vehicle!.legIndex).toBe(1);
    const zoomIncoming = (at.camera.zoom - before.camera.zoom) / 0.0001;
    const zoomOutgoing = (after.camera.zoom - at.camera.zoom) / 0.0001;
    expect(Math.abs(zoomIncoming - zoomOutgoing)).toBeLessThan(0.01);
    const centerStep = screenOffset(before, after.camera.center, viewport);
    expect(Math.abs(centerStep[0])).toBeLessThan(0.001);
    expect(Math.abs(centerStep[1])).toBeLessThan(0.001);
    const zoomDeltas: number[] = [];
    let previous = frameAt(film, timeline, viewport, boundary - 0.3).camera.zoom;
    for (let index = 1; index <= 36; index++) {
      const zoom = frameAt(film, timeline, viewport, boundary - 0.3 + index / 60).camera.zoom;
      zoomDeltas.push(zoom - previous);
      previous = zoom;
    }
    expect(zoomDeltas.some((delta) => delta > 0.000001) && zoomDeltas.some((delta) => delta < -0.000001)).toBe(false);
    assertContinuous(film);
  });

  it('eases only at the first departure and final arrival of an uninterrupted chain', () => {
    const film = makeFilm([[0, 0], [1, 0], [3, 0]]);
    const timeline = buildTimeline(film, viewport);
    const first = moveSegment(timeline);
    const last = moveSegment(timeline, 1);
    expect(vehicleSpeed(film, timeline, first.start)).toBeLessThan(vehicleSpeed(film, timeline, first.start + 0.3) * 0.01);
    expect(vehicleSpeed(film, timeline, last.end - 0.002)).toBeLessThan(vehicleSpeed(film, timeline, last.end - 0.3) * 0.01);
    expect(vehicleSpeed(film, timeline, first.end - 0.002)).toBeGreaterThan(1000);
    expect(vehicleSpeed(film, timeline, last.start + 0.001)).toBeGreaterThan(1000);
  });

  it('settles at the final destination for 1.2 seconds before starting the outro', () => {
    const film = makeFilm([[0, 0], [20, 0], [20.1, 0]]);
    const timeline = buildTimeline(film, viewport);
    const lastMove = moveSegment(timeline, 1);
    const hold = timeline.segments.find((segment) => segment.kind === 'hold' && segment.stopIndex === 2)!;
    const outro = timeline.segments[timeline.segments.length - 1]!;
    expect(hold.start).toBe(lastMove.end);
    expect(hold.end - hold.start).toBeCloseTo(1.2);
    expect(outro.start).toBe(hold.end);
    const arrival = frameAt(film, timeline, viewport, hold.start);
    const settled = frameAt(film, timeline, viewport, hold.end - 0.0001);
    expect(arrival.activeStop).toBe(2);
    expect(arrival.reachedStops).toBe(3);
    expect(arrival.vehicle).toBeNull();
    expect(settled.camera).toEqual(arrival.camera);
    expect(frameAt(film, timeline, viewport, outro.start).camera).toEqual(arrival.camera);
    expect(frameAt(film, timeline, viewport, outro.start + 0.2).camera.zoom).toBeLessThan(arrival.camera.zoom);
    expect(vehicleSpeed(film, timeline, lastMove.end - 0.002)).toBeLessThan(vehicleSpeed(film, timeline, lastMove.end - 0.3) * 0.01);
    assertContinuous(film);
  });

  it('adds the final photo hold to the arrival pause but lets an explicit pause override both', () => {
    const film = makeFilm([[0, 0], [1, 0]]);
    const last = film.stops[1]!;
    last.photoIds = ['first', 'second'];
    let timeline = buildTimeline(film, viewport);
    let hold = timeline.segments.find((segment) => segment.kind === 'hold')!;
    expect(hold.end - hold.start).toBeCloseTo(2.4);
    last.photoIds = ['first', 'second', 'third', 'fourth', 'fifth'];
    timeline = buildTimeline(film, viewport);
    hold = timeline.segments.find((segment) => segment.kind === 'hold')!;
    expect(hold.end - hold.start).toBeCloseTo(3.7);
    last.pause = 0.4;
    timeline = buildTimeline(film, viewport);
    hold = timeline.segments.find((segment) => segment.kind === 'hold')!;
    expect(hold.end - hold.start).toBeCloseTo(0.4);
    last.pause = 0;
    timeline = buildTimeline(film, viewport);
    expect(timeline.segments.some((segment) => segment.kind === 'hold')).toBe(false);
  });

  it('still holds for photos and explicit pauses, with easing around each real hold', () => {
    const film = makeFilm([[0, 0], [1, 0], [2, 0]]);
    film.stops[1]!.photoIds = ['first', 'second'];
    let timeline = buildTimeline(film, viewport);
    const hold = timeline.segments.find((segment) => segment.kind === 'hold')!;
    expect(hold.stopIndex).toBe(1);
    expect(hold.end - hold.start).toBeCloseTo(1.2);
    const held = frameAt(film, timeline, viewport, (hold.start + hold.end) / 2);
    expect(held.activeStop).toBe(1);
    expect(held.reachedStops).toBe(2);
    expect(held.vehicle).toBeNull();
    const first = moveSegment(timeline);
    const next = moveSegment(timeline, 1);
    expect(vehicleSpeed(film, timeline, first.end - 0.002)).toBeLessThan(vehicleSpeed(film, timeline, first.end - 0.3) * 0.01);
    expect(vehicleSpeed(film, timeline, next.start)).toBeLessThan(vehicleSpeed(film, timeline, next.start + 0.3) * 0.01);
    assertContinuous(film);
    film.stops[1]!.pause = 2.25;
    timeline = buildTimeline(film, viewport);
    expect(moveSegment(timeline, 1).start - moveSegment(timeline).end).toBeCloseTo(2.25);
    film.stops[1]!.pause = 0;
    timeline = buildTimeline(film, viewport);
    expect(moveSegment(timeline, 1).start).toBe(moveSegment(timeline).end);
  });
});

describe('camera framing', () => {
  it.each(['auto', 'follow', 'overview'] as const)('has continuous %s camera movement at 60fps and segment boundaries', (mode) => {
    const film = curvedRoad();
    film.legs[0]!.camera = mode;
    film.settings.terrain3d = true;
    assertContinuous(film);
  });

  it('stays continuous across many legs, camera modes, and the antimeridian', () => {
    const film = makeFilm([[139.69, 35.68], [-118.24, 34.05], [-74, 40.7], [2.35, 48.86], [126.98, 37.57]]);
    film.legs.forEach((leg, index) => { leg.camera = (['auto', 'follow', 'overview'] as const)[index % 3]!; });
    assertContinuous(film);
    assertContinuous(film, { width: 540, height: 960 });
  });

  it('keeps eastbound world-loop paths and their frames on the same longitude branch', () => {
    const film = makeFilm([[0, 0], [-90, 0], [30, 0], [120, 0]]);
    film.legs[0]!.geometry = [[0, 0], [90, 0], [179, 0], [-90, 0]];
    film.legs[1]!.geometry = [[270, 0], [330, 0], [390, 0]];
    film.legs[2]!.geometry = [[30, 0], [75, 0], [120, 0]];
    const timeline = buildTimeline(film, viewport);
    const expectedEnds = [270, 390, 480];
    film.legs.forEach((_, index) => {
      const move = moveSegment(timeline, index);
      const middle = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
      const centerOffset = screenOffset(middle, middle.vehicle!.lngLat, viewport);
      expect(Math.abs(centerOffset[0])).toBeLessThanOrEqual(0.2);
      expect(Math.abs(centerOffset[1])).toBeLessThanOrEqual(0.2);
      const arriving = frameAt(film, timeline, viewport, move.end - 0.000001);
      expect(unwrapLongitude(arriving.vehicle!.lngLat[0], expectedEnds[index]!)).toBeCloseTo(expectedEnds[index]!, 3);
      for (let sample = 0; sample < 600; sample++) {
        const frame = frameAt(film, timeline, viewport, move.start + (move.end - move.start) * sample / 600);
        const offset = screenOffset(frame, frame.vehicle!.lngLat, viewport);
        expect(Math.abs(offset[0])).toBeLessThanOrEqual(0.2);
        expect(Math.abs(offset[1])).toBeLessThanOrEqual(0.2);
      }
      const arrival = frameAt(film, timeline, viewport, move.end);
      expect(arrival.reachedStops).toBe(index + 2);
      expect(arrival.activeStop).toBe(index === film.legs.length - 1 ? index + 1 : null);
    });
    assertContinuous(film);
  });

  it('invalidates cached overviews for replacement stop/leg arrays and viewport changes', () => {
    const film = curvedRoad();
    const original = overviewFrame(film, viewport);
    const overlayEdit = { ...film, settings: { ...film.settings, subtitle: 'Another caption' } };
    expect(overviewFrame(overlayEdit, viewport)).toEqual(original);
    const portrait = { width: 540, height: 960 };
    const portraitOverview = overviewFrame(film, portrait);
    expect(portraitOverview.camera.zoom).not.toBe(original.camera.zoom);
    expect(overviewFrame(film, viewport)).toEqual(original);
    const rerouted = { ...film, legs: film.legs.map((leg) => ({ ...leg, geometry: [] })) };
    const reroutedOverview = overviewFrame(rerouted, viewport);
    expect(reroutedOverview.distanceSoFar).toBeLessThan(original.distanceSoFar);
    expect(reroutedOverview.camera.center[1]).toBeCloseTo(36);
    const single = makeFilm([[127, 37]]);
    overviewFrame(single, viewport);
    const moved = { ...single, stops: [{ ...single.stops[0]!, lngLat: [130, 40] as LngLat }] };
    const movedOverview = overviewFrame(moved, viewport);
    expect(movedOverview.camera.center[0]).toBe(130);
    expect(movedOverview.camera.center[1]).toBeCloseTo(40);
  });

  it.each([{ width: 960, height: 540 }, { width: 540, height: 960 }, { width: 540, height: 540 }])('keeps bent roads and long flights inside the central 90% at $width × $height', (size) => {
    for (const film of [curvedRoad(), makeFilm([[139.69, 35.68], [-118.24, 34.05]])]) {
      const timeline = buildTimeline(film, size);
      const segment = moveSegment(timeline);
      for (let sample = 0; sample < 600; sample++) {
        const time = segment.start + (segment.end - segment.start) * sample / 600;
        const frame = frameAt(film, timeline, size, time);
        const offset = screenOffset(frame, frame.vehicle!.lngLat, size);
        expect(Math.abs(offset[0])).toBeLessThanOrEqual(0.45);
        expect(Math.abs(offset[1])).toBeLessThanOrEqual(0.45);
      }
    }
  });

  it('crosses the Pacific from Tokyo to Los Angeles, not Greenwich', () => {
    const film = makeFilm([[139.69, 35.68], [-118.24, 34.05]]);
    const timeline = buildTimeline(film, viewport);
    const segment = moveSegment(timeline);
    for (let sample = 0; sample < 300; sample++) {
      const frame = frameAt(film, timeline, viewport, segment.start + (segment.end - segment.start) * sample / 300);
      const longitude = frame.vehicle!.lngLat[0];
      expect(longitude >= 139.69 - 0.000001 || longitude <= -118.24).toBe(true);
      expect(frame.camera.center[0] >= 130 || frame.camera.center[0] <= -110).toBe(true);
    }
    const middle = frameAt(film, timeline, viewport, (segment.start + segment.end) / 2);
    expect(middle.vehicle!.lngLat[0]).toBeCloseTo(-169.275);
    expect(overviewFrame(film, viewport).camera.center[0]).toBeCloseTo(-169.275);
  });

  it('fits all route points and supplies useful empty and single-stop views', () => {
    const empty = overviewFrame(makeFilm([]), viewport);
    expect(empty.camera.center[0]).toBe(0);
    expect(empty.camera.center[1]).toBeCloseTo(20);
    expect(empty.camera.zoom).toBe(1.2);
    const single = overviewFrame(makeFilm([[127, 37]]), viewport);
    expect(single.camera.center[0]).toBe(127);
    expect(single.camera.center[1]).toBeCloseTo(37);
    expect(single.camera.zoom).toBe(5);
    const film = curvedRoad();
    const overview = overviewFrame(film, viewport);
    expect(overview.reachedStops).toBe(2);
    expect(overview.legProgress).toEqual([1]);
    for (const point of film.legs[0]!.geometry) {
      const offset = screenOffset(overview, point, viewport);
      expect(Math.abs(offset[0])).toBeLessThan(0.5);
      expect(Math.abs(offset[1])).toBeLessThan(0.5);
    }
    const fitted = fitBounds([[170, -10], [-170, 10]], viewport, 54);
    expect(Math.abs(fitted.center[0])).toBe(180);
    expect(fitted.center[1]).toBeCloseTo(0);
    expect(fitted.zoom).toBeGreaterThan(3);
  });

  it('honours hold/follow zooms and smooths dense road bearings with distance-based look-ahead', () => {
    const film = makeFilm([[0, 0], [0.1, 0]]);
    film.stops[0]!.zoom = 12;
    film.stops[0]!.pause = 0.4;
    film.stops[1]!.zoom = 11;
    const leg = film.legs[0]!;
    leg.mode = 'drive';
    leg.vehicle = 'car';
    leg.camera = 'follow';
    leg.zoom = 10;
    leg.geometry = Array.from({ length: 2001 }, (_, index): LngLat => [index / 20_000, index === 2000 ? 0 : (index % 2 ? 1 : -1) * 0.000002]);
    const timeline = buildTimeline(film, viewport);
    expect(frameAt(film, timeline, viewport, timeline.segments[1]!.start).camera.zoom).toBe(12);
    const move = moveSegment(timeline);
    let previousBearing = 90;
    for (let sample = 1; sample < 300; sample++) {
      const frame = frameAt(film, timeline, viewport, move.start + (move.end - move.start) * sample / 300);
      expect(Math.abs(frame.vehicle!.bearing - previousBearing)).toBeLessThan(2);
      expect(frame.vehicle!.altitude).toBe(0);
      previousBearing = frame.vehicle!.bearing;
    }
    const middle = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
    expect(middle.camera.zoom).toBe(10);
    expect(middle.camera.center[0]).toBeCloseTo(middle.vehicle!.lngLat[0]);
    expect(middle.camera.center[1]).toBeCloseTo(middle.vehicle!.lngLat[1]);
  });
});

describe('per-leg automatic framing', () => {
  it('fills two thirds of the limiting viewport dimension without zoom movement for city, road, and flight paths', () => {
    const examples: { name: string; coordinates: LngLat[]; geometry: LngLat[]; mode: 'drive' | 'flight' }[] = [
      { name: '3 km city hop', coordinates: [[126.978, 37.566], [127.012, 37.566]], geometry: [], mode: 'drive' },
      { name: '110 km', coordinates: [[0, 0], [0.99, 0]], geometry: [], mode: 'drive' },
      { name: '400 km curvy road', coordinates: [[126, 36], [129, 37]], geometry: [[126, 36], [127, 37], [128, 36], [129, 37]], mode: 'drive' },
      { name: '1,150 km flight arc', coordinates: [[126.98, 37.57], [139.76, 35.68]], geometry: [[126.98, 37.57], [130, 42], [135, 43], [139.76, 35.68]], mode: 'flight' },
      { name: 'Tokyo to Los Angeles', coordinates: [[139.69, 35.68], [-118.24, 34.05]], geometry: [], mode: 'flight' },
    ];
    let minimumFill = Infinity;
    let maximumFill = 0;
    let maximumZoomDrift = 0;
    for (const example of examples) {
      for (const size of [viewport, { width: 540, height: 960 }, { width: 540, height: 540 }]) {
        const film = makeFilm(example.coordinates);
        film.legs[0]!.geometry = example.geometry;
        film.legs[0]!.mode = example.mode;
        const timeline = buildTimeline(film, size);
        const move = moveSegment(timeline);
        const middle = frameAt(film, timeline, size, (move.start + move.end) / 2);
        const extent = projectedPathExtent(middle, example.geometry.length ? example.geometry : example.coordinates, size);
        const fill = Math.max(extent[0], extent[1]);
        minimumFill = Math.min(minimumFill, fill);
        maximumFill = Math.max(maximumFill, fill);
        expect(fill, example.name).toBeGreaterThanOrEqual(0.6);
        expect(fill, example.name).toBeLessThanOrEqual(0.72);
        expect(middle.camera.zoom).toBeGreaterThanOrEqual(0.5);
        expect(middle.camera.zoom).toBeLessThanOrEqual(16);
        let minimumZoom = Infinity;
        let maximumZoom = -Infinity;
        for (let sample = 0; sample <= 80; sample++) {
          const frame = frameAt(film, timeline, size, move.start + (move.end - move.start) * (0.1 + sample / 100));
          minimumZoom = Math.min(minimumZoom, frame.camera.zoom);
          maximumZoom = Math.max(maximumZoom, frame.camera.zoom);
        }
        maximumZoomDrift = Math.max(maximumZoomDrift, maximumZoom - minimumZoom);
        expect(maximumZoom - minimumZoom).toBeLessThan(0.05);
        expect(frameAt(film, timeline, size, 0).camera.zoom).toBe(middle.camera.zoom);
        assertContinuous(film, size);
      }
    }
    process.stdout.write(`Auto framing: ${(minimumFill * 100).toFixed(3)}–${(maximumFill * 100).toFixed(3)}% fill, ${maximumZoomDrift.toFixed(6)} maximum middle-80% zoom drift (15 cases)\n`);
  });

  it('uses at least a 600 metre span for very short legs', () => {
    const zooms: number[] = [];
    for (const longitude of [0.0001, 0.001]) {
      const film = makeFilm([[0, 0], [longitude, 0]]);
      const timeline = buildTimeline(film, viewport);
      const move = moveSegment(timeline);
      const frame = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
      zooms.push(frame.camera.zoom);
      const visibleMinimumSpan = viewport.height * 2 / 3 / (512 * Math.pow(2, frame.camera.zoom)) * 2 * Math.PI * 6_371_008.8;
      expect(visibleMinimumSpan).toBeGreaterThan(590);
      expect(visibleMinimumSpan).toBeLessThan(610);
    }
    expect(zooms[0]).toBeCloseTo(zooms[1]!, 10);
  });

  it('keeps the arrival zoom while centring on the traveller during photo and final holds', () => {
    const film = makeFilm([[0, 0], [1, 0], [4, 2]]);
    film.stops[1]!.photoIds = ['photo'];
    const timeline = buildTimeline(film, viewport);
    film.legs.forEach((_, index) => {
      const move = moveSegment(timeline, index);
      const moving = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
      const hold = timeline.segments.find((segment) => segment.kind === 'hold' && segment.stopIndex === index + 1)!;
      const held = frameAt(film, timeline, viewport, hold.start + 0.05);
      expect(held.camera.zoom).toBe(moving.camera.zoom);
      expect(held.camera.center[0]).toBeCloseTo(film.stops[index + 1]!.lngLat[0]);
      expect(held.camera.center[1]).toBeCloseTo(film.stops[index + 1]!.lngLat[1]);
    });
    assertContinuous(film);
  });

  it('transitions smoothly from a city frame to a continental frame without affecting vehicle motion', () => {
    const film = makeFilm([[0, 0], [0.03, 0], [100, 30], [100.1, 30]]);
    film.legs.forEach((leg) => { leg.duration = 6; });
    const timeline = buildTimeline(film, viewport);
    for (let index = 0; index < film.legs.length - 1; index++) {
      const boundary = moveSegment(timeline, index).end;
      const before = frameAt(film, timeline, viewport, boundary - 0.0001);
      const at = frameAt(film, timeline, viewport, boundary);
      const after = frameAt(film, timeline, viewport, boundary + 0.0001);
      expect(Math.abs((at.camera.zoom - before.camera.zoom) / 0.0001 - (after.camera.zoom - at.camera.zoom) / 0.0001)).toBeLessThan(0.01);
      expect(vehicleSpeed(film, timeline, boundary - 0.002)).toBeGreaterThan(0);
      expect(vehicleSpeed(film, timeline, boundary + 0.001)).toBeGreaterThan(0);
    }
    assertContinuous(film);
  });

  it('honours leg zoom during movement and stop zoom only during a hold', () => {
    const film = makeFilm([[0, 0], [0.03, 0]]);
    film.legs[0]!.zoom = 10;
    film.stops[1]!.zoom = 12;
    const timeline = buildTimeline(film, viewport);
    const move = moveSegment(timeline);
    const moving = frameAt(film, timeline, viewport, (move.start + move.end) / 2);
    expect(moving.camera.zoom).toBe(10);
    const held = frameAt(film, timeline, viewport, move.end + 0.2);
    expect(held.camera.zoom).toBe(12);
    expect(held.camera.center[0]).toBeCloseTo(0.03);
    expect(held.camera.center[1]).toBeCloseTo(0);
    assertContinuous(film);
  });

  it('visibly scrolls along a 400 km road while keeping the vehicle in the central 40%', () => {
    const film = makeFilm([[126, 36], [129, 37]]);
    film.legs[0]!.mode = 'drive';
    film.legs[0]!.vehicle = 'car';
    film.legs[0]!.geometry = [[126, 36], [127, 37], [128, 36], [129, 37]];
    const timeline = buildTimeline(film, viewport);
    const move = moveSegment(timeline);
    const duration = move.end - move.start;
    const first = frameAt(film, timeline, viewport, move.start + duration * 0.2);
    const last = frameAt(film, timeline, viewport, move.start + duration * 0.8);
    const movement = screenOffset(first, last.camera.center, viewport);
    const scroll = Math.max(Math.abs(movement[0]), Math.abs(movement[1]));
    expect(scroll).toBeGreaterThan(0.3);
    let maximumOffset = 0;
    for (let time = move.start; time < move.end; time += 1 / 60) {
      const frame = frameAt(film, timeline, viewport, time);
      const offset = screenOffset(frame, frame.vehicle!.lngLat, viewport);
      maximumOffset = Math.max(maximumOffset, Math.abs(offset[0]), Math.abs(offset[1]));
      expect(Math.abs(offset[0])).toBeLessThanOrEqual(0.2);
      expect(Math.abs(offset[1])).toBeLessThanOrEqual(0.2);
      const extent = projectedPathExtent(frame, film.legs[0]!.geometry, viewport);
      expect(Math.max(extent[0], extent[1])).toBeGreaterThanOrEqual(0.6);
      expect(Math.max(extent[0], extent[1])).toBeLessThanOrEqual(0.72);
    }
    assertContinuous(film);
    process.stdout.write(`Auto follow: ${(scroll * 100).toFixed(3)}% viewport scroll, ${(maximumOffset * 100).toFixed(3)}% maximum vehicle offset at 60fps\n`);
  });
});

it('samples timeline and cached overview frames below 0.05ms for 20 legs × 2,000 points', () => {
  const film = makeFilm(Array.from({ length: 21 }, (_, index): LngLat => [-100 + index, 35]));
  film.legs.forEach((leg: Leg, legIndex) => {
    leg.geometry = Array.from({ length: 2000 }, (_, pointIndex): LngLat => {
      const fraction = pointIndex / 1999;
      return [-100 + legIndex + fraction, 35 + Math.sin(Math.PI * fraction) * 0.2];
    });
  });
  const timeline = buildTimeline(film, viewport);
  const moves = timeline.segments.filter((segment) => segment.kind === 'move');
  let checksum = 0;
  for (let index = 0; index < 2000; index++) {
    const move = moves[index % moves.length]!;
    checksum += frameAt(film, timeline, viewport, move.start + (move.end - move.start) * ((index % 97) + 1) / 99).camera.zoom;
  }
  const samples = 20_000;
  const start = performance.now();
  for (let index = 0; index < samples; index++) {
    const move = moves[index % moves.length]!;
    checksum += frameAt(film, timeline, viewport, move.start + (move.end - move.start) * ((index % 97) + 1) / 99).camera.zoom;
  }
  const average = (performance.now() - start) / samples;
  expect(Number.isFinite(checksum)).toBe(true);
  expect(average).toBeLessThan(0.05);
  process.stdout.write(`frameAt benchmark: ${average.toFixed(6)} ms/frame (${samples.toLocaleString()} samples, 40,000 geometry points)\n`);
  const overlayEdit = { ...film, settings: { ...film.settings, subtitle: 'Overlay-only edit' } };
  overviewFrame(film, viewport);
  for (let index = 0; index < 2000; index++) checksum += overviewFrame(index % 2 ? film : overlayEdit, viewport).camera.zoom;
  const overviewStart = performance.now();
  for (let index = 0; index < samples; index++) {
    checksum += overviewFrame(index % 2 ? film : overlayEdit, viewport).camera.zoom;
  }
  const overviewAverage = (performance.now() - overviewStart) / samples;
  expect(Number.isFinite(checksum)).toBe(true);
  expect(overviewAverage).toBeLessThan(0.05);
  process.stdout.write(`overviewFrame benchmark: ${overviewAverage.toFixed(6)} ms/frame (${samples.toLocaleString()} samples, unchanged stop/leg arrays)\n`);
});
