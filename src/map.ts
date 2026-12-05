import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MarkerClusterGroup, type MarkerCluster } from 'leaflet.markercluster';
import { ALL, type MapPoint } from './aggregate.ts';
import { settings, type CityConfig } from './config.ts';
import { formatCount, formatDay } from './format.ts';
import type { DashboardView } from './state.ts';

const pointIcon = new L.DivIcon({ className: 'map-point', iconSize: [24, 24] });

function clusterIcon(cluster: MarkerCluster): L.DivIcon {
  const count = cluster.getChildCount();
  const size = count < 10 ? 32 : count < 100 ? 40 : 48;
  return new L.DivIcon({
    className: 'map-cluster',
    html: formatCount(count),
    iconSize: [size, size],
  });
}

function createMarker(city: CityConfig, point: MapPoint): L.Marker {
  const area = city.areas.find(({ value }) => value === point.area)?.label;
  const place = [area, formatDay(point.day)].filter(Boolean).join(', ');
  // Leaflet makes the title the accessible name of the marker, which is a button.
  const marker = new L.Marker([point.lat, point.lng], {
    icon: pointIcon,
    title: `${point.complaint_type}, ${place}`,
  });
  return marker.bindPopup(() => {
    const content = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = point.complaint_type;
    content.append(name, document.createElement('br'), place);
    return content;
  });
}

/** Draws the map. `show` puts the points of a view on it. */
export function createMap(
  city: CityConfig,
  container: HTMLElement,
  onTilesUnavailable: () => void,
): { show: (view: DashboardView) => void; resize: (change: () => void) => void } {
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { south, west, north, east } = city.bounds;
  const cityBounds = new L.LatLngBounds([south, west], [north, east]);
  const map = new L.Map(container, {
    // Half steps, so that a city fills the map instead of just missing the next zoom level.
    zoomSnap: 0.5,
    // Scrolling the page must not get stuck on the map: use the buttons or keys to zoom,
    // and two fingers to move it on a touch screen.
    scrollWheelZoom: false,
    dragging: !matchMedia('(pointer: coarse)').matches,
    zoomAnimation: animate,
    fadeAnimation: animate,
    markerZoomAnimation: animate,
    inertia: animate,
  });
  map.fitBounds(cityBounds);
  new L.TileLayer(settings.tileUrl, { attribution: settings.tileAttribution, maxZoom: 19 })
    .on('tileerror', onTilesUnavailable)
    .addTo(map);

  // The default credit includes a flag image. Plain text is enough.
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

  // Leaflet only listens for Escape while the map itself has focus, not one of its markers.
  container.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') map.closePopup();
  });

  // Leaflet moves a marker with the focus into the map, but leaves it under the zoom buttons or the credit.
  container.addEventListener('focusin', ({ target }) => {
    if (!(target instanceof HTMLElement) || !target.matches('.leaflet-marker-icon')) return;
    const marker = target.getBoundingClientRect();
    const box = container.getBoundingClientRect();
    const sizeOf = (selector: string) => container.querySelector(selector)?.getBoundingClientRect();
    const margin = 8;
    // The button to expand the map lies over its top edge.
    const button = container.parentElement?.querySelector('button')?.getBoundingClientRect();
    const top = (button?.bottom ?? box.top) + margin;
    const left = box.left + (sizeOf('.leaflet-control-zoom')?.width ?? 0) + 2 * margin;
    const bottom = box.bottom - (sizeOf('.leaflet-control-attribution')?.height ?? 0) - margin;
    const offset = new L.Point(
      Math.min(0, marker.left - left) || Math.max(0, marker.right - box.right + margin),
      Math.min(0, marker.top - top) || Math.max(0, marker.bottom - bottom),
    );
    if (offset.x !== 0 || offset.y !== 0) map.panBy(offset, { animate });
  });

  const markers = new MarkerClusterGroup({
    iconCreateFunction: clusterIcon,
    clusterLabel: (cluster) => `${formatCount(cluster.getChildCount())} sampled requests, zoom in`,
    showCoverageOnHover: false,
    maxClusterRadius: 60,
  });
  // The plugin runs on Leaflet 1.9, but its type declarations extend the classes of Leaflet 2.
  map.addLayer(markers as unknown as L.Layer);

  // The map's box grows and shrinks with the cards beside it.
  new ResizeObserver(() => map.invalidateSize({ animate: false })).observe(container);

  // Leaflet ignores every move while a zoom is running, and starts a zoom on the next frame.
  // So wait for that frame, and then for the end of the zoom.
  let isZooming = false;
  map.on('zoomanim', () => {
    isZooming = true;
  });
  map.on('zoomend', () => {
    isZooming = false;
  });
  const whenStill = (move: () => void) =>
    requestAnimationFrame(() => {
      if (isZooming) map.once('zoomend', move);
      else move();
    });

  /** What the map was last moved to, with the room around it and how closely it may zoom in. */
  let shown = { bounds: cityBounds, padding: 0, maxZoom: Infinity };
  const zoomToFit = () =>
    Math.min(
      // Leaflet takes the padding of both sides together here.
      map.getBoundsZoom(shown.bounds, false, new L.Point(2 * shown.padding, 2 * shown.padding)),
      shown.maxZoom,
    );

  let shownArea: string | null = null;
  const moveTo = ({ filters, points }: DashboardView) => {
    if (shownArea === null) map.invalidateSize({ animate: false });
    shownArea = filters.area;
    shown =
      shownArea !== ALL && points.length > 0
        ? {
            bounds: new L.LatLngBounds(points.map(({ lat, lng }) => [lat, lng])),
            padding: 24,
            maxZoom: 14,
          }
        : { bounds: cityBounds, padding: 0, maxZoom: Infinity };
    map.fitBounds(shown.bounds, {
      padding: [shown.padding, shown.padding],
      maxZoom: shown.maxZoom,
      animate: false,
    });
  };

  let latest: DashboardView | null = null;
  const show = (view: DashboardView) => {
    latest = view;
    whenStill(() => {
      if (view !== latest) return; // A newer view is on its way.
      markers.clearLayers();
      // Move only when the area changes, so other filters keep the reader's position.
      // Move first, or the new markers would regroup and fade in right away.
      if (view.filters.area !== shownArea) moveTo(view);
      markers.addLayers(view.points.map((point) => createMarker(city, point)));
    });
  };

  /** Runs a change of the map's size and zooms along, around the place the reader was looking at. */
  const resize = (change: () => void) =>
    whenStill(() => {
      const center = map.getCenter();
      const before = zoomToFit();
      change();
      map.invalidateSize({ animate: false });
      map.setView(center, map.getZoom() + zoomToFit() - before, { animate: false });
    });

  return { show, resize };
}
