import { MAX_ELEVATION_METERS, MIN_ELEVATION_METERS } from '../core/constants';
import { buildNormalSplatBuffer } from '../map/heightfield';
import { computeMapStats } from '../map/mapGenerator';
import type {
  BiomeId,
  GeneratedMapData,
  MapPresetId,
  WaterSourceSpec,
} from '../map/types';

import type { PloppableInstance } from '../buildings/ploppables';
import type { SerializedRoadGraph } from '../network/roadGraph';
import type { SerializedZoneAssignments } from '../zoning/zoneGrid';

const MAGIC = 0x504d5343; // 'CSMP' in little-endian
const FORMAT_VERSION = 4;

export interface CsMapManifest {
  version: number;
  name: string;
  seed: string;
  preset: MapPresetId;
  biome: BiomeId;
  seaLevel: number;
  erosionStrength: number;
  resolution: number;
  resourceResolution: number;
  waterResolution: number;
  minElevation: number;
  maxElevation: number;
  waterSources: WaterSourceSpec[];
  savedAt: string;
}

export interface CsMapPayload {
  manifest: CsMapManifest;
  heights: Float32Array;
  resources: Uint8Array;
  waterData: Float32Array;
  packedTrees: Float32Array;
  roadGraph?: SerializedRoadGraph;
  zones?: SerializedZoneAssignments;
  ploppables?: PloppableInstance[];
}

export interface DecodedCsMap {
  manifest: CsMapManifest;
  mapData: GeneratedMapData;
  packedTrees: Float32Array;
  roadGraph: SerializedRoadGraph | null;
  zones: SerializedZoneAssignments | null;
  ploppables: PloppableInstance[];
}

async function gzipCompress(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  void writer.write(copy);
  void writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function gzipDecompress(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy);
  void writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Serializes a complete City Planner map (metadata, 16-bit quantized heightfield,
 * natural resources, dynamic hydrology snapshot, and tree instances) into a gzipped .csmap bundle.
 */
export async function serializeCsMap(payload: CsMapPayload): Promise<Uint8Array> {
  const { manifest, heights, resources, waterData, packedTrees, roadGraph, zones, ploppables } = payload;
  const minElev = manifest.minElevation ?? MIN_ELEVATION_METERS;
  const maxElev = manifest.maxElevation ?? MAX_ELEVATION_METERS;
  const invSpan = 1 / Math.max(1e-5, maxElev - minElev);

  const manifestBytes = new TextEncoder().encode(
    JSON.stringify({
      ...manifest,
      version: FORMAT_VERSION,
      minElevation: minElev,
      maxElevation: maxElev,
    }),
  );

  // Quantize heights to lossless 16-bit (< 1cm step across 576m range)
  const heightsU16 = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    const norm = Math.max(0, Math.min(1, (heights[i]! - minElev) * invSpan));
    heightsU16[i] = Math.round(norm * 65535);
  }

  const heightsBytes = new Uint8Array(heightsU16.buffer, heightsU16.byteOffset, heightsU16.byteLength);
  const waterBytes = new Uint8Array(waterData.buffer, waterData.byteOffset, waterData.byteLength);
  const treeBytes = new Uint8Array(
    packedTrees.buffer,
    packedTrees.byteOffset,
    packedTrees.byteLength,
  );
  const roadBytes = new TextEncoder().encode(
    JSON.stringify(roadGraph ?? { nextNodeId: 1, nextSegmentId: 1, nodes: [], segments: [] }),
  );
  const zoneBytes = new TextEncoder().encode(JSON.stringify(zones ?? { entries: [] }));
  const plopBytes = new TextEncoder().encode(JSON.stringify(ploppables ?? []));

  // Header (8B) + 8 length-prefixed sections (8 * 4B) + section payloads
  const totalBytes =
    8 +
    32 +
    manifestBytes.byteLength +
    heightsBytes.byteLength +
    resources.byteLength +
    waterBytes.byteLength +
    treeBytes.byteLength +
    roadBytes.byteLength +
    zoneBytes.byteLength +
    plopBytes.byteLength;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  let off = 0;

  view.setUint32(off, MAGIC, true);
  off += 4;
  view.setUint32(off, FORMAT_VERSION, true);
  off += 4;

  const writeSection = (bytes: Uint8Array) => {
    view.setUint32(off, bytes.byteLength, true);
    off += 4;
    out.set(bytes, off);
    off += bytes.byteLength;
  };

  writeSection(manifestBytes);
  writeSection(heightsBytes);
  writeSection(resources);
  writeSection(waterBytes);
  writeSection(treeBytes);
  writeSection(roadBytes);
  writeSection(zoneBytes);
  writeSection(plopBytes);

  return gzipCompress(out);
}

