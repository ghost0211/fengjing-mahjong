import * as THREE from 'three';

/**
 * 真实双层倒角 3D 麻将牌几何尺寸（标准国标/上海麻将比例 ≈ 1 : 1.33 : 0.68）
 * 本地坐标系约定（牌平放桌面、牌面朝 +Y）：
 * - X 轴：牌宽 (TILE_W)
 * - Z 轴：牌高 (TILE_H)，-Z 为牌顶，+Z 为牌底
 * - Y 轴：牌厚 (TILE_D)，0 为底部接触桌面，+TILE_D 为牌面顶
 */
export const TILE_W = 0.74;
export const TILE_H = 0.98;
export const TILE_D = 0.46;

function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

export interface TileGeometrySet {
  /** 下层翠玉/朱漆牌背实体（占 34% 厚度） */
  backGeo: THREE.BufferGeometry;
  /** 上层象牙瓷白主体（占 66% 厚度） */
  ivoryGeo: THREE.BufferGeometry;
  /** 牌面雕刻贴图平面 */
  faceGeo: THREE.PlaneGeometry;
  /** 选中/推荐金边光晕框 */
  rimGeo: THREE.BufferGeometry;
  dispose(): void;
}

export function createBeveledTileGeometrySet(): TileGeometrySet {
  const bevel = 0.036;
  const innerW = TILE_W - bevel * 2;
  const innerH = TILE_H - bevel * 2;
  const shape = createRoundedRectShape(innerW, innerH, 0.075);

  const backDepth = TILE_D * 0.34 - bevel * 1.4;
  const ivoryDepth = TILE_D * 0.66 - bevel * 1.4;

  // ExtrudeGeometry 沿 +Z 挤出；绕 X 轴旋转 -90° 后变为沿 +Y 朝上
  const backGeo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.04, backDepth),
    bevelEnabled: true,
    bevelThickness: bevel * 0.7,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 6,
  });
  backGeo.rotateX(-Math.PI / 2);
  backGeo.translate(0, bevel * 0.7, 0);

  const ivoryGeo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.08, ivoryDepth),
    bevelEnabled: true,
    bevelThickness: bevel * 0.7,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 6,
  });
  ivoryGeo.rotateX(-Math.PI / 2);
  ivoryGeo.translate(0, TILE_D * 0.34 + bevel * 0.5, 0);

  // 牌面平面：平放朝 +Y（-Z 是牌顶，+Z 是牌底，与 Canvas UV 完全对齐）
  const faceGeo = new THREE.PlaneGeometry(TILE_W * 0.90, TILE_H * 0.90);
  faceGeo.rotateX(-Math.PI / 2);
  faceGeo.translate(0, TILE_D + 0.008, 0);

  // 选中/高亮外框：真正镂空的圆角矩形细框（内孔严格大于牌面 faceGeo，绝不遮挡或泛黄覆盖牌面）
  const rimOuter = createRoundedRectShape(TILE_W * 1.045, TILE_H * 1.045, 0.095);
  const holeHw = (TILE_W * 0.93) / 2;
  const holeHh = (TILE_H * 0.93) / 2;
  const holeR = 0.055;
  const rimHole = new THREE.Path();
  rimHole.moveTo(-holeHw + holeR, -holeHh);
  rimHole.quadraticCurveTo(-holeHw, -holeHh, -holeHw, -holeHh + holeR);
  rimHole.lineTo(-holeHw, holeHh - holeR);
  rimHole.quadraticCurveTo(-holeHw, holeHh, -holeHw + holeR, holeHh);
  rimHole.lineTo(holeHw - holeR, holeHh);
  rimHole.quadraticCurveTo(holeHw, holeHh, holeHw, holeHh - holeR);
  rimHole.lineTo(holeHw, -holeHh + holeR);
  rimHole.quadraticCurveTo(holeHw, -holeHh, holeHw - holeR, -holeHh);
  rimHole.lineTo(-holeHw + holeR, -holeHh);
  rimOuter.holes.push(rimHole);

  const rimGeo = new THREE.ShapeGeometry(rimOuter, 6);
  rimGeo.rotateX(-Math.PI / 2);
  rimGeo.translate(0, TILE_D + 0.006, 0);

  return {
    backGeo,
    ivoryGeo,
    faceGeo,
    rimGeo,
    dispose() {
      backGeo.dispose();
      ivoryGeo.dispose();
      faceGeo.dispose();
      rimGeo.dispose();
    },
  };
}

/** 创建一颗带点数的 3D 圆角骰子 */
export function createDiceMesh(size = 0.34): THREE.Mesh {
  const geo = new THREE.BoxGeometry(size, size, size);
  const faces = [1, 6, 2, 5, 3, 4];
  const mats = faces.map((pip) => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fbf5e6';
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = '#d3c29e';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 60, 60);

    const pts: Record<number, Array<[number, number]>> = {
      1: [[32, 32]],
      2: [[18, 18], [46, 46]],
      3: [[18, 18], [32, 32], [46, 46]],
      4: [[18, 18], [46, 18], [18, 46], [46, 46]],
      5: [[18, 18], [46, 18], [32, 32], [18, 46], [46, 46]],
      6: [[18, 16], [46, 16], [18, 32], [46, 32], [18, 48], [46, 48]],
    };
    ctx.fillStyle = pip === 1 || pip === 4 ? '#c72a23' : '#1b2430';
    for (const [x, y] of pts[pip]) {
      ctx.beginPath();
      ctx.arc(x, y, pip === 1 ? 9 : 6, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.25, metalness: 0.05 });
  });

  const mesh = new THREE.Mesh(geo, mats);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
