import * as THREE from "three";
import { BED_OUTER_RADIUS_MM } from "./bedPlatformTexture";

const MIN_VISIBLE_BED_THICKNESS_MM = 3.2;
const FALLBACK_BED_THICKNESS_MM = 2.6;

export const BED_SURFACE_MATERIAL_INDEX = 0;
export const BED_BODY_MATERIAL_INDEX = 1;

/** Keep the printed artwork on upward-facing flat faces only. */
function groupBedFacesByMaterial(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const count = index?.count ?? position.count;
  const surfaceIndices: number[] = [];
  const bodyIndices: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let offset = 0; offset < count; offset += 3) {
    const ia = index ? index.getX(offset) : offset;
    const ib = index ? index.getX(offset + 1) : offset + 1;
    const ic = index ? index.getX(offset + 2) : offset + 2;
    a.fromBufferAttribute(position, ia);
    b.fromBufferAttribute(position, ib).sub(a);
    c.fromBufferAttribute(position, ic).sub(a);
    normal.crossVectors(b, c).normalize();
    const target = normal.z > 0.999 ? surfaceIndices : bodyIndices;
    target.push(ia, ib, ic);
  }

  // Batch each material into one draw call, including unordered native STL faces.
  geometry.setIndex(surfaceIndices.concat(bodyIndices));
  geometry.clearGroups();
  if (surfaceIndices.length > 0) {
    geometry.addGroup(0, surfaceIndices.length, BED_SURFACE_MATERIAL_INDEX);
  }
  if (bodyIndices.length > 0) {
    geometry.addGroup(surfaceIndices.length, bodyIndices.length, BED_BODY_MATERIAL_INDEX);
  }
}

/** The underside and rim have no artwork, even when viewed from below. */
export function createBedPlatformMesh(geometry: THREE.BufferGeometry) {
  const surface = new THREE.MeshStandardMaterial({
    roughness: 0.68,
    metalness: 0.12,
    side: THREE.FrontSide,
  });
  const body = new THREE.MeshStandardMaterial({
    roughness: 0.68,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });
  return new THREE.Mesh(geometry, [surface, body]);
}

export interface BedPreviewCameraPose {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  fitDistance: number;
}

interface NativeBedGeometryLoader {
  load: (
    url: string,
    onLoad: (geometry: THREE.BufferGeometry) => void,
    onProgress?: (event: ProgressEvent<EventTarget>) => void,
    onError?: (error: unknown) => void,
  ) => void;
  parse: (bytes: ArrayBuffer) => THREE.BufferGeometry;
}

interface LoadNativeBedGeometrySourceOptions {
  desktopModelReader?: (
    deviceProfileId: string,
  ) => Promise<ArrayBuffer | Uint8Array | null>;
  deviceProfileId: string;
  loader: NativeBedGeometryLoader;
  modelUrl: string;
}

function copyToArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Load STL geometry through the guarded desktop bridge or the browser URL. */
export async function loadNativeBedGeometrySource({
  desktopModelReader,
  deviceProfileId,
  loader,
  modelUrl,
}: LoadNativeBedGeometrySourceOptions): Promise<THREE.BufferGeometry | null> {
  if (desktopModelReader) {
    const bytes = await desktopModelReader(deviceProfileId);
    return bytes ? loader.parse(copyToArrayBuffer(bytes)) : null;
  }
  return new Promise((resolve, reject) => {
    loader.load(modelUrl, resolve, undefined, reject);
  });
}

/** Frame an empty plate from a restrained oblique angle that reveals its rim. */
export function computeBedPreviewCameraPose(
  widthMm: number,
  heightMm: number,
  fovDeg: number,
): BedPreviewCameraPose {
  const radius = (Math.hypot(widthMm, heightMm) / 2) * 1.04;
  const halfFovRadians = (fovDeg * Math.PI) / 360;
  const fitDistance = (radius / Math.sin(halfFovRadians)) * 1.2;
  return {
    position: [0, -fitDistance * 0.42, fitDistance * 0.91],
    target: [0, 0, 0],
    fitDistance,
  };
}

