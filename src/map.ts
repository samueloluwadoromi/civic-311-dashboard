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

/** Draws the map and returns a function that shows the points of a view. */
export function createMap(
  city: CityConfig,
  container: HTMLElement,
  onTilesUnavailable: () => void,
): (view: DashboardView) => void {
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

  let shownArea: string | null = null;
  return ({ filters, points }) => {
    markers.clearLayers();
    markers.addLayers(points.map((point) => createMarker(city, point)));

    // Move only when the area changes, so other filters keep the reader's position.
    if (filters.area === shownArea) return;
    const isFirst = shownArea === null;
    if (isFirst) map.invalidateSize({ animate: false });
    shownArea = filters.area;
    if (shownArea !== ALL && points.length > 0) {
      map.fitBounds(new L.LatLngBounds(points.map(({ lat, lng }) => [lat, lng])), {
        padding: [24, 24],
        maxZoom: 14,
        animate,
      });
    } else {
      map.fitBounds(cityBounds, { animate: animate && !isFirst });
    }
  };
}
