import { useMemo } from "react";
import type { ComponentProps } from "react";
import { Canvas } from "@react-three/fiber";
import { MOUSE, NeutralToneMapping } from "three";
import ModelSurfaceSelector3D from "../ModelSurfaceSelector3D";
import PreviewOrbitControls from "../ui/PreviewOrbitControls";
import { LIGHTING_CONFIG } from "../lightingConfig";
import type { ThemeColors } from "../themeConfig";

const mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
const renderer = { toneMapping: NeutralToneMapping };

function TextureBed({ width, height, showGrid, colors }: {
  width: number;
  height: number;
  showGrid: boolean;
  colors: ThemeColors;
}) {
  const vertices = useMemo(() => {
    const w = width / 2;
    const h = height / 2;
    const lines = [-w, -h, 0, w, -h, 0, w, -h, 0, w, h, 0,
      w, h, 0, -w, h, 0, -w, h, 0, -w, -h, 0];
    const spacing = Math.max(10, Math.ceil(Math.max(width, height) / 1000) * 10);
    for (let x = -w + spacing; x < w; x += spacing) lines.push(x, -h, 0, x, h, 0);
    for (let y = -h + spacing; y < h; y += spacing) lines.push(-w, y, 0, w, y, 0);
    return new Float32Array(lines);
  }, [height, width]);

  return <group position={[0, 0, -0.12]}>
    <mesh>
      <planeGeometry args={[width, height]} />
      <meshBasicMaterial color={colors.bedInner} />
    </mesh>
    {showGrid && <lineSegments position={[0, 0, 0.01]}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[vertices, 3]} />
      </bufferGeometry>
      <lineBasicMaterial color={colors.bedFineGrid} />
    </lineSegments>}
  </group>;
}

/** The canvas renders the supplied model, bed, and selection without owning project state. */
export default function ModelTextureCanvas({ active, colors, bed, selector }: {
  active: boolean;
  colors: ThemeColors;
  bed: { widthMm: number; heightMm: number; gridVisible: boolean };
  selector: ComponentProps<typeof ModelSurfaceSelector3D>;
}) {
  const distance = Math.max(bed.widthMm, bed.heightMm);
  const initialCamera = useMemo(() => ({
    position: [0, -distance * 0.4, distance * 1.6] as [number, number, number],
    fov: 45,
    near: 0.1,
    far: Math.max(2000, distance * 10),
  }), [distance]);
  return <Canvas frameloop={active ? "demand" : "never"}
    camera={initialCamera} gl={renderer} dpr={[1, 1.5]}>
    <color attach="background" args={[colors.canvasClearColor]} />
    <ambientLight intensity={1.1} />
    <directionalLight position={LIGHTING_CONFIG.keyLight.position} intensity={colors.keyLightIntensity} color={colors.keyLightColor} />
    <PreviewOrbitControls makeDefault enableDamping={false} mouseButtons={mouseButtons} />
    <TextureBed width={bed.widthMm} height={bed.heightMm} showGrid={bed.gridVisible} colors={colors} />
    <ModelSurfaceSelector3D {...selector} />
  </Canvas>;
}
