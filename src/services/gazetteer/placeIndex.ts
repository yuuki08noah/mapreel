// The lazily loaded chunk: the place data together with the index built over it.
import data from './places.json';
import { buildGazetteerIndex } from './searchIndex';

export const gazetteerIndex = buildGazetteerIndex(data);