/** Create an irregular plate outline with a rear locator tab. */
function createIrregularBedShape(
  widthMm: number,
  heightMm: number,
  radius: number = BED_OUTER_RADIUS_MM,
): THREE.Shape {
  const halfWidth = widthMm / 2;
  const halfHeight = heightMm / 2;
  const cornerRadius = Math.min(radius, halfWidth, halfHeight);
  const halfTabWidth = Math.min(28, widthMm * 0.14);
  const tabDepth = Math.min(11, heightMm * 0.06);

  const shape = new THREE.Shape();
  shape.moveTo(-halfWidth + cornerRadius, -halfHeight);
  shape.lineTo(halfWidth - cornerRadius, -halfHeight);
  shape.quadraticCurveTo(
    halfWidth,
    -halfHeight,
    halfWidth,
    -halfHeight + cornerRadius,
  );
  shape.lineTo(halfWidth, halfHeight - cornerRadius);
  shape.quadraticCurveTo(
    halfWidth,
    halfHeight,
    halfWidth - cornerRadius,
    halfHeight,
  );
  shape.lineTo(halfTabWidth, halfHeight);
  shape.lineTo(halfTabWidth, halfHeight + tabDepth - 2);
  shape.quadraticCurveTo(
    halfTabWidth,
    halfHeight + tabDepth,
    halfTabWidth - 2,
    halfHeight + tabDepth,
  );
  shape.lineTo(-halfTabWidth + 2, halfHeight + tabDepth);
  shape.quadraticCurveTo(
    -halfTabWidth,
    halfHeight + tabDepth,
    -halfTabWidth,
    halfHeight + tabDepth - 2,
  );
  shape.lineTo(-halfTabWidth, halfHeight);
  shape.lineTo(-halfWidth + cornerRadius, halfHeight);
  shape.quadraticCurveTo(
    -halfWidth,
    halfHeight,
    -halfWidth,
    halfHeight - cornerRadius,
  );
  shape.lineTo(-halfWidth, -halfHeight + cornerRadius);
  shape.quadraticCurveTo(
    -halfWidth,
    -halfHeight,
    -halfWidth + cornerRadius,
    -halfHeight,
  );

  return shape;
}

function centerGeometryAndMapTopUv(
  geometry: THREE.BufferGeometry,
  printableWidthMm: number,
  printableHeightMm: number,
): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  let bounds = geometry.boundingBox;
  if (!bounds) return geometry;

  const size = new THREE.Vector3();
  bounds.getSize(size);
  if (size.x <= 0 || size.y <= 0) return geometry;

  const resolvePrintableCenter = (
    minimum: number,
    maximum: number,
    printableSize: number,
  ): number => {
    const halfSize = printableSize / 2;
    const tolerance = Math.max(0.5, printableSize * 0.01);
    const contains = (start: number, end: number) =>
      minimum <= start + tolerance && maximum >= end - tolerance;
    const containsCenteredArea = contains(-halfSize, halfSize);
    const containsPositiveArea = contains(0, printableSize);
    if (containsCenteredArea !== containsPositiveArea) {
      return containsCenteredArea ? 0 : halfSize;
    }
    return (minimum + maximum) / 2;
  };
  const printableCenterX = resolvePrintableCenter(
    bounds.min.x,
    bounds.max.x,
    printableWidthMm,
  );
  const printableCenterY = resolvePrintableCenter(
    bounds.min.y,
    bounds.max.y,
    printableHeightMm,
  );
  geometry.translate(
    -printableCenterX,
    -printableCenterY,
    -bounds.max.z,
  );
  geometry.computeBoundingBox();
  bounds = geometry.boundingBox;
  if (!bounds) return geometry;

  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const width = Math.max(Number.EPSILON, printableWidthMm);
  const height = Math.max(Number.EPSILON, printableHeightMm);
  for (let index = 0; index < position.count; index += 1) {
    uv[index * 2] = position.getX(index) / width + 0.5;
    uv[index * 2 + 1] = position.getY(index) / height + 0.5;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  groupBedFacesByMaterial(geometry);
  return geometry;
}