/**
 * Deserializes a gzipped .csmap bundle back into full terrain, water, resources, and trees.
 */
export async function deserializeCsMap(compressedBytes: Uint8Array): Promise<DecodedCsMap> {
  const startMs = performance.now();
  const raw = await gzipDecompress(compressedBytes);
  if (raw.byteLength < 28) {
    throw new Error('Corrupt or truncated .csmap file.');
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let off = 0;

  const magic = view.getUint32(off, true);
  off += 4;
  if (magic !== MAGIC) {
    throw new Error('Invalid .csmap header magic. Expected a City Planner .csmap file.');
  }

  const version = view.getUint32(off, true);
  off += 4;
  if (version < 1 || version > FORMAT_VERSION) {
    throw new Error(`Unsupported .csmap schema version (${version}).`);
  }

  const readSection = (): Uint8Array => {
    if (off + 4 > raw.byteLength) {
      throw new Error('Unexpected EOF reading .csmap section header.');
    }
    const len = view.getUint32(off, true);
    off += 4;
    if (off + len > raw.byteLength) {
      throw new Error('Unexpected EOF reading .csmap section payload.');
    }
    const slice = raw.slice(off, off + len);
    off += len;
    return slice;
  };

  const manifestBytes = readSection();
  const heightsBytes = readSection();
  const resourcesBytes = readSection();
  const waterBytes = readSection();
  const treeBytes = readSection();
  const roadBytes = version >= 2 && off < raw.byteLength ? readSection() : null;
  const zoneBytes = version >= 3 && off < raw.byteLength ? readSection() : null;
  const plopBytes = version >= 4 && off < raw.byteLength ? readSection() : null;

  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as CsMapManifest;
  const roadGraph = roadBytes
    ? (JSON.parse(new TextDecoder().decode(roadBytes)) as SerializedRoadGraph)
    : null;
  const zones = zoneBytes
    ? (JSON.parse(new TextDecoder().decode(zoneBytes)) as SerializedZoneAssignments)
    : null;
  const ploppables = plopBytes
    ? (JSON.parse(new TextDecoder().decode(plopBytes)) as PloppableInstance[])
    : [];

  const heightsU16 = new Uint16Array(
    heightsBytes.buffer,
    heightsBytes.byteOffset,
    heightsBytes.byteLength / 2,
  );
  const heights = new Float32Array(heightsU16.length);
  const span = manifest.maxElevation - manifest.minElevation;
  for (let i = 0; i < heightsU16.length; i++) {
    heights[i] = manifest.minElevation + (heightsU16[i]! / 65535) * span;
  }

  const resources = new Uint8Array(resourcesBytes);
  const waterData = new Float32Array(
    waterBytes.buffer,
    waterBytes.byteOffset,
    waterBytes.byteLength / 4,
  );
  const packedTrees = new Float32Array(
    treeBytes.buffer,
    treeBytes.byteOffset,
    treeBytes.byteLength / 4,
  );

  const normalSplat = buildNormalSplatBuffer(heights, manifest.resolution);
  const stats = computeMapStats(
    heights,
    manifest.resolution,
    manifest.seaLevel,
    waterData,
    manifest.waterResolution,
    performance.now() - startMs,
  );

  return {
    manifest,
    mapData: {
      resolution: manifest.resolution,
      waterResolution: manifest.waterResolution,
      resourceResolution: manifest.resourceResolution,
      seaLevel: manifest.seaLevel,
      heights,
      normalSplat,
      resources,
      waterData,
      waterSources: manifest.waterSources,
      stats,
    },
    packedTrees,
    roadGraph,
    zones,
    ploppables,
  };
}
