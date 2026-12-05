import {
  HEIGHTFIELD_RESOLUTION,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../core/constants';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// Standard PNG IEEE 802.3 CRC32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, length = bytes.length - start): number {
  let c = 0xffffffff;
  for (let i = start; i < start + length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32BE(data: Uint8Array, offset: number): number {
  return (
    ((data[offset]! << 24) |
      (data[offset + 1]! << 16) |
      (data[offset + 2]! << 8) |
      data[offset + 3]!) >>>
    0
  );
}

function writeU32BE(data: Uint8Array, offset: number, value: number): void {
  data[offset] = (value >>> 24) & 0xff;
  data[offset + 1] = (value >>> 16) & 0xff;
  data[offset + 2] = (value >>> 8) & 0xff;
  data[offset + 3] = value & 0xff;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

async function zlibInflate(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const payload = new Uint8Array(compressed.byteLength);
  payload.set(compressed);
  void writer.write(payload);
  void writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const payload = new Uint8Array(raw.byteLength);
  payload.set(raw);
  void writer.write(payload);
  void writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

export interface DecodedHeightmapResult {
  heights: Float32Array;
  resolution: number;
  sourceWidth: number;
  sourceHeight: number;
  sourceBitDepth: number;
}

export interface HeightmapImportOptions {
  targetResolution?: number;
  minElevationMeters?: number;
  maxElevationMeters?: number;
}

/**
 * Decodes a 16-bit (or 8-bit fallback) PNG heightmap directly from raw bytes without canvas
 * 8-bit truncation, supporting standard 1081x1081 Cities: Skylines DEMs and arbitrary sizes.
 */
export async function decodePngHeightmap(
  pngBytes: Uint8Array,
  options: HeightmapImportOptions = {},
): Promise<DecodedHeightmapResult> {
  const targetResolution = options.targetResolution ?? HEIGHTFIELD_RESOLUTION;
  const minElevation = options.minElevationMeters ?? MIN_ELEVATION_METERS;
  const maxElevation = options.maxElevationMeters ?? MAX_ELEVATION_METERS;

  if (pngBytes.length < 33) {
    throw new Error('File is too small to be a valid PNG.');
  }
  for (let i = 0; i < 8; i++) {
    if (pngBytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature. Please select a .png heightmap file.');
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Uint8Array[] = [];

  let pos = 8;
  while (pos + 12 <= pngBytes.length) {
    const chunkLen = readU32BE(pngBytes, pos);
    const type = String.fromCharCode(
      pngBytes[pos + 4]!,
      pngBytes[pos + 5]!,
      pngBytes[pos + 6]!,
      pngBytes[pos + 7]!,
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > pngBytes.length) {
      throw new Error(`Truncated PNG chunk "${type}".`);
    }

    if (type === 'IHDR') {
      width = readU32BE(pngBytes, dataStart);
      height = readU32BE(pngBytes, dataStart + 4);
      bitDepth = pngBytes[dataStart + 8]!;
      colorType = pngBytes[dataStart + 9]!;
      interlace = pngBytes[dataStart + 12]!;
    } else if (type === 'IDAT') {
      idatChunks.push(pngBytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    pos = dataEnd + 4;
  }

  if (width <= 1 || height <= 1) {
    throw new Error('PNG heightmap has invalid dimensions.');
  }
  if (interlace !== 0) {
    throw new Error('Interlaced (Adam7) PNGs are not supported. Export a non-interlaced PNG.');
  }
  if (bitDepth !== 8 && bitDepth !== 16) {
    throw new Error(`Unsupported PNG bit depth (${bitDepth}). Use 16-bit or 8-bit grayscale/RGB.`);
  }

  let channels = 0;
  switch (colorType) {
    case 0:
      channels = 1; // Grayscale
      break;
    case 2:
      channels = 3; // RGB
      break;
    case 4:
      channels = 2; // Grayscale + Alpha
      break;
    case 6:
      channels = 4; // RGBA
      break;
    default:
      throw new Error(
        `Unsupported PNG color type (${colorType}). Export as 16-bit Grayscale or RGB PNG.`,
      );
  }

  // Concatenate IDAT zlib streams
  const totalIdatLen = idatChunks.reduce((acc, c) => acc + c.length, 0);
  const compressed = new Uint8Array(totalIdatLen);
  let writeOffset = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, writeOffset);
    writeOffset += chunk.length;
  }

  const inflated = await zlibInflate(compressed);
  const bytesPerSample = bitDepth / 8;
  const bytesPerPixel = channels * bytesPerSample;
  const stride = width * bytesPerPixel;
  const expectedLen = height * (stride + 1);
  if (inflated.length < expectedLen) {
    throw new Error('Decompressed PNG image data is incomplete.');
  }

  // Unfilter scanlines
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const srcRowStart = y * (stride + 1);
    const filterType = inflated[srcRowStart]!;
    const dstRowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const raw = inflated[srcRowStart + 1 + x]!;
      const left = x >= bytesPerPixel ? pixels[dstRowStart + x - bytesPerPixel]! : 0;
      const up = y > 0 ? pixels[prevRowStart + x]! : 0;
      const upLeft =
        y > 0 && x >= bytesPerPixel ? pixels[prevRowStart + x - bytesPerPixel]! : 0;

      let recon = raw;
      if (filterType === 1) {
        recon = (raw + left) & 0xff;
      } else if (filterType === 2) {
        recon = (raw + up) & 0xff;
      } else if (filterType === 3) {
        recon = (raw + ((left + up) >> 1)) & 0xff;
      } else if (filterType === 4) {
        recon = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      } else if (filterType !== 0) {
        throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
      pixels[dstRowStart + x] = recon;
    }
  }

  // Extract normalized [0..1] elevation field at source resolution
  const srcNorm = new Float32Array(width * height);
  const maxVal = bitDepth === 16 ? 65535 : 255;

  for (let y = 0; y < height; y++) {
    const rowByte = y * stride;
    for (let x = 0; x < width; x++) {
      const pByte = rowByte + x * bytesPerPixel;
      let norm = 0;
      if (channels === 1 || channels === 2) {
        const sample =
          bitDepth === 16
            ? (pixels[pByte]! << 8) | pixels[pByte + 1]!
            : pixels[pByte]!;
        norm = sample / maxVal;
      } else {
        const r =
          bitDepth === 16
            ? ((pixels[pByte]! << 8) | pixels[pByte + 1]!) / maxVal
            : pixels[pByte]! / maxVal;
        const g =
          bitDepth === 16
            ? ((pixels[pByte + 2]! << 8) | pixels[pByte + 3]!) / maxVal
            : pixels[pByte + 1]! / maxVal;
        const b =
          bitDepth === 16
            ? ((pixels[pByte + 4]! << 8) | pixels[pByte + 5]!) / maxVal
            : pixels[pByte + 2]! / maxVal;
        norm = r * 0.299 + g * 0.587 + b * 0.114;
      }
      srcNorm[y * width + x] = norm;
    }
  }

  // Bilinearly resample into targetResolution x targetResolution Float32Array in world meters
  const heights = new Float32Array(targetResolution * targetResolution);
  const elevSpan = maxElevation - minElevation;

  for (let tz = 0; tz < targetResolution; tz++) {
    const fy = (tz / (targetResolution - 1)) * (height - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(height - 1, y0 + 1);
    const ty = fy - y0;

    for (let tx = 0; tx < targetResolution; tx++) {
      const fx = (tx / (targetResolution - 1)) * (width - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(width - 1, x0 + 1);
      const txf = fx - x0;

      const s00 = srcNorm[y0 * width + x0]!;
      const s10 = srcNorm[y0 * width + x1]!;
      const s01 = srcNorm[y1 * width + x0]!;
      const s11 = srcNorm[y1 * width + x1]!;

      const normVal =
        (s00 + (s10 - s00) * txf) * (1 - ty) + (s01 + (s11 - s01) * txf) * ty;

      heights[tz * targetResolution + tx] = minElevation + normVal * elevSpan;
    }
  }

  return {
    heights,
    resolution: targetResolution,
    sourceWidth: width,
    sourceHeight: height,
    sourceBitDepth: bitDepth,
  };
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const checksum = crc32(out, 4, 4 + data.length);
  writeU32BE(out, 8 + data.length, checksum);
  return out;
}

/**
 * Encodes a Float32Array heightfield into a true lossless 16-bit single-channel grayscale PNG
 * compatible with Cities: Skylines, QGIS, Photoshop, and round-trip re-importing.
 */
export async function encodeHeightmapTo16BitPng(
  heights: Float32Array,
  resolution: number,
  minElevationMeters = MIN_ELEVATION_METERS,
  maxElevationMeters = MAX_ELEVATION_METERS,
): Promise<Uint8Array> {
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, resolution);
  writeU32BE(ihdr, 4, resolution);
  ihdr[8] = 16; // 16-bit depth
  ihdr[9] = 0; // Grayscale
  ihdr[10] = 0; // Deflate compression
  ihdr[11] = 0; // Adaptive filtering
  ihdr[12] = 0; // No interlace

  const stride = resolution * 2;
  const rawScanlines = new Uint8Array(resolution * (stride + 1));
  const invSpan = 1 / Math.max(1e-5, maxElevationMeters - minElevationMeters);

  for (let y = 0; y < resolution; y++) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    const hRow = y * resolution;

    for (let x = 0; x < resolution; x++) {
      const norm = Math.max(0, Math.min(1, (heights[hRow + x]! - minElevationMeters) * invSpan));
      const u16 = Math.round(norm * 65535);
      const byteOff = rowStart + 1 + x * 2;
      rawScanlines[byteOff] = (u16 >>> 8) & 0xff;
      rawScanlines[byteOff + 1] = u16 & 0xff;
    }
  }

  const deflated = await zlibDeflate(rawScanlines);

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', deflated);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const totalLen = PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const png = new Uint8Array(totalLen);
  let offset = 0;
  png.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(iendChunk, offset);

  return png;
}
