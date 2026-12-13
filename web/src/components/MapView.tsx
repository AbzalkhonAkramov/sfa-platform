import 'leaflet/dist/leaflet.css';
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, useMapEvents } from 'react-leaflet';

export type MapPoint = { id: string; lat: number; lng: number; label: string; color?: string; sub?: string };

const CENTER: [number, number] = [41.0, 71.67];

function ClickHandler({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

export function MapView({ points = [], track, height = 520, onPick, zoom = 11 }: { points?: MapPoint[]; track?: [number, number][]; height?: number; onPick?: (lat: number, lng: number) => void; zoom?: number }) {
  const center: [number, number] = points.length === 1 ? [points[0].lat, points[0].lng] : CENTER;
  return (
    <div className="map" style={{ height }}>
      <MapContainer center={center} zoom={zoom} style={{ height: '100%', width: '100%' }} scrollWheelZoom>
        <TileLayer attribution="&copy; OpenStreetMap" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {onPick && <ClickHandler onPick={onPick} />}
        {track && track.length > 1 && <Polyline positions={track} pathOptions={{ color: '#3b4fd9', weight: 3 }} />}
        {points.map((p) => (
          <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={7} pathOptions={{ color: '#fff', weight: 2, fillColor: p.color ?? '#3b4fd9', fillOpacity: 1 }}>
            <Popup>
              <strong>{p.label}</strong>
              {p.sub && <div>{p.sub}</div>}
            </Popup>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
