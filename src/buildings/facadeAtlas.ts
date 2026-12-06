import * as THREE from 'three';

export interface FacadeAtlasBundle {
  albedoMap: THREE.CanvasTexture;
  roughMetalMap: THREE.CanvasTexture;
  windowMaskMap: THREE.CanvasTexture;
  dispose(): void;
}

/**
 * Facade style indices packed into the 4x2 atlas (col = idx % 4, row = floor(idx / 4)):
 *   0: Modern Blue-Glass Skyscraper Curtain Wall
 *   1: Dark Bronze / Charcoal Luxury Supertall
 *   2: Art-Deco Limestone & Vertical Pier Tower
 *   3: Modern White Concrete & Glass Balcony High-Res
 *   4: Warm Terracotta Brick Mid-Rise Apartments
 *   5: Low-Density Suburban House Siding
 *   6: Low-Density Commercial Retail Storefront
 *   7: Industrial Corrugated Cladding & Clerestory
 */
export const FACADE_ATLAS_COLS = 4;
export const FACADE_ATLAS_ROWS = 2;

interface TileStyle {
  wallColor: string;
  trimColor: string;
  glassDayColor: string;
  wallRoughness: number; // 0..255
  wallMetalness: number; // 0..255
  glassRoughness: number;
  glassMetalness: number;
  floors: number;
  cols: number;
  winPadX: number;
  winPadY: number;
  warmthBias: number; // 0 = cool office white-blue, 255 = warm residential amber
  hasSpandrel: boolean;
  hasBalcony: boolean;
  isIndustrial?: boolean;
}

const TILE_STYLES: readonly TileStyle[] = [
  // 0: Blue glass curtain wall
  {
    wallColor: '#56687a',
    trimColor: '#7b91a8',
    glassDayColor: '#233b52',
    wallRoughness: 95,
    wallMetalness: 165,
    glassRoughness: 32,
    glassMetalness: 190,
    floors: 8,
    cols: 6,
    winPadX: 4,
    winPadY: 6,
    warmthBias: 95,
    hasSpandrel: true,
    hasBalcony: false,
  },
  // 1: Dark bronze supertall
  {
    wallColor: '#373538',
    trimColor: '#5c524b',
    glassDayColor: '#262b36',
    wallRoughness: 105,
    wallMetalness: 150,
    glassRoughness: 36,
    glassMetalness: 185,
    floors: 8,
    cols: 5,
    winPadX: 5,
    winPadY: 6,
    warmthBias: 155,
    hasSpandrel: true,
    hasBalcony: false,
  },
  // 2: Art-Deco limestone tower
  {
    wallColor: '#cfc5b4',
    trimColor: '#dfd6c7',
    glassDayColor: '#2e3e4d',
    wallRoughness: 215,
    wallMetalness: 18,
    glassRoughness: 44,
    glassMetalness: 145,
    floors: 8,
    cols: 5,
    winPadX: 11,
    winPadY: 9,
    warmthBias: 185,
    hasSpandrel: false,
    hasBalcony: false,
  },
  // 3: Modern concrete residential tower
  {
    wallColor: '#d7dde3',
    trimColor: '#eef2f6',
    glassDayColor: '#314454',
    wallRoughness: 220,
    wallMetalness: 14,
    glassRoughness: 45,
    glassMetalness: 130,
    floors: 7,
    cols: 4,
    winPadX: 9,
    winPadY: 11,
    warmthBias: 220,
    hasSpandrel: false,
    hasBalcony: true,
  },
  // 4: Urban warm brick mid-rise
  {
    wallColor: '#9c624d',
    trimColor: '#b99c85',
    glassDayColor: '#2b3844',
    wallRoughness: 230,
    wallMetalness: 10,
    glassRoughness: 52,
    glassMetalness: 110,
    floors: 6,
    cols: 4,
    winPadX: 14,
    winPadY: 14,
    warmthBias: 230,
    hasSpandrel: false,
    hasBalcony: false,
  },
  // 5: Low-density suburban cottage/home
  {
    wallColor: '#dfd8cb',
    trimColor: '#f5f2eb',
    glassDayColor: '#364a59',
    wallRoughness: 225,
    wallMetalness: 8,
    glassRoughness: 55,
    glassMetalness: 95,
    floors: 4,
    cols: 4,
    winPadX: 16,
    winPadY: 22,
    warmthBias: 242,
    hasSpandrel: false,
    hasBalcony: false,
  },
  // 6: Low-density commercial retail
  {
    wallColor: '#c7bba8',
    trimColor: '#4a5d70',
    glassDayColor: '#2e4c63',
    wallRoughness: 205,
    wallMetalness: 24,
    glassRoughness: 38,
    glassMetalness: 140,
    floors: 4,
    cols: 4,
    winPadX: 8,
    winPadY: 16,
    warmthBias: 195,
    hasSpandrel: true,
    hasBalcony: false,
  },
  // 7: Industrial corrugated warehouse
  {
    wallColor: '#7a7e82',
    trimColor: '#5a5f64',
    glassDayColor: '#303b45',
    wallRoughness: 175,
    wallMetalness: 110,
    glassRoughness: 70,
    glassMetalness: 95,
    floors: 4,
    cols: 4,
    winPadX: 10,
    winPadY: 36,
    warmthBias: 165,
    hasSpandrel: false,
    hasBalcony: false,
    isIndustrial: true,
  },
];