/** Prepare a native slicer STL for Lumina's centered, top-facing scene. */
export function prepareNativeBedGeometry(
  source: THREE.BufferGeometry,
  printableWidthMm: number,
  printableHeightMm: number,
): THREE.BufferGeometry {
  const geometry = source.clone();
  geometry.computeBoundingBox();
  const initialBounds = geometry.boundingBox;
  if (!initialBounds) return geometry;

  const initialSize = new THREE.Vector3();
  initialBounds.getSize(initialSize);
  if (initialSize.x < initialSize.y && initialSize.x < initialSize.z) {
    geometry.rotateY(Math.PI / 2);
  } else if (initialSize.y < initialSize.x && initialSize.y < initialSize.z) {
    geometry.rotateX(Math.PI / 2);
  }

  geometry.computeBoundingBox();
  const orientedBounds = geometry.boundingBox;
  if (!orientedBounds) return geometry;
  const orientedSize = new THREE.Vector3();
  orientedBounds.getSize(orientedSize);
  if (
    orientedSize.z > Number.EPSILON &&
    orientedSize.z < MIN_VISIBLE_BED_THICKNESS_MM
  ) {
    geometry.scale(1, 1, MIN_VISIBLE_BED_THICKNESS_MM / orientedSize.z);
  }

  return centerGeometryAndMapTopUv(
    geometry,
    printableWidthMm,
    printableHeightMm,
  );
}

/** Create a dimensional irregular fallback when a registry STL is unavailable. */
export function createFallbackBedGeometry(
  widthMm: number,
  heightMm: number,
): THREE.BufferGeometry {
  const body = createIrregularBedShape(widthMm, heightMm);
  const geometry = new THREE.ExtrudeGeometry(body, {
    depth: FALLBACK_BED_THICKNESS_MM,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: 0.55,
    bevelThickness: 0.35,
    curveSegments: 16,
    steps: 1,
  });
  return centerGeometryAndMapTopUv(geometry, widthMm, heightMm);
}

export interface BedOutline2D {
  /** SVG path `d` in Layout SVG coordinates (origin at top-left of printable area, Y downward). */
  svgPath: string;
  /** Bounds of the full physical plate outline in Layout SVG mm coordinates. */
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  };
  source: "slicer-native" | "dimensional-fallback";
}

const BED_OUTLINE_CACHE = new Map<string, BedOutline2D>();
const BED_OUTLINE_CACHE_MAX = 24;

export function bedOutlineCacheKey(
  deviceProfileId: string,
  printableWidthMm: number,
  printableHeightMm: number,
): string {
  return `${deviceProfileId.trim()}|${Math.round(printableWidthMm * 10)}|${Math.round(printableHeightMm * 10)}`;
}

export function getCachedBedOutline2D(key: string): BedOutline2D | null {
  return BED_OUTLINE_CACHE.get(key) ?? null;
}

export function setCachedBedOutline2D(key: string, outline: BedOutline2D): void {
  if (BED_OUTLINE_CACHE.size >= BED_OUTLINE_CACHE_MAX && !BED_OUTLINE_CACHE.has(key)) {
    const oldest = BED_OUTLINE_CACHE.keys().next().value;
    if (oldest !== undefined) BED_OUTLINE_CACHE.delete(oldest);
  }
  BED_OUTLINE_CACHE.set(key, outline);
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

function simplifyClosedRing(
  ring: Array<[number, number]>,
  toleranceMm = 0.04,
): Array<[number, number]> {
  if (ring.length <= 3) return ring;
  const tolSq = toleranceMm * toleranceMm;
  const out: Array<[number, number]> = [];
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const prev = out.length > 0 ? out[out.length - 1] : ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];
    if (pointToSegmentDistSq(curr[0], curr[1], prev[0], prev[1], next[0], next[1]) > tolSq) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : ring;
}

