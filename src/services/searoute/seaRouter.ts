// The lazily loaded chunk: the sea-lane network (scripts/build-searoute.mjs) with the router built over it.
import { landIndexFromTopology, type LandTopology } from './land';
import network from './network.json';
import { SeaRouter } from './router';

export function createSeaRouter(atlas: LandTopology): SeaRouter {
  return new SeaRouter(network, landIndexFromTopology(atlas));
}
