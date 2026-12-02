import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  WIND_LABELS,
  computeOpeningDiceInfo,
  type Meld,
  type OpeningDiceInfo,
  type PlayerView,
  type Seat,
  type Tile,
} from '@fengjing/protocol';
import { getMeldTilePlacements, MELD_COLUMNS } from '../utils/meldLayout.js';
import { getRiverCell, getRiverColumns, RIVER_BASE_COLUMNS } from '../utils/riverLayout.js';
import type { TableSkin, TileStyle } from '../utils/storage.js';
import {
  TILE_D,
  TILE_H,
  TILE_W,
  createBeveledTileGeometrySet,
  createDiceMesh,
  type TileGeometrySet,
} from './tileGeometry.js';
import {
  TileTextureAtlas,
  createFeltTexture,
  getSkinPalette3D,
  getTileArtPalette,
  paintCompassCanvas,
} from './tileTextures.js';

export type OpeningIntroStage = 'dice' | 'dealing' | 'flip_baida' | 'done';

export interface OpeningIntroState {
  stage: OpeningIntroStage;
  /** 发牌步进：0（未发）.. 13（发完 53 张） */
  dealStep: number;
  /** 当前阶段开始时刻（performance.now()） */
  stageStartedAt: number;
}

export interface MahjongScene3DProps {
  view: PlayerView;
  skin: TableSkin;
  tileStyle: TileStyle;
  displayHand: Tile[];
  /** 开局抓牌阶段真实未理牌顺序（抓完后自动理牌为 displayHand） */
  dealingHand?: Tile[];
  intro: OpeningIntroState;
  selectedIdx: number | null;
  selectedTile: Tile | null;
  recommendedTile: Tile | null;
  tingDiscardTiles: Set<Tile>;
  countdownSec: number | null;
  canInteract: boolean;
  onSelectIndex: (idx: number | null) => void;
  onDiscardTile: (tile: Tile) => void;
  onWebglError?: () => void;
}

interface HandMeshEntry {
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  tile: Tile;
  index: number;
  baseX: number;
  baseY: number;
  baseZ: number;
  currentLift: number;
  rimMesh: THREE.Mesh;
}

interface FlyingDiscardAnim {
  group: THREE.Group;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startRotX: number;
  endRotX: number;
  startTime: number;
  durationMs: number;
}

interface DiceRollAnim {
  startTime: number;
  durationMs: number;
  startPos1: THREE.Vector3;
  startPos2: THREE.Vector3;
  endPos1: THREE.Vector3;
  endPos2: THREE.Vector3;
  endRot1: [number, number, number];
  endRot2: [number, number, number];
}

interface BaidaFlipAnim {
  group: THREE.Group;
  baseY: number;
  tileThick: number;
  startTime: number;
  durationMs: number;
}

interface BaidaMoveAnim {
  group: THREE.Group;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startRotY: number;
  endRotY: number;
  baseScale: number;
  startTime: number;
  durationMs: number;
}

interface DealFlyAnim {
  group: THREE.Group;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTime: number;
  durationMs: number;
}

const PHONE_LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 460px)';
const HAND_SCALE = 1.15;
const HAND_BASE_Y = 0.76;
const HAND_BASE_Z = 7.8;
const HAND_ROT_X = 0.96;
const PHONE_HAND_SCALE = 1.54;
const PHONE_HAND_BASE_Y = 0.98;
const PHONE_HAND_BASE_Z = 7.6;
const PHONE_HAND_ROT_X = 0.72;
const WALL_SCALE = 0.64;
const WALL_RADIUS = 5.2;
const WALL_STEP = TILE_W * WALL_SCALE + 0.014;
const DICE_REST_Y = 0.305;
const DICE_END_POS1 = new THREE.Vector3(-1.0, DICE_REST_Y, 0.95);
const DICE_END_POS2 = new THREE.Vector3(-0.54, DICE_REST_Y, 1.08);

/** 根据 BoxGeometry 6 面排布 [1(+X),6(-X),2(+Y),5(-Y),3(+Z),4(-Z)]，返回令目标点数精确朝上(+Y)的 (rx, rz)（YXZ 顺序） */
function dicePipToRxRz(pip: number): [number, number] {
  switch (pip) {
    case 1: return [0, Math.PI / 2];
    case 2: return [0, 0];
    case 3: return [-Math.PI / 2, 0];
    case 4: return [Math.PI / 2, 0];
    case 5: return [Math.PI, 0];
    case 6: return [0, -Math.PI / 2];
    default: return [0, 0];
  }
}

/** 计算开局发牌阶段各座当前已摸入手牌张数（4-4-4-1 逆时针发牌 + 庄家第 14 张） */
export function computeIntroSeatHandCounts(
  banker: Seat,
  stage: OpeningIntroStage,
  dealStep: number,
): [number, number, number, number] {
  if (stage === 'dice') return [0, 0, 0, 0];
  if (stage === 'flip_baida' || stage === 'done' || dealStep >= 13) {
    const out: [number, number, number, number] = [13, 13, 13, 13];
    out[banker] = 14;
    return out;
  }
  const counts: [number, number, number, number] = [0, 0, 0, 0];
  const steps = Math.max(0, Math.min(12, dealStep));
  for (let k = 0; k < steps; k++) {
    const targetSeat = ((banker + k) % 4) as Seat;
    counts[targetSeat] += 4;
  }
  return counts;
}

/** 计算开局发牌阶段已从牌墙抓走的牌张数 */
export function computeIntroDrawnCount(stage: OpeningIntroStage, dealStep: number): number {
  if (stage === 'dice') return 0;
  if (stage === 'dealing') return dealStep <= 12 ? dealStep * 4 : 53;
  return 53;
}

/** 计算在当前开局骰子下，从开门位置摸到第几张（0 起始）即抵达翻出百搭的那一墩 */
export function computeBaidaRelocateThreshold(opening: OpeningDiceInfo): number {
  const startGlobalStack = opening.openWallSeat * 17 + (opening.startStackFromLeft - 1);
  const baidaGlobalStack = opening.baidaWallSeat * 17 + (17 - opening.baidaStackFromRight);
  const stacksBefore = (baidaGlobalStack - startGlobalStack + 68) % 68;
  return stacksBefore * 2;
}

/** 判断牌局是否已经摸到翻出百搭的位置（此时应将百搭移至最后一张余牌右侧） */
export function isBaidaRelocatedToTail(opening: OpeningDiceInfo, wallCount: number): boolean {
  const drawn = Math.max(0, Math.min(135, 135 - wallCount));
  return drawn >= computeBaidaRelocateThreshold(opening);
}

function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function getWallSlotWorldPos(
  rel: number,
  stackIdx: number,
  wallRadius = WALL_RADIUS,
  wallStep = WALL_STEP,
): { x: number; z: number; rotY: number } {
  const offset = (stackIdx - 8) * wallStep; // stackIdx 0..16，严格从该玩家视角的左到右
  if (rel === 0) return { x: offset, z: wallRadius, rotY: 0 };
  if (rel === 1) return { x: wallRadius, z: -offset, rotY: Math.PI / 2 };
  if (rel === 2) return { x: -offset, z: -wallRadius, rotY: Math.PI };
  return { x: -wallRadius, z: offset, rotY: -Math.PI / 2 };
}