function formatSvgCoord(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isFinite(rounded) ? String(rounded) : "0";
}

function ringsToBedOutline2D(
  rings: Array<Array<[number, number]>>,
  printableWidthMm: number,
  printableHeightMm: number,
  source: BedOutline2D["source"],
): BedOutline2D | null {
  let minX = 0;
  let maxX = printableWidthMm;
  let minY = 0;
  let maxY = printableHeightMm;
  const segments: string[] = [];

  for (const rawRing of rings) {
    const ring = simplifyClosedRing(rawRing);
    if (ring.length < 3) continue;
    const cmds: string[] = [];
    for (let i = 0; i < ring.length; i += 1) {
      const [x, y] = ring[i];
      const svgX = x + printableWidthMm / 2;
      const svgY = printableHeightMm / 2 - y;
      if (svgX < minX) minX = svgX;
      if (svgX > maxX) maxX = svgX;
      if (svgY < minY) minY = svgY;
      if (svgY > maxY) maxY = svgY;
      cmds.push(`${i === 0 ? "M" : "L"} ${formatSvgCoord(svgX)} ${formatSvgCoord(svgY)}`);
    }
    cmds.push("Z");
    segments.push(cmds.join(" "));
  }

  if (segments.length === 0) return null;
  return {
    svgPath: segments.join(" "),
    bounds: { minX, maxX, minY, maxY },
    source,
  };
}

/**
 * Derive the exact 2D fallback silhouette from the same `THREE.Shape` used by
 * 3D `createFallbackBedGeometry` so 2D and 3D contours never diverge.
 */
export function createFallbackBedOutline2D(
  printableWidthMm: number,
  printableHeightMm: number,
): BedOutline2D {
  const shape = createIrregularBedShape(printableWidthMm, printableHeightMm);
  const pts = shape.getPoints(16);
  const ring: Array<[number, number]> = pts.map((pt) => [pt.x, pt.y]);
  return (
    ringsToBedOutline2D(
      [ring],
      printableWidthMm,
      printableHeightMm,
      "dimensional-fallback",
    ) ?? {
      svgPath: `M 0 0 L ${printableWidthMm} 0 L ${printableWidthMm} ${printableHeightMm} L 0 ${printableHeightMm} Z`,
      bounds: { minX: 0, maxX: printableWidthMm, minY: 0, maxY: printableHeightMm },
      source: "dimensional-fallback",
    }
  );
}

/**
 * Extract the exact 2D top-down silhouette boundary loops of a prepared 3D bed
 * `BufferGeometry` (from a native slicer STL or fallback geometry) by cancelling
 * shared interior edges across upward-facing top-surface triangles.
 */
