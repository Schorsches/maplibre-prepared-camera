// Compile-only check: preparedCamera(map) types map.flyToPC and map.jumpToPC through module augmentation.
import {Map} from 'maplibre-gl';
import {preparedCamera, type TransitionResult} from '../../src/index.js';

declare const map: Map;
const pc = preparedCamera(map, {maxHoldMs: 1500});
const fly: Promise<TransitionResult> = map.flyToPC({center: [13.4, 52.5], zoom: 11, prepared: true, maxHoldMs: 500}, {source: 'search'});
const jump: Promise<TransitionResult> = map.jumpToPC({center: [13.4, 52.5], zoom: 11});
const same: Map = map.flyTo({center: [13.4, 52.5], zoom: 11});
pc.uninstall();
void fly; void jump; void same;