function deterministicByte(a: number, b: number, c: number): number {
  let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return (h >>> 24) & 0xff;
}

/**
 * Bakes a 1024x1024 4x2 procedural architectural facade atlas (Albedo, Roughness/Metalness,
 * and per-window night illumination Mask) completely on the client with zero network assets.
 */
export function createProceduralFacadeAtlas(maxAnisotropy: number): FacadeAtlasBundle {
  const width = 1024;
  const height = 1024;
  const tileW = width / FACADE_ATLAS_COLS; // 256
  const tileH = height / FACADE_ATLAS_ROWS; // 512

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = width;
  albedoCanvas.height = height;
  const aCtx = albedoCanvas.getContext('2d')!;

  const rmCanvas = document.createElement('canvas');
  rmCanvas.width = width;
  rmCanvas.height = height;
  const rmCtx = rmCanvas.getContext('2d')!;

  const winCanvas = document.createElement('canvas');
  winCanvas.width = width;
  winCanvas.height = height;
  const wCtx = winCanvas.getContext('2d')!;

  // Clear window mask to black (non-emissive walls)
  wCtx.fillStyle = '#000000';
  wCtx.fillRect(0, 0, width, height);

  for (let idx = 0; idx < TILE_STYLES.length; idx++) {
    const style = TILE_STYLES[idx]!;
    const col = idx % FACADE_ATLAS_COLS;
    const row = Math.floor(idx / FACADE_ATLAS_COLS);
    const ox = col * tileW;
    const oy = row * tileH;

    // 1. Base wall background
    aCtx.fillStyle = style.wallColor;
    aCtx.fillRect(ox, oy, tileW, tileH);

    rmCtx.fillStyle = `rgb(255, ${style.wallRoughness}, ${style.wallMetalness})`;
    rmCtx.fillRect(ox, oy, tileW, tileH);

    // Subtle material texture variation (corrugated ribs or masonry horizontal courses)
    if (style.isIndustrial) {
      aCtx.fillStyle = 'rgba(20, 24, 28, 0.14)';
      for (let x = 0; x < tileW; x += 8) {
        aCtx.fillRect(ox + x, oy, 3, tileH);
      }
    } else {
      aCtx.fillStyle = 'rgba(0, 0, 0, 0.045)';
      for (let y = 0; y < tileH; y += 16) {
        aCtx.fillRect(ox, oy + y, tileW, 1);
      }
    }

    // 2. Floor slabs / spandrel bands & individual window panes
    const floorH = tileH / style.floors;
    const bayW = tileW / style.cols;

    for (let f = 0; f < style.floors; f++) {
      const fy = oy + f * floorH;

      if (style.hasSpandrel) {
        aCtx.fillStyle = style.trimColor;
        aCtx.fillRect(ox, fy, tileW, Math.max(4, floorH * 0.16));
      }

      if (style.hasBalcony) {
        aCtx.fillStyle = style.trimColor;
        aCtx.fillRect(ox, fy + floorH - 9, tileW, 9);
      }

      for (let c = 0; c < style.cols; c++) {
        const fx = ox + c * bayW;
        const wx = Math.round(fx + style.winPadX);
        const wy = Math.round(fy + style.winPadY);
        const ww = Math.max(8, Math.round(bayW - style.winPadX * 2));
        const wh = Math.max(10, Math.round(floorH - style.winPadY * 2));

        // Window trim frame
        aCtx.fillStyle = style.trimColor;
        aCtx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);

        // Glass pane daytime color with subtle vertical sky reflection gradient
        const grad = aCtx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, style.glassDayColor);
        grad.addColorStop(1, '#141d29');
        aCtx.fillStyle = grad;
        aCtx.fillRect(wx, wy, ww, wh);

        // Subtle interior curtain/blind variation in daytime albedo
        const roomRand = deterministicByte(idx * 31 + f, c * 17 + idx, 91);
        if (roomRand > 150) {
          aCtx.fillStyle = 'rgba(220, 232, 245, 0.08)';
          aCtx.fillRect(wx, wy, ww, Math.round(wh * 0.45));
        }

        // Smooth metallic glass in Roughness/Metalness map
        rmCtx.fillStyle = `rgb(255, ${style.glassRoughness}, ${style.glassMetalness})`;
        rmCtx.fillRect(wx, wy, ww, wh);

        // Window emission mask:
        // R = 255 (glass), G = unique per-window random byte, B = warmth temperature
        const warmthNoise = deterministicByte(f * 13 + idx, c * 29 + 7, 17);
        const warmth = Math.max(
          0,
          Math.min(255, Math.round(style.warmthBias + (warmthNoise - 128) * 0.45)),
        );
        wCtx.fillStyle = `rgb(255, ${roomRand}, ${warmth})`;
        wCtx.fillRect(wx, wy, ww, wh);
      }
    }
  }

  const configureTex = (
    canvas: HTMLCanvasElement,
    srgb: boolean,
  ): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = Math.min(8, maxAnisotropy);
    tex.needsUpdate = true;
    return tex;
  };

  const albedoMap = configureTex(albedoCanvas, true);
  const roughMetalMap = configureTex(rmCanvas, false);
  const windowMaskMap = configureTex(winCanvas, false);

  return {
    albedoMap,
    roughMetalMap,
    windowMaskMap,
    dispose: () => {
      albedoMap.dispose();
      roughMetalMap.dispose();
      windowMaskMap.dispose();
    },
  };
}