export function extractBedTopOutline2D(
  geometry: THREE.BufferGeometry,
  printableWidthMm: number,
  printableHeightMm: number,
  source: BedOutline2D["source"] = "slicer-native",
): BedOutline2D {
  const position = geometry.getAttribute("position");
  if (!position || position.count < 3) {
    return createFallbackBedOutline2D(printableWidthMm, printableHeightMm);
  }

  const index = geometry.getIndex();
  const count = index?.count ?? position.count;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const normal = new THREE.Vector3();

  // Pass 1: locate the top upward-facing Z plane
  let maxTopZ = -Infinity;
  const topTriangles: Array<[number, number, number, number, number, number, number]> = [];

  for (let offset = 0; offset + 2 < count; offset += 3) {
    const ia = index ? index.getX(offset) : offset;
    const ib = index ? index.getX(offset + 1) : offset + 1;
    const ic = index ? index.getX(offset + 2) : offset + 2;
    a.fromBufferAttribute(position, ia);
    b.fromBufferAttribute(position, ib);
    c.fromBufferAttribute(position, ic);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    normal.crossVectors(ab, ac);
    const len = normal.length();
    if (len <= 1e-9) continue;
    const nz = normal.z / len;
    if (nz <= 0.94) continue;
    const avgZ = (a.z + b.z + c.z) / 3;
    if (avgZ > maxTopZ) maxTopZ = avgZ;
    topTriangles.push([a.x, a.y, b.x, b.y, c.x, c.y, avgZ]);
  }

  if (topTriangles.length === 0 || !Number.isFinite(maxTopZ)) {
    return createFallbackBedOutline2D(printableWidthMm, printableHeightMm);
  }

  // Pass 2: quantize XY vertices (0.02mm grid) and cancel opposite interior edges
  const QUANT = 50; // 1/50 mm = 0.02 mm
  const keyCoords = new Map<string, [number, number]>();
  const quantKey = (x: number, y: number): string => {
    const qx = Math.round(x * QUANT);
    const qy = Math.round(y * QUANT);
    const k = `${qx},${qy}`;
    if (!keyCoords.has(k)) {
      keyCoords.set(k, [qx / QUANT, qy / QUANT]);
    }
    return k;
  };

  const edgeCounts = new Map<string, number>();
  const addDirectedEdge = (u: string, v: string) => {
    if (u === v) return;
    const rev = `${v}>${u}`;
    const revCount = edgeCounts.get(rev) ?? 0;
    if (revCount > 0) {
      if (revCount === 1) edgeCounts.delete(rev);
      else edgeCounts.set(rev, revCount - 1);
      return;
    }
    const fwd = `${u}>${v}`;
    edgeCounts.set(fwd, (edgeCounts.get(fwd) ?? 0) + 1);
  };

  const zBandToleranceMm = 0.85;
  for (const [ax, ay, bx, by, cx, cy, avgZ] of topTriangles) {
    if (avgZ < maxTopZ - zBandToleranceMm) continue;
    const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(cross) < 1e-5) continue;
    const ka = quantKey(ax, ay);
    const kb = quantKey(bx, by);
    const kc = quantKey(cx, cy);
    if (cross > 0) {
      addDirectedEdge(ka, kb);
      addDirectedEdge(kb, kc);
      addDirectedEdge(kc, ka);
    } else {
      addDirectedEdge(ka, kc);
      addDirectedEdge(kc, kb);
      addDirectedEdge(kb, ka);
    }
  }

  // Pass 3: chain remaining boundary edges into closed polygon loops
  const adjacency = new Map<string, string[]>();
  for (const [edgeKey, mult] of edgeCounts.entries()) {
    const sep = edgeKey.indexOf(">");
    const u = edgeKey.slice(0, sep);
    const v = edgeKey.slice(sep + 1);
    let list = adjacency.get(u);
    if (!list) {
      list = [];
      adjacency.set(u, list);
    }
    for (let i = 0; i < mult; i += 1) {
      list.push(v);
    }
  }

  const rings: Array<Array<[number, number]>> = [];
  for (const startNode of Array.from(adjacency.keys())) {
    while ((adjacency.get(startNode)?.length ?? 0) > 0) {
      const ringKeys: string[] = [startNode];
      let curr = startNode;
      let guard = 0;
      const maxSteps = 50_000;
      while (guard < maxSteps) {
        guard += 1;
        const nextList = adjacency.get(curr);
        if (!nextList || nextList.length === 0) break;
        const next = nextList.pop()!;
        if (next === startNode) {
          break;
        }
        ringKeys.push(next);
        curr = next;
      }
      if (ringKeys.length >= 3) {
        const coords = ringKeys
          .map((k) => keyCoords.get(k))
          .filter((pt): pt is [number, number] => pt !== undefined);
        if (coords.length >= 3) {
          rings.push(coords);
        }
      }
    }
  }

  return (
    ringsToBedOutline2D(rings, printableWidthMm, printableHeightMm, source) ??
    createFallbackBedOutline2D(printableWidthMm, printableHeightMm)
  );
}
