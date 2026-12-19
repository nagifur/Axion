// Room art with its level palette applied (see src/lib/sim/rooms/roomArt.ts). Built as static
// PNGs; `astro dev` repaints on request, so palettes.json edits show up on reload.
import path from 'node:path';
import { loadFacility, SIM_ASSETS_DIR } from '../../../../lib/sim/rooms/roomLoader';
import { encodePng, paintArtLayer, paintedLayers, type PaintedLayer } from '../../../../lib/sim/rooms/roomArt';
import { ROOM_PALETTES } from '../../../../lib/sim/rooms/roomPalettes';

export async function getStaticPaths() {
  return paintedLayers(await loadFacility()).map((layer) => ({
    params: { room: layer.room, palette: layer.palette, layer: layer.file.replace(/\.png$/, '') },
    props: { layer },
  }));
}

export async function GET({ props }: { props: { layer: PaintedLayer } }) {
  const { room, file, palette } = props.layer;
  const painted = await paintArtLayer(path.join(SIM_ASSETS_DIR, 'rooms', room), file, ROOM_PALETTES.get(palette)!);
  return new Response(new Uint8Array(await encodePng(painted)), { headers: { 'Content-Type': 'image/png' } });
}