export const MahjongScene3D: React.FC<MahjongScene3DProps> = ({
  view,
  skin,
  tileStyle,
  displayHand,
  dealingHand,
  intro,
  selectedIdx,
  selectedTile,
  recommendedTile,
  tingDiscardTiles,
  countdownSec,
  canInteract,
  onSelectIndex,
  onDiscardTile,
  onWebglError,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [isPhoneLandscape, setIsPhoneLandscape] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia(PHONE_LANDSCAPE_QUERY).matches,
  );

  // 最新回调与状态 Ref（避免重建 Three.js Context）
  const latestPropsRef = useRef({
    selectedIdx,
    canInteract,
    displayHand,
    onSelectIndex,
    onDiscardTile,
  });
  latestPropsRef.current = {
    selectedIdx,
    canInteract,
    displayHand,
    onSelectIndex,
    onDiscardTile,
  };

  // Three.js 核心句柄 Ref
  const engineRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    atlas: TileTextureAtlas;
    geos: TileGeometrySet;
    ivoryMat: THREE.MeshPhysicalMaterial;
    backMat: THREE.MeshPhysicalMaterial;
    goldRimMat: THREE.MeshBasicMaterial;
    cyanRimMat: THREE.MeshBasicMaterial;
    recRimMat: THREE.MeshBasicMaterial;
    tingDotMat: THREE.MeshBasicMaterial;
    tingDotGeo: THREE.SphereGeometry;
    hitBoxGeo: THREE.BoxGeometry;
    hitBoxMat: THREE.MeshBasicMaterial;
    feltMat: THREE.MeshStandardMaterial;
    woodMat: THREE.MeshStandardMaterial;
    ambientLight: THREE.HemisphereLight;
    compassCanvas: HTMLCanvasElement;
    compassTex: THREE.CanvasTexture;
    dice1: THREE.Mesh;
    dice2: THREE.Mesh;
    beaconMesh: THREE.Mesh;
    dynamicRoot: THREE.Group;
    handEntries: HandMeshEntry[];
    hoveredIdx: number | null;
    dragLiftIdx: number | null;
    dragLiftExtra: number;
    lastDiscardAnim: FlyingDiscardAnim | null;
    diceAnim: DiceRollAnim | null;
    baidaFlipAnim: BaidaFlipAnim | null;
    baidaMoveAnim: BaidaMoveAnim | null;
    dealFlyAnim: DealFlyAnim | null;
    lastDiceRoundKey: string;
    baidaFlipStartedRoundKey: string;
    baidaFlipStartTime: number;
    baidaSeenOnWallRoundKey: string;
    baidaMovedRoundKey: string;
    baidaMoveStartTime: number;
    lastDealStepAnimated: number;
    lastAnimatedSeq: number;
    lastAnimatedRoundKey: string;
    faceMatCache: Map<string, THREE.MeshStandardMaterial>;
    getFaceMat: (tile: Tile, isBaida: boolean, style: TileStyle) => THREE.MeshStandardMaterial;
  } | null>(null);

  // 1. 初始化 WebGL 场景、灯光、雕花木框麻将桌、中央罗盘与渲染循环
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      onWebglError?.();
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07110e);

    const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.5, 80);

    const updateViewport = () => {
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 220);
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';

      const aspect = w / h;
      const phoneLandscape = window.matchMedia(PHONE_LANDSCAPE_QUERY).matches;
      setIsPhoneLandscape((prev) => (prev === phoneLandscape ? prev : phoneLandscape));
      const fitAspect = phoneLandscape ? 1.95 : 1.66;
      const narrowScale = Math.pow(Math.max(1, fitAspect / Math.max(1.15, aspect)), 0.76);

      camera.aspect = aspect;
      // 手机横屏抬高俯角并用自然透视：顶边直抵对家手牌释放顶部空间，中央牌河更立体清晰，两侧自然留出 HUD 翼区。
      camera.fov = phoneLandscape ? 28 : 40;
      camera.position.set(
        0,
        (phoneLandscape ? 16.6 : 12.2) * narrowScale,
        (phoneLandscape ? 19.3 : 15.2) * narrowScale,
      );
      camera.lookAt(0, -0.2, phoneLandscape ? 1.38 : 1.55);
      camera.updateProjectionMatrix();
    };
    updateViewport();

    // 灯光系统：自然暖顶光 + 环境反射 + 轮廓补光
    const palette = getSkinPalette3D(skin);
    const ambientLight = new THREE.HemisphereLight(palette.ambientHex, 0x0c1a14, 1.05);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.55);
    keyLight.position.set(6, 17, 10);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 4;
    keyLight.shadow.camera.far = 38;
    keyLight.shadow.camera.left = -12;
    keyLight.shadow.camera.right = 12;
    keyLight.shadow.camera.top = 12;
    keyLight.shadow.camera.bottom = -12;
    keyLight.shadow.bias = -0.0008;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xaad8ff, 0.45);
    rimLight.position.set(-9, 8, -10);
    scene.add(rimLight);

    // 呢绒桌面
    const feltTex = createFeltTexture(skin);
    const feltMat = new THREE.MeshStandardMaterial({
      map: feltTex,
      roughness: 0.92,
      metalness: 0.02,
    });
    const feltGeo = new THREE.PlaneGeometry(18.6, 18.6);
    feltGeo.rotateX(-Math.PI / 2);
    const feltMesh = new THREE.Mesh(feltGeo, feltMat);
    feltMesh.receiveShadow = true;
    scene.add(feltMesh);

    // 雕花实木外框 + 鎏金铜条装饰
    const woodMat = new THREE.MeshStandardMaterial({
      color: palette.woodFrame,
      roughness: 0.36,
      metalness: 0.12,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: palette.woodTrim,
      roughness: 0.28,
      metalness: 0.78,
    });

    const railConfigs: Array<[number, number, number, number, number]> = [
      [0, 0.34, -9.9, 21.0, 1.2],
      [0, 0.34, 9.9, 21.0, 1.2],
      [-9.9, 0.34, 0, 1.2, 18.6],
      [9.9, 0.34, 0, 1.2, 18.6],
    ];
    for (const [x, y, z, rw, rd] of railConfigs) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(rw, 0.76, rd), woodMat);
      rail.position.set(x, y, z);
      rail.castShadow = true;
      rail.receiveShadow = true;
      scene.add(rail);
    }
    const trimConfigs: Array<[number, number, number, number, number]> = [
      [0, 0.73, -9.32, 18.74, 0.08],
      [0, 0.73, 9.32, 18.74, 0.08],
      [-9.32, 0.73, 0, 0.08, 18.74],
      [9.32, 0.73, 0, 0.08, 18.74],
    ];
    for (const [x, y, z, tw, td] of trimConfigs) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(tw, 0.05, td), trimMat);
      bar.position.set(x, y, z);
      scene.add(bar);
    }

    // 中央自动麻将机电子罗盘座
    const consoleBase = new THREE.Mesh(
      new THREE.BoxGeometry(3.4, 0.16, 3.4),
      new THREE.MeshStandardMaterial({ color: 0x161d1a, roughness: 0.4, metalness: 0.55 }),
    );
    consoleBase.position.set(0, 0.06, 0);
    consoleBase.receiveShadow = true;
    scene.add(consoleBase);

    const compassCanvas = document.createElement('canvas');
    compassCanvas.width = 256;
    compassCanvas.height = 256;
    const compassTex = new THREE.CanvasTexture(compassCanvas);
    compassTex.colorSpace = THREE.SRGBColorSpace;
    const compassPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(3.18, 3.18),
      new THREE.MeshBasicMaterial({ map: compassTex }),
    );
    compassPlane.rotation.x = -Math.PI / 2;
    compassPlane.position.set(0, 0.145, 0);
    scene.add(compassPlane);

    // 桌上两颗实体 3D 骰子（使用 YXZ 欧拉序保证 1..6 点精确朝上）
    const dice1 = createDiceMesh(0.32);
    dice1.rotation.order = 'YXZ';
    dice1.position.copy(DICE_END_POS1);
    scene.add(dice1);

    const dice2 = createDiceMesh(0.32);
    dice2.rotation.order = 'YXZ';
    dice2.position.copy(DICE_END_POS2);
    scene.add(dice2);

    // 共享麻将牌几何体与 PBR 玉瓷材质
    const atlas = new TileTextureAtlas(renderer.capabilities.getMaxAnisotropy());
    const geos = createBeveledTileGeometrySet();

    const tilePal = getTileArtPalette(tileStyle);
    const ivoryMat = new THREE.MeshPhysicalMaterial({
      color: tilePal.bodyHex,
      roughness: tilePal.bodyRoughness,
      metalness: tileStyle === 'obsidian-gold' ? 0.14 : 0.02,
      clearcoat: tilePal.bodyClearcoat,
      clearcoatRoughness: 0.16,
    });
    const backMat = new THREE.MeshPhysicalMaterial({
      color: tilePal.backHexOverride ?? palette.tileBack,
      emissive: tilePal.backEmissiveOverride ?? palette.tileBackEmissive,
      roughness: tilePal.backRoughness,
      metalness: tilePal.backMetalness,
      clearcoat: 0.78,
      clearcoatRoughness: 0.15,
    });
    const goldRimMat = new THREE.MeshBasicMaterial({
      color: 0xf8dc8c,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });
    const cyanRimMat = new THREE.MeshBasicMaterial({
      color: 0x4ae8ff,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const recRimMat = new THREE.MeshBasicMaterial({
      color: 0xff7b36,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const tingDotMat = new THREE.MeshBasicMaterial({ color: 0x5ff5b5 });
    const tingDotGeo = new THREE.SphereGeometry(0.085, 12, 12);
    const hitBoxGeo = new THREE.BoxGeometry(
      TILE_W * 1.02,
      TILE_D * 1.6,
      TILE_H * 1.12,
    );
    const hitBoxMat = new THREE.MeshBasicMaterial({ visible: false });

    // 最新弃牌悬浮指示箭头（3D 金红菱锥）
    const beaconGeo = new THREE.ConeGeometry(0.18, 0.42, 4);
    beaconGeo.rotateX(Math.PI); // 尖端朝下指着最新打出的牌
    const beaconMesh = new THREE.Mesh(
      beaconGeo,
      new THREE.MeshStandardMaterial({
        color: 0xff5a3d,
        emissive: 0xcc2614,
        emissiveIntensity: 0.65,
        roughness: 0.25,
        metalness: 0.4,
      }),
    );
    beaconMesh.visible = false;
    scene.add(beaconMesh);

    // 动态牌组容器
    const dynamicRoot = new THREE.Group();
    scene.add(dynamicRoot);

    const faceMatCache = new Map<string, THREE.MeshStandardMaterial>();
    const getFaceMat = (
      tile: Tile,
      isBaida: boolean,
      style: TileStyle,
    ): THREE.MeshStandardMaterial => {
      const k = `${style}-${tile}-${isBaida ? 1 : 0}`;
      let mat = faceMatCache.get(k);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          map: atlas.getFaceTexture(tile, isBaida, style),
          roughness: style === 'obsidian-gold' ? 0.2 : 0.28,
          metalness: style === 'obsidian-gold' ? 0.12 : 0.02,
        });
        faceMatCache.set(k, mat);
      }
      return mat;
    };

    const handle = {
      renderer,
      scene,
      camera,
      atlas,
      geos,
      ivoryMat,
      backMat,
      goldRimMat,
      cyanRimMat,
      recRimMat,
      tingDotMat,
      tingDotGeo,
      hitBoxGeo,
      hitBoxMat,
      feltMat,
      woodMat,
      ambientLight,
      compassCanvas,
      compassTex,
      dice1,
      dice2,
      beaconMesh,
      dynamicRoot,
      handEntries: [] as HandMeshEntry[],
      hoveredIdx: null as number | null,
      dragLiftIdx: null as number | null,
      dragLiftExtra: 0,
      lastDiscardAnim: null as FlyingDiscardAnim | null,
      diceAnim: null as DiceRollAnim | null,
      baidaFlipAnim: null as BaidaFlipAnim | null,
      baidaMoveAnim: null as BaidaMoveAnim | null,
      dealFlyAnim: null as DealFlyAnim | null,
      lastDiceRoundKey: '',
      baidaFlipStartedRoundKey: '',
      baidaFlipStartTime: 0,
      baidaSeenOnWallRoundKey: '',
      baidaMovedRoundKey: '',
      baidaMoveStartTime: 0,
      lastDealStepAnimated: -1,
      lastAnimatedSeq: 0,
      lastAnimatedRoundKey: '',
      faceMatCache,
      getFaceMat,
    };
    engineRef.current = handle;

    // 交互 Raycaster（点击选牌 / 再次点击出牌 / 平板向上滑动直接出牌！）
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownIdx: number | null = null;
    let pointerDownY = 0;
    let pointerDraggedOut = false;

    const hitTestHand = (clientX: number, clientY: number): number | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const targets = handle.handEntries.map((e) => e.hitMesh);
      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length === 0) return null;
      const idx = hits[0].object.userData.handIndex;
      return typeof idx === 'number' ? idx : null;
    };

    const onPointerDown = (ev: PointerEvent) => {
      const { canInteract: active } = latestPropsRef.current;
      if (!active) return;
      const idx = hitTestHand(ev.clientX, ev.clientY);
      pointerDownIdx = idx;
      pointerDownY = ev.clientY;
      pointerDraggedOut = false;
      if (idx !== null) {
        handle.dragLiftIdx = idx;
        handle.dragLiftExtra = 0;
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const { canInteract: active } = latestPropsRef.current;
      if (!active) {
        handle.hoveredIdx = null;
        return;
      }
      if (pointerDownIdx !== null) {
        const dy = pointerDownY - ev.clientY;
        handle.dragLiftExtra = Math.max(0, Math.min(0.9, dy / 75));
        if (dy > 38) {
          pointerDraggedOut = true;
        }
        return;
      }
      if (ev.pointerType === 'mouse') {
        handle.hoveredIdx = hitTestHand(ev.clientX, ev.clientY);
        renderer.domElement.style.cursor = handle.hoveredIdx !== null ? 'pointer' : 'default';
      }
    };

    const onPointerUp = (ev: PointerEvent) => {
      const {
        canInteract: active,
        selectedIdx: curSel,
        displayHand: hand,
        onSelectIndex: setSel,
        onDiscardTile: discardFn,
      } = latestPropsRef.current;

      const pressed = pointerDownIdx;
      const dragged = pointerDraggedOut;
      pointerDownIdx = null;
      pointerDraggedOut = false;
      handle.dragLiftIdx = null;
      handle.dragLiftExtra = 0;

      if (!active || pressed === null || pressed >= hand.length) return;

      // 向上滑出超过阈值：直接潇洒出牌！
      if (dragged) {
        discardFn(hand[pressed]);
        setSel(null);
        return;
      }

      const upIdx = hitTestHand(ev.clientX, ev.clientY);
      if (upIdx === null) return;
      if (curSel === upIdx) {
        discardFn(hand[upIdx]);
        setSel(null);
      } else {
        setSel(upIdx);
      }
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const ro = new ResizeObserver(updateViewport);
    ro.observe(container);

    // 60FPS 平滑动画主循环
    let rafId = 0;
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);

      const curSel = latestPropsRef.current.selectedIdx;
      const active = latestPropsRef.current.canInteract;

      // 手牌弹性抬起过渡
      for (const entry of handle.handEntries) {
        let targetLift = 0;
        if (active && curSel === entry.index) targetLift = 0.42;
        else if (active && handle.hoveredIdx === entry.index) targetLift = 0.14;
        if (active && handle.dragLiftIdx === entry.index) {
          targetLift = Math.max(targetLift, 0.22 + handle.dragLiftExtra);
        }

        entry.currentLift += (targetLift - entry.currentLift) * 0.24;
        entry.group.position.y = entry.baseY + entry.currentLift;
        entry.group.position.z = entry.baseZ - entry.currentLift * 0.22;
      }

      // 最新弃牌悬浮指示菱锥上下脉动 + 旋转
      if (handle.beaconMesh.visible) {
        const baseY = (handle.beaconMesh.userData.baseY as number) ?? 0.9;
        handle.beaconMesh.position.y = baseY + Math.sin(now * 0.006) * 0.12;
        handle.beaconMesh.rotation.y = now * 0.0028;
      }

      // 庄家真实 3D 掷双骰子翻滚弹跳动画（最终精准落位真实点数朝上）
      const da = handle.diceAnim;
      if (da) {
        const p = Math.min(1, Math.max(0, (now - da.startTime) / da.durationMs));
        const eased = 1 - Math.pow(1 - p, 3);
        const bounce1 = Math.abs(Math.sin(p * Math.PI * 3.0)) * Math.pow(1 - p, 1.45) * 1.45;
        const bounce2 = Math.abs(Math.sin((p * 0.94 + 0.06) * Math.PI * 3.0)) * Math.pow(1 - p, 1.45) * 1.32;

        handle.dice1.position.lerpVectors(da.startPos1, da.endPos1, eased);
        handle.dice1.position.y = DICE_REST_Y + bounce1;
        handle.dice2.position.lerpVectors(da.startPos2, da.endPos2, eased);
        handle.dice2.position.y = DICE_REST_Y + bounce2;

        const remSpin = 1 - eased;
        handle.dice1.rotation.set(
          da.endRot1[0] + remSpin * Math.PI * 6,
          da.endRot1[1] + remSpin * Math.PI * 4.5,
          da.endRot1[2] + remSpin * Math.PI * 5,
        );
        handle.dice2.rotation.set(
          da.endRot2[0] - remSpin * Math.PI * 5,
          da.endRot2[1] - remSpin * Math.PI * 5.2,
          da.endRot2[2] + remSpin * Math.PI * 6,
        );
        if (p >= 1) {
          handle.dice1.position.copy(da.endPos1);
          handle.dice1.rotation.set(da.endRot1[0], da.endRot1[1], da.endRot1[2]);
          handle.dice2.position.copy(da.endPos2);
          handle.dice2.rotation.set(da.endRot2[0], da.endRot2[1], da.endRot2[2]);
          handle.diceAnim = null;
        }
      }

      // 牌墙上真实百搭牌 180° 空中翻转亮牌动画
      const bf = handle.baidaFlipAnim;
      if (bf) {
        const p = Math.min(1, Math.max(0, (now - bf.startTime) / bf.durationMs));
        const eased = 1 - Math.pow(1 - p, 3);
        bf.group.rotation.z = Math.PI * (1 - eased);
        bf.group.position.y =
          bf.baseY + bf.tileThick * (1 - eased) + Math.sin(p * Math.PI) * 0.72;
        if (p >= 1) {
          bf.group.rotation.z = 0;
          bf.group.position.y = bf.baseY;
          handle.baidaFlipAnim = null;
        }
      }

      // 摸到百搭位置时：将百搭牌平滑抛物线凌空移至最后一张余牌右侧
      const bm = handle.baidaMoveAnim;
      if (bm) {
        const p = Math.min(1, Math.max(0, (now - bm.startTime) / bm.durationMs));
        const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        bm.group.position.lerpVectors(bm.startPos, bm.endPos, eased);
        bm.group.position.y += Math.sin(p * Math.PI) * 1.85;
        bm.group.rotation.y = bm.startRotY + shortestAngleDelta(bm.startRotY, bm.endRotY) * eased;
        const scalePop = bm.baseScale * (1 + Math.sin(p * Math.PI) * 0.22);
        bm.group.scale.setScalar(scalePop);
        if (p >= 1) {
          bm.group.position.copy(bm.endPos);
          bm.group.rotation.y = bm.endRotY;
          bm.group.scale.setScalar(bm.baseScale);
          handle.baidaMoveAnim = null;
        }
      }

      // 起手抓牌 4 张飞牌弧线过渡
      const df = handle.dealFlyAnim;
      if (df) {
        const p = Math.min(1, Math.max(0, (now - df.startTime) / df.durationMs));
        const eased = 1 - Math.pow(1 - p, 2);
        df.group.position.lerpVectors(df.startPos, df.endPos, eased);
        df.group.position.y += Math.sin(p * Math.PI) * 0.95;
        if (p >= 1) {
          df.group.visible = false;
          handle.dealFlyAnim = null;
        }
      }

      // 抛牌弧线飞行动画
      const fly = handle.lastDiscardAnim;
      if (fly) {
        const p = Math.min(1, (now - fly.startTime) / fly.durationMs);
        const eased = 1 - Math.pow(1 - p, 3);
        fly.group.position.lerpVectors(fly.startPos, fly.endPos, eased);
        fly.group.position.y += Math.sin(p * Math.PI) * 1.15;
        fly.group.rotation.x = fly.startRotX + (fly.endRotX - fly.startRotX) * eased;
        if (p >= 1) {
          fly.group.position.copy(fly.endPos);
          fly.group.rotation.x = fly.endRotX;
          handle.lastDiscardAnim = null;
        }
      }

      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      atlas.dispose();
      geos.dispose();
      feltTex.dispose();
      feltMat.dispose();
      woodMat.dispose();
      trimMat.dispose();
      ivoryMat.dispose();
      backMat.dispose();
      goldRimMat.dispose();
      cyanRimMat.dispose();
      recRimMat.dispose();
      tingDotMat.dispose();
      tingDotGeo.dispose();
      hitBoxGeo.dispose();
      hitBoxMat.dispose();
      compassTex.dispose();
      for (const m of faceMatCache.values()) m.dispose();
      renderer.dispose();
      engineRef.current = null;
    };
  }, []); // 仅初始化一次 WebGL Context

  // 2. 主题皮肤（翠玉 / 朱漆 / 青花）与 3D 麻将牌材质（象牙翠玉 / 玄墨鎏金 / 龙泉青瓷）实时联动
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const palette = getSkinPalette3D(skin);
    const tilePal = getTileArtPalette(tileStyle);

    const oldTex = eng.feltMat.map;
    eng.feltMat.map = createFeltTexture(skin);
    eng.feltMat.needsUpdate = true;
    oldTex?.dispose();

    eng.woodMat.color.setHex(palette.woodFrame);
    eng.ambientLight.color.setHex(palette.ambientHex);

    eng.ivoryMat.color.setHex(tilePal.bodyHex);
    eng.ivoryMat.roughness = tilePal.bodyRoughness;
    eng.ivoryMat.clearcoat = tilePal.bodyClearcoat;
    eng.ivoryMat.metalness = tileStyle === 'obsidian-gold' ? 0.14 : 0.02;
    eng.ivoryMat.needsUpdate = true;

    eng.backMat.color.setHex(tilePal.backHexOverride ?? palette.tileBack);
    eng.backMat.emissive.setHex(tilePal.backEmissiveOverride ?? palette.tileBackEmissive);
    eng.backMat.roughness = tilePal.backRoughness;
    eng.backMat.metalness = tilePal.backMetalness;
    eng.backMat.needsUpdate = true;
  }, [skin, tileStyle]);

  // 3A. 独立刷新中央电子罗盘倒计时与余牌（开局发牌仪式中实时从 136 递减至 82）
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;

    const mySeat = view.mySeat;
    const relSeat = (seat: Seat): number => (seat - mySeat + 4) % 4;
    // 东南西北按牌桌顺时针排布（出牌顺序保持逆时针不变）
    const seatWind = (seat: Seat): string => WIND_LABELS[(view.banker - seat + 4) % 4];
    const windsRel: [string, string, string, string] = [
      seatWind(mySeat),
      seatWind(((mySeat + 1) % 4) as Seat),
      seatWind(((mySeat + 2) % 4) as Seat),
      seatWind(((mySeat + 3) % 4) as Seat),
    ];
    const displayWallCount =
      intro.stage === 'dice'
        ? 136
        : intro.stage === 'dealing'
          ? 136 - computeIntroDrawnCount(intro.stage, intro.dealStep)
          : view.wallCount;
    paintCompassCanvas(
      eng.compassCanvas,
      displayWallCount,
      intro.stage === 'done' ? countdownSec : null,
      view.phase === 'FINISHED' ? -1 : relSeat(view.turn),
      windsRel,
    );
    eng.compassTex.needsUpdate = true;
  }, [
    view.mySeat,
    view.banker,
    view.wallCount,
    view.phase,
    view.turn,
    countdownSec,
    intro.stage,
    intro.dealStep,
  ]);

  // 3A-2. 同步两颗 3D 真实骰子点数与开局掷骰翻滚动画
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const opening = view.openingDice ?? computeOpeningDiceInfo(view.banker, 3, 5);
    const [d1, d2] = opening.dice;
    const [rx1, rz1] = dicePipToRxRz(d1);
    const [rx2, rz2] = dicePipToRxRz(d2);
    const endRot1: [number, number, number] = [rx1, 0.28, rz1];
    const endRot2: [number, number, number] = [rx2, -0.34, rz2];
    const roundKey = `${view.roomId}#${view.roundNumber}`;

    if (intro.stage === 'dice' && eng.lastDiceRoundKey !== roundKey) {
      eng.lastDiceRoundKey = roundKey;
      eng.lastDealStepAnimated = 0;
      const relBanker = (view.banker - view.mySeat + 4) % 4;
      const launchOrigins: Record<number, [THREE.Vector3, THREE.Vector3]> = {
        0: [new THREE.Vector3(-0.35, 0.55, 1.45), new THREE.Vector3(0.35, 0.55, 1.5)],
        1: [new THREE.Vector3(1.45, 0.55, -0.3), new THREE.Vector3(1.45, 0.55, 0.35)],
        2: [new THREE.Vector3(-0.35, 0.55, -1.45), new THREE.Vector3(0.35, 0.55, -1.45)],
        3: [new THREE.Vector3(-1.45, 0.55, -0.3), new THREE.Vector3(-1.45, 0.55, 0.35)],
      };
      const [s1, s2] = launchOrigins[relBanker] ?? launchOrigins[0];
      eng.diceAnim = {
        startTime: performance.now(),
        durationMs: 850,
        startPos1: s1,
        startPos2: s2,
        endPos1: DICE_END_POS1.clone(),
        endPos2: DICE_END_POS2.clone(),
        endRot1,
        endRot2,
      };
    } else if (intro.stage !== 'dice') {
      eng.lastDiceRoundKey = roundKey;
      eng.diceAnim = null;
      eng.dice1.position.copy(DICE_END_POS1);
      eng.dice1.rotation.set(endRot1[0], endRot1[1], endRot1[2]);
      eng.dice2.position.copy(DICE_END_POS2);
      eng.dice2.rotation.set(endRot2[0], endRot2[1], endRot2[2]);
    }
  }, [view.roomId, view.roundNumber, view.banker, view.mySeat, view.openingDice, intro.stage]);

  // 3B. 根据最新对局视图同步全部 3D 麻将牌、动态牌墙、牌河、副露、百搭与本家立牌
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;

    const mySeat = view.mySeat;
    const relSeat = (seat: Seat): number => (seat - mySeat + 4) % 4; // 0=下, 1=右, 2=上, 3=左
    const handScale = isPhoneLandscape ? PHONE_HAND_SCALE : HAND_SCALE;
    const handBaseY = isPhoneLandscape ? PHONE_HAND_BASE_Y : HAND_BASE_Y;
    const handBaseZ = isPhoneLandscape ? PHONE_HAND_BASE_Z : HAND_BASE_Z;
    const handRotX = isPhoneLandscape ? PHONE_HAND_ROT_X : HAND_ROT_X;
    // 手机横屏在保证四角与通道零重叠的前提下，按比例放大牌墙、牌河、副露与对手手牌（+12% ~ +14%）
    const wallScale = isPhoneLandscape ? 0.72 : WALL_SCALE;
    const wallRadius = isPhoneLandscape ? 5.56 : WALL_RADIUS;
    const wallStep = TILE_W * wallScale + 0.014;
    const oppMeldScale = isPhoneLandscape ? 0.9 : 0.8;
    const oppMeldAxis = isPhoneLandscape ? 6.88 : 6.75;
    const oppHandScale = isPhoneLandscape ? 0.96 : 0.86;
    const oppStandAxis = isPhoneLandscape ? 7.72 : 7.55;
    const oppRevealAxis = isPhoneLandscape ? 7.62 : 7.45;

    // 清理旧动态牌组（保留共享 Geometry & Material，零 GC 抖动）
    while (eng.dynamicRoot.children.length > 0) {
      eng.dynamicRoot.remove(eng.dynamicRoot.children[0]);
    }
    eng.handEntries = [];
    eng.beaconMesh.visible = false;

    const createTileMeshGroup = (
      tile: Tile | null,
      opts: {
        isBaida?: boolean;
        faceDown?: boolean;
        rimType?: 'none' | 'gold' | 'cyan' | 'rec';
        scale?: number;
      } = {},
    ): THREE.Group => {
      const g = new THREE.Group();
      g.rotation.order = 'YXZ';
      const back = new THREE.Mesh(eng.geos.backGeo, eng.backMat);
      back.castShadow = true;
      back.receiveShadow = true;
      g.add(back);

      const ivory = new THREE.Mesh(eng.geos.ivoryGeo, eng.ivoryMat);
      ivory.castShadow = true;
      ivory.receiveShadow = true;
      g.add(ivory);

      if (!opts.faceDown && tile !== null) {
        const face = new THREE.Mesh(
          eng.geos.faceGeo,
          eng.getFaceMat(tile, Boolean(opts.isBaida), tileStyle),
        );
        g.add(face);
      }

      if (opts.rimType && opts.rimType !== 'none') {
        const mat =
          opts.rimType === 'gold'
            ? eng.goldRimMat
            : opts.rimType === 'cyan'
              ? eng.cyanRimMat
              : eng.recRimMat;
        const rim = new THREE.Mesh(eng.geos.rimGeo, mat);
        g.add(rim);
      }

      if (opts.faceDown) {
        // 背面朝上翻转
        g.rotation.z = Math.PI;
        g.position.y = TILE_D;
      }

      if (opts.scale && opts.scale !== 1) {
        g.scale.setScalar(opts.scale);
      }
      return g;
    };

    // --- A & B. 真实 136 张（四家各 17 堆 × 2 层）实体牌墙 + 严格按骰子开门摸牌与原地翻百搭 ---
    const opening = view.openingDice ?? computeOpeningDiceInfo(view.banker, 3, 5);
    const startGlobalStack = opening.openWallSeat * 17 + (opening.startStackFromLeft - 1);
    const baidaWallSeat = opening.baidaWallSeat;
    const baidaStackIdx = 17 - opening.baidaStackFromRight; // 从右往左第 max(d1,d2) 堆 (0..16)

    interface WallSlot {
      ws: Seat;
      stackIdx: number;
      layer: 0 | 1; // 1=上层先摸, 0=下层后摸
    }

    const fullRing: WallSlot[] = [];
    for (let k = 0; k < 68; k++) {
      const gs = (startGlobalStack + k) % 68;
      const ws = Math.floor(gs / 17) as Seat;
      const stackIdx = gs % 17;
      fullRing.push({ ws, stackIdx, layer: 1 });
      fullRing.push({ ws, stackIdx, layer: 0 });
    }

    // 除翻出的那 1 张百搭（baidaWallSeat 上从右往左第 baidaStackFromRight 堆上层）外的 135 张可摸牌序
    const drawOrder = fullRing.filter(
      (slot) => !(slot.ws === baidaWallSeat && slot.stackIdx === baidaStackIdx && slot.layer === 1),
    );

    const drawnFromOrder =
      intro.stage === 'done'
        ? Math.max(0, Math.min(135, 135 - view.wallCount))
        : computeIntroDrawnCount(intro.stage, intro.dealStep);

    let bottomUnderBaidaPresent = false;
    for (let i = drawnFromOrder; i < drawOrder.length; i++) {
      const slot = drawOrder[i];
      if (slot.ws === baidaWallSeat && slot.stackIdx === baidaStackIdx && slot.layer === 0) {
        bottomUnderBaidaPresent = true;
      }
      const rel = relSeat(slot.ws);
      const { x: px, z: pz, rotY } = getWallSlotWorldPos(rel, slot.stackIdx, wallRadius, wallStep);
      const wt = createTileMeshGroup(null, { faceDown: true, scale: wallScale });
      wt.position.set(px, TILE_D * wallScale * (slot.layer + 1), pz);
      wt.rotation.y = rotY;
      eng.dynamicRoot.add(wt);
    }

    // 原地渲染真实百搭指示牌（开局掷骰阶段背面朝上融入 136 张牌墙，掷完骰子开始抓牌的同时立即 180° 空中翻开！
    // 若摸到翻出百搭那个位置还没人胡，自动凌空飞移到最后一张余牌的右侧平放！）
    const roundKey = `${view.roomId}#${view.roundNumber}`;
    const baidaRel = relSeat(baidaWallSeat);
    const { x: bx, z: bz, rotY: bRotY } = getWallSlotWorldPos(baidaRel, baidaStackIdx, wallRadius, wallStep);
    const baidaRevealed = intro.stage !== 'dice';
    const baidaScale = baidaRevealed ? wallScale * 1.08 : wallScale;
    const baidaBaseY = bottomUnderBaidaPresent ? TILE_D * wallScale : 0.01;
    const baidaRelocated =
      intro.stage === 'done' && drawnFromOrder >= computeBaidaRelocateThreshold(opening);

    // 末张余牌右侧空位（沿该面牌墙从左往右越过末张 1.18 墩，绝不与残余牌墙或转角重叠）
    const lastSlot = drawOrder[drawOrder.length - 1];
    const tailRel = relSeat(lastSlot.ws);
    const { x: tailX, z: tailZ, rotY: tailRotY } = getWallSlotWorldPos(
      tailRel,
      lastSlot.stackIdx + 1.18,
      wallRadius,
      wallStep,
    );

    const baidaMesh = createTileMeshGroup(view.baida, {
      isBaida: true,
      faceDown: false,
      rimType: 'none',
      scale: baidaScale,
    });
    baidaMesh.rotation.y = bRotY;

    if (intro.stage === 'dice') {
      eng.baidaSeenOnWallRoundKey = roundKey;
      eng.baidaFlipStartedRoundKey = '';
      eng.baidaFlipStartTime = 0;
      baidaMesh.rotation.z = Math.PI;
      baidaMesh.position.set(bx, baidaBaseY + TILE_D * baidaScale, bz);
      eng.baidaFlipAnim = null;
      eng.baidaMoveAnim = null;
    } else if (intro.stage === 'dealing' || intro.stage === 'flip_baida') {
      eng.baidaSeenOnWallRoundKey = roundKey;
      eng.baidaMoveAnim = null;
      if (eng.baidaFlipStartedRoundKey !== roundKey) {
        eng.baidaFlipStartedRoundKey = roundKey;
        eng.baidaFlipStartTime = performance.now();
      }
      const flipDurationMs = 480;
      const flipElapsed = performance.now() - eng.baidaFlipStartTime;
      if (flipElapsed < flipDurationMs) {
        const t = Math.max(0, Math.min(1, flipElapsed / flipDurationMs));
        const ease = 1 - Math.pow(1 - t, 3);
        const arc = Math.sin(t * Math.PI) * 0.85;
        baidaMesh.rotation.z = Math.PI * (1 - ease);
        baidaMesh.position.set(bx, baidaBaseY + TILE_D * baidaScale * (1 - ease) + arc, bz);
        eng.baidaFlipAnim = {
          group: baidaMesh,
          baseY: baidaBaseY,
          tileThick: TILE_D * baidaScale,
          startTime: eng.baidaFlipStartTime,
          durationMs: flipDurationMs,
        };
      } else {
        eng.baidaFlipAnim = null;
        baidaMesh.rotation.z = 0;
        baidaMesh.position.set(bx, baidaBaseY, bz);
      }
    } else if (baidaRelocated) {
      eng.baidaFlipAnim = null;
      baidaMesh.rotation.z = 0;
      const MOVE_DURATION_MS = 680;
      if (eng.baidaMovedRoundKey !== roundKey) {
        eng.baidaMovedRoundKey = roundKey;
        eng.baidaMoveStartTime =
          eng.baidaSeenOnWallRoundKey === roundKey ? performance.now() : 0;
      }
      const elapsed =
        eng.baidaMoveStartTime > 0 ? performance.now() - eng.baidaMoveStartTime : MOVE_DURATION_MS;
      if (elapsed < MOVE_DURATION_MS) {
        const startPos = new THREE.Vector3(bx, TILE_D * wallScale, bz);
        const endPos = new THREE.Vector3(tailX, 0.01, tailZ);
        baidaMesh.position.copy(startPos);
        baidaMesh.rotation.y = bRotY;
        eng.baidaMoveAnim = {
          group: baidaMesh,
          startPos,
          endPos,
          startRotY: bRotY,
          endRotY: tailRotY,
          baseScale: baidaScale,
          startTime: eng.baidaMoveStartTime,
          durationMs: MOVE_DURATION_MS,
        };
      } else {
        baidaMesh.position.set(tailX, 0.01, tailZ);
        baidaMesh.rotation.y = tailRotY;
        eng.baidaMoveAnim = null;
      }
    } else {
      eng.baidaSeenOnWallRoundKey = roundKey;
      baidaMesh.rotation.z = 0;
      baidaMesh.position.set(bx, baidaBaseY, bz);
      eng.baidaFlipAnim = null;
      eng.baidaMoveAnim = null;
    }
    eng.dynamicRoot.add(baidaMesh);

    // 起手发牌每批次飞牌弧线效果（从刚刚抓走的两墩 4 张牌整块飞往接牌方）
    if (intro.stage === 'dealing' && intro.dealStep > 0 && intro.dealStep !== eng.lastDealStepAnimated) {
      eng.lastDealStepAnimated = intro.dealStep;
      const pairBatch = intro.dealStep <= 12;
      const sourceIdx = drawnFromOrder - (pairBatch ? 4 : 1);
      const srcSlot = drawOrder[sourceIdx];
      if (srcSlot) {
        const srcRel = relSeat(srcSlot.ws);
        const { x: sx, z: sz, rotY: sRotY } = getWallSlotWorldPos(srcRel, srcSlot.stackIdx, wallRadius, wallStep);
        const receiverSeat = pairBatch
          ? (((view.banker + intro.dealStep - 1) % 4) as Seat)
          : view.banker;
        const recvRel = relSeat(receiverSeat);
        const targetMap: Record<number, THREE.Vector3> = {
          0: new THREE.Vector3(0, 1.0, handBaseZ - 0.5),
          1: new THREE.Vector3(oppStandAxis - 0.15, 0.7, 0),
          2: new THREE.Vector3(0, 0.7, -(oppStandAxis - 0.15)),
          3: new THREE.Vector3(-(oppStandAxis - 0.15), 0.7, 0),
        };
        const burstGroup = new THREE.Group();
        const cols = pairBatch ? 2 : 1;
        const layers = pairBatch ? 2 : 1;
        for (let b = 0; b < cols; b++) {
          for (let ly = 0; ly < layers; ly++) {
            const ft = createTileMeshGroup(null, { faceDown: true, scale: wallScale });
            ft.position.set(
              b * wallStep,
              TILE_D * wallScale * (ly + 1),
              0,
            );
            burstGroup.add(ft);
          }
        }
        burstGroup.rotation.y = sRotY;
        burstGroup.position.set(sx, TILE_D * wallScale, sz);
        eng.dynamicRoot.add(burstGroup);
        eng.dealFlyAnim = {
          group: burstGroup,
          startPos: new THREE.Vector3(sx, TILE_D * wallScale, sz),
          endPos: targetMap[recvRel] ?? targetMap[0],
          startTime: performance.now(),
          durationMs: 185,
        };
      }
    } else if (intro.stage !== 'dealing') {
      eng.dealFlyAnim = null;
    }

    // --- C. 四方牌河（三行，超出时向行尾加列） ---
    const baseRiverScale = isPhoneLandscape ? 0.89 : 0.78;
    const riverStartZ = isPhoneLandscape ? 2.56 : 2.4;
    const columnGap = isPhoneLandscape ? 0.034 : 0.036;
    const baseStepCol = TILE_W * baseRiverScale + columnGap;
    const baseStepRow = TILE_H * baseRiverScale + (isPhoneLandscape ? 0.042 : 0.044);
    const riverWidth = RIVER_BASE_COLUMNS * baseStepCol - columnGap;
    if (roundKey !== eng.lastAnimatedRoundKey) {
      eng.lastAnimatedRoundKey = roundKey;
      eng.lastAnimatedSeq = 0;
    }
    const recentEvs =
      view.recentEvents && view.recentEvents.length > 0
        ? view.recentEvents
        : view.lastEvent
          ? [view.lastEvent]
          : [];
    const unseenEvs = recentEvs.filter((e) => e.seq > eng.lastAnimatedSeq);
    const isFreshDiscard = unseenEvs.some((e) => e.kind === 'discard');
    if (unseenEvs.length > 0) {
      eng.lastAnimatedSeq = unseenEvs[unseenEvs.length - 1].seq;
    }

    for (let s = 0; s < 4; s++) {
      const seat = s as Seat;
      const rel = relSeat(seat);
      const discards = view.seats[seat].discards;
      const isLastSeat = view.lastDiscard?.seat === seat;
      const columns = getRiverColumns(discards.length);
      // 加列时保持整块牌河的宽度，让相邻座位的牌河在转角处仍有间隔。
      const fit = riverWidth / (columns * baseStepCol - columnGap);

      discards.forEach((tile, idx) => {
        const { row, column } = getRiverCell(idx);
        const isLast = isLastSeat && idx === discards.length - 1;
        const isMatch = selectedTile !== null && tile === selectedTile;

        const tg = createTileMeshGroup(tile, {
          isBaida: tile === view.baida,
          rimType: isMatch ? 'cyan' : 'none',
          scale: baseRiverScale * fit,
        });

        // 列向该座位自己的右侧延伸，行从桌心向外展开。
        const localX = (column - (columns - 1) / 2) * baseStepCol * fit;
        const localZ = riverStartZ + row * baseStepRow * fit;

        let wx = 0;
        let wz = 0;
        let rotY = 0;
        if (rel === 0) {
          wx = localX;
          wz = localZ;
          rotY = 0;
        } else if (rel === 1) {
          wx = localZ;
          wz = -localX;
          rotY = Math.PI / 2;
        } else if (rel === 2) {
          wx = -localX;
          wz = -localZ;
          rotY = Math.PI;
        } else {
          wx = -localZ;
          wz = localX;
          rotY = -Math.PI / 2;
        }

        tg.position.set(wx, 0.01, wz);
        tg.rotation.y = rotY;
        eng.dynamicRoot.add(tg);

        if (isLast) {
          eng.beaconMesh.position.set(wx, 0.84, wz);
          eng.beaconMesh.userData.baseY = 0.84;
          eng.beaconMesh.visible = true;

          // 触发真实 3D 抛牌弧线动画
          if (isFreshDiscard) {
            const originMap: Record<number, THREE.Vector3> = {
              0: new THREE.Vector3(0, 1.35, handBaseZ),
              1: new THREE.Vector3(oppStandAxis - 0.3, 1.35, 0),
              2: new THREE.Vector3(0, 1.35, -(oppStandAxis - 0.3)),
              3: new THREE.Vector3(-(oppStandAxis - 0.3), 1.35, 0),
            };
            eng.lastDiscardAnim = {
              group: tg,
              startPos: originMap[rel] ?? new THREE.Vector3(0, 1.4, 7.2),
              endPos: new THREE.Vector3(wx, 0.01, wz),
              startRotX: 0.7,
              endRotX: 0,
              startTime: performance.now(),
              durationMs: 240,
            };
          }
        }
      });
    }

    const createMeldGroup = (meld: Meld, scale: number, columnStep: number): THREE.Group => {
      const group = new THREE.Group();
      const tileThickness = TILE_D * scale;
      for (const { column, stacked, tile, faceDown } of getMeldTilePlacements(meld)) {
        const tileGroup = createTileMeshGroup(tile, {
          faceDown,
          rimType: tile !== null && tile === selectedTile ? 'cyan' : 'none',
          scale,
        });
        const stackHeight = stacked ? tileThickness : 0;
        tileGroup.position.set(
          column * columnStep,
          0.01 + stackHeight + (faceDown ? tileThickness : 0),
          0,
        );
        group.add(tileGroup);
      }
      return group;
    };

    // --- D. 三家对手副露区（本家副露在 F 段与手牌同行右置排布） ---
    const placeOpponentMelds = (seat: Seat, melds: Meld[]) => {
      if (melds.length === 0) return;
      const rel = relSeat(seat);
      if (rel === 0) return;
      const mScale = oppMeldScale;
      const tStep = TILE_W * mScale + 0.03;
      const gGap = 0.24;

      let cursor = 0;
      for (const meld of melds) {
        const group = createMeldGroup(meld, mScale, -tStep);
        if (rel === 1) {
          group.position.set(oppMeldAxis, 0, -5.6 + cursor);
          group.rotation.y = Math.PI / 2;
        } else if (rel === 2) {
          group.position.set(-6.4 + cursor, 0, -oppMeldAxis);
          group.rotation.y = Math.PI;
        } else {
          group.position.set(-oppMeldAxis, 0, 5.6 - cursor);
          group.rotation.y = -Math.PI / 2;
        }
        eng.dynamicRoot.add(group);
        cursor += MELD_COLUMNS * tStep + gGap;
      }
    };

    for (let s = 0; s < 4; s++) {
      placeOpponentMelds(s as Seat, view.seats[s as Seat].melds);
    }

    // --- E. 三家对手立体手牌（开局抓牌阶段逐批 4-4-4-1 长出，正常直立亮牌背；明牌/结算放平展示牌面） ---
    const introCounts = computeIntroSeatHandCounts(view.banker, intro.stage, intro.dealStep);
    for (let s = 0; s < 4; s++) {
      const seat = s as Seat;
      const rel = relSeat(seat);
      if (rel === 0) continue;

      const seatData = view.seats[seat];
      const reveal =
        intro.stage === 'done' &&
        Boolean(seatData.hand && (view.debugOpenHands || view.phase === 'FINISHED'));
      const fullCount = reveal ? seatData.hand!.length : seatData.handCount;
      const count =
        intro.stage === 'done' || intro.stage === 'flip_baida'
          ? fullCount
          : Math.min(fullCount, introCounts[seat]);
      const oScale = oppHandScale;
      const step = TILE_W * oScale + 0.03;

      for (let i = 0; i < count; i++) {
        const tile = reveal ? seatData.hand![i] : null;
        const tg = createTileMeshGroup(tile, {
          isBaida: tile !== null && tile === view.baida,
          faceDown: false,
          scale: oScale,
        });

        const offset = (i - (count - 1) / 2) * step;
        if (reveal) {
          // 摊牌平放
          if (rel === 1) {
            tg.position.set(oppRevealAxis, 0.01, -offset);
            tg.rotation.y = Math.PI / 2;
          } else if (rel === 2) {
            tg.position.set(-offset, 0.01, -oppRevealAxis);
            tg.rotation.y = Math.PI;
          } else {
            tg.position.set(-oppRevealAxis, 0.01, offset);
            tg.rotation.y = -Math.PI / 2;
          }
        } else {
          // 正常对局：牌直立，翠玉牌背朝外、正面朝向各自玩家
          const standY = (TILE_H * oScale) / 2 + 0.02;
          if (rel === 1) {
            tg.position.set(oppStandAxis, standY, -offset);
            tg.rotation.set(0, Math.PI / 2, 0);
            tg.rotateX(Math.PI / 2);
          } else if (rel === 2) {
            tg.position.set(-offset, standY, -oppStandAxis);
            tg.rotation.set(0, Math.PI, 0);
            tg.rotateX(Math.PI / 2);
          } else {
            tg.position.set(-oppStandAxis, standY, offset);
            tg.rotation.set(0, -Math.PI / 2, 0);
            tg.rotateX(Math.PI / 2);
          }
        }
        eng.dynamicRoot.add(tg);
      }
    }

    // --- F. 前景本家可交互 3D 立牌手牌 + 同行右侧副露区 ---
    const myData = view.seats[mySeat];
    const myMelds = myData.melds;
    const activeDealPool = dealingHand && dealingHand.length > 0 ? dealingHand : displayHand;
    const visibleMyHand =
      intro.stage === 'done'
        ? displayHand
        : activeDealPool.slice(0, Math.min(activeDealPool.length, introCounts[mySeat]));
    const handStep = TILE_W * handScale + 0.036;
    const isMyTurn = intro.stage === 'done' && view.phase === 'PLAYING' && view.turn === mySeat;
    const hasDrawnGap =
      isMyTurn && myData.lastDrawnTile !== null && visibleMyHand.length % 3 === 2;
    const extraGap = hasDrawnGap ? 0.34 : 0;
    const handSpanW =
      visibleMyHand.length > 0
        ? (visibleMyHand.length - 1) * handStep + TILE_W * handScale + extraGap
        : 0;

    // 计算本家副露总宽（同行紧邻手牌右侧平摊，与真实麻将桌一致）
    const myMeldScale = isPhoneLandscape
      ? myMelds.length >= 3
        ? 0.92
        : 1.04
      : myMelds.length >= 3
        ? 0.76
        : 0.86;
    const myMeldStep = TILE_W * myMeldScale + 0.028;
    const myMeldGroupGap = myMelds.length >= 3 ? 0.16 : 0.22;
    const meldSpanW = myMelds.length > 0
      ? (myMelds.length * MELD_COLUMNS - 1) * myMeldStep +
        TILE_W * myMeldScale +
        (myMelds.length - 1) * myMeldGroupGap
      : 0;
    const handMeldGap = myMelds.length > 0 && visibleMyHand.length > 0 ? 0.48 : 0;
    const combinedW = handSpanW + handMeldGap + meldSpanW;
    const startX = -combinedW / 2;

    const prevIntroCount =
      intro.stage === 'dealing'
        ? computeIntroSeatHandCounts(view.banker, 'dealing', Math.max(0, intro.dealStep - 1))[mySeat]
        : visibleMyHand.length;

    visibleMyHand.forEach((tile, idx) => {
      const isLastDrawn = hasDrawnGap && idx === visibleMyHand.length - 1;
      const isRec = intro.stage === 'done' && recommendedTile === tile;
      const isSel = intro.stage === 'done' && selectedIdx === idx;
      const isNewlyDealt = intro.stage === 'dealing' && idx >= prevIntroCount;
      const baseX =
        startX + (TILE_W * handScale) / 2 + idx * handStep + (isLastDrawn ? extraGap : 0);
      const baseY = handBaseY;
      const baseZ = handBaseZ;

      const wrapper = new THREE.Group();
      wrapper.position.set(baseX, isNewlyDealt ? baseY - 0.36 : baseY, baseZ);
      // 朝向镜头立体倾角（完整露出整张瓷面、底边圆角与顶部翠玉牌背厚度）
      wrapper.rotation.set(handRotX, 0, 0);

      const tileMesh = createTileMeshGroup(tile, {
        isBaida: baidaRevealed && tile === view.baida,
        rimType: isSel ? 'gold' : isRec ? 'rec' : 'none',
        scale: handScale,
      });
      tileMesh.position.set(0, -TILE_D * handScale * 0.5, 0);
      wrapper.add(tileMesh);

      // 听牌提示翠绿光珠（悬浮于该牌顶缘）
      if (isMyTurn && tingDiscardTiles.has(tile)) {
        const dot = new THREE.Mesh(eng.tingDotGeo, eng.tingDotMat);
        dot.position.set(0, TILE_D * handScale * 0.45, -TILE_H * handScale * 0.6);
        wrapper.add(dot);
      }

      // 复用共享触控碰撞盒（零 GPU 内存分配）
      const hitMesh = new THREE.Mesh(eng.hitBoxGeo, eng.hitBoxMat);
      hitMesh.scale.setScalar(handScale);
      hitMesh.userData.handIndex = idx;
      wrapper.add(hitMesh);

      const rimDummy = tileMesh.children[tileMesh.children.length - 1] as THREE.Mesh;
      eng.dynamicRoot.add(wrapper);
      eng.handEntries.push({
        group: wrapper,
        hitMesh,
        tile,
        index: idx,
        baseX,
        baseY,
        baseZ,
        currentLift: isSel ? 0.42 : isNewlyDealt ? -0.36 : 0,
        rimMesh: rimDummy,
      });
    });

    // 本家副露平摊在手牌右侧同一前景行
    if (myMelds.length > 0) {
      let cursor = startX + handSpanW + handMeldGap + (TILE_W * myMeldScale) / 2;
      const myMeldZ = isPhoneLandscape ? handBaseZ - 0.55 : handBaseZ - 0.15;
      for (const meld of myMelds) {
        const group = createMeldGroup(meld, myMeldScale, myMeldStep);
        group.position.set(cursor, 0, myMeldZ);
        eng.dynamicRoot.add(group);
        cursor += MELD_COLUMNS * myMeldStep + myMeldGroupGap;
      }
    }
  }, [view, tileStyle, displayHand, dealingHand, intro.stage, intro.dealStep, selectedIdx, selectedTile, recommendedTile, tingDiscardTiles, isPhoneLandscape]);

  return (
    <div
      ref={mountRef}
      className="mj-scene-3d"
      aria-label="枫泾麻将 3D 立体牌桌"
    />
  );
};
