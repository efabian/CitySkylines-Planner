import * as THREE from 'three';
import {
  CAMERA_CONFIG,
  MAP_HALF_SIZE_METERS,
  isInsidePlayableMap,
  worldToTileCoords,
} from '../core/constants';
import type { CameraTelemetry } from '../core/types';

export type HeightSampler = (x: number, z: number) => number;

interface DragState {
  mode: 'none' | 'pan' | 'orbit';
  lastX: number;
  lastY: number;
}

const DEFAULT_HEIGHT_SAMPLER: HeightSampler = () => 0;

/**
 * Cities: Skylines-inspired damped RTS camera rig.
 * - WASD / Arrows / Middle-drag (or Shift+Left-drag): Pan along XZ plane scaled by distance
 * - Right-drag / Q & E: Orbit yaw & pitch (clamped 12°..85°)
 * - Scroll wheel: Logarithmic zoom (18m..3800m) toward cursor intersection on ground plane
 * - Automatically adjusts camera.near with altitude to maximize depth precision
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;

  private readonly target = new THREE.Vector3(0, 0, 0);
  private readonly desiredTarget = new THREE.Vector3(0, 0, 0);

  private yawRad: number = THREE.MathUtils.degToRad(CAMERA_CONFIG.defaultYawDeg);
  private desiredYawRad: number = this.yawRad;

  private pitchRad: number = THREE.MathUtils.degToRad(CAMERA_CONFIG.defaultPitchDeg);
  private desiredPitchRad: number = this.pitchRad;

  private distance: number = CAMERA_CONFIG.defaultDistance;
  private desiredDistance: number = this.distance;

  private heightSampler: HeightSampler = DEFAULT_HEIGHT_SAMPLER;
  private readonly pressedKeys = new Set<string>();
  private readonly drag: DragState = { mode: 'none', lastX: 0, lastY: 0 };

  private domElement: HTMLElement | null = null;
  private onUserPanCallback: (() => void) | null = null;
  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  private readonly minPitchRad = THREE.MathUtils.degToRad(CAMERA_CONFIG.minPitchDeg);
  private readonly maxPitchRad = THREE.MathUtils.degToRad(CAMERA_CONFIG.maxPitchDeg);
  private readonly panLimit = MAP_HALF_SIZE_METERS + CAMERA_CONFIG.panMarginMeters;

  constructor(camera: THREE.PerspectiveCamera, heightSampler?: HeightSampler) {
    this.camera = camera;
    if (heightSampler) {
      this.heightSampler = heightSampler;
    }
    this.applyCameraTransform();
  }

  public setHeightSampler(sampler: HeightSampler): void {
    this.heightSampler = sampler;
    this.applyCameraTransform();
  }

  public setOnUserPan(callback: (() => void) | null): void {
    this.onUserPanCallback = callback;
  }

  /**
   * Smoothly guides the camera behind a moving vehicle without snapping abruptly.
   */
  public followPose(x: number, y: number, z: number, vehicleYawRad: number): void {
    this.desiredTarget.set(
      THREE.MathUtils.clamp(x, -this.panLimit, this.panLimit),
      y + 2.2,
      THREE.MathUtils.clamp(z, -this.panLimit, this.panLimit),
    );
    // Position camera behind the vehicle (opposite its heading) with gentle shortest-arc yaw wrap
    const targetCamYaw = vehicleYawRad + Math.PI;
    let deltaYaw = targetCamYaw - this.desiredYawRad;
    while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
    while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
    this.desiredYawRad += deltaYaw * 0.14;
    this.desiredPitchRad = THREE.MathUtils.degToRad(19);
    this.desiredDistance = 48;
  }

  public attach(element: HTMLElement): void {
    this.detach();
    this.domElement = element;
    element.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    element.addEventListener('wheel', this.onWheel, { passive: false });
    element.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
  }

  public detach(): void {
    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.onPointerDown);
      this.domElement.removeEventListener('wheel', this.onWheel);
      this.domElement.removeEventListener('contextmenu', this.onContextMenu);
      this.domElement = null;
    }
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.pressedKeys.clear();
    this.drag.mode = 'none';
  }

  public reset(): void {
    this.desiredTarget.set(0, 0, 0);
    this.desiredYawRad = THREE.MathUtils.degToRad(CAMERA_CONFIG.defaultYawDeg);
    this.desiredPitchRad = THREE.MathUtils.degToRad(CAMERA_CONFIG.defaultPitchDeg);
    this.desiredDistance = CAMERA_CONFIG.defaultDistance;
  }

  public panByWorld(dx: number, dz: number): void {
    this.desiredTarget.x = THREE.MathUtils.clamp(
      this.desiredTarget.x + dx,
      -this.panLimit,
      this.panLimit,
    );
    this.desiredTarget.z = THREE.MathUtils.clamp(
      this.desiredTarget.z + dz,
      -this.panLimit,
      this.panLimit,
    );
  }

  public orbitBy(deltaYawRad: number, deltaPitchRad: number): void {
    this.desiredYawRad += deltaYawRad;
    this.desiredPitchRad = THREE.MathUtils.clamp(
      this.desiredPitchRad + deltaPitchRad,
      this.minPitchRad,
      this.maxPitchRad,
    );
  }

  public zoomByFactor(factor: number): void {
    this.desiredDistance = THREE.MathUtils.clamp(
      this.desiredDistance * factor,
      CAMERA_CONFIG.minDistance,
      CAMERA_CONFIG.maxDistance,
    );
  }

  public focusOn(x: number, z: number, distance?: number): void {
    this.desiredTarget.x = THREE.MathUtils.clamp(x, -this.panLimit, this.panLimit);
    this.desiredTarget.z = THREE.MathUtils.clamp(z, -this.panLimit, this.panLimit);
    if (distance !== undefined) {
      this.desiredDistance = THREE.MathUtils.clamp(
        distance,
        CAMERA_CONFIG.minDistance,
        CAMERA_CONFIG.maxDistance,
      );
    }
  }

  public update(deltaSec: number): void {
    const dt = Math.min(Math.max(deltaSec, 0), 0.1);
    this.applyKeyboardInput(dt);

    const alpha = 1 - Math.exp(-CAMERA_CONFIG.dampingLambda * dt);

    this.target.x = THREE.MathUtils.lerp(this.target.x, this.desiredTarget.x, alpha);
    this.target.z = THREE.MathUtils.lerp(this.target.z, this.desiredTarget.z, alpha);
    const groundY = this.heightSampler(this.target.x, this.target.z);
    this.target.y = THREE.MathUtils.lerp(this.target.y, groundY, alpha);

    this.yawRad = THREE.MathUtils.lerp(this.yawRad, this.desiredYawRad, alpha);
    this.pitchRad = THREE.MathUtils.lerp(this.pitchRad, this.desiredPitchRad, alpha);
    this.distance = THREE.MathUtils.lerp(this.distance, this.desiredDistance, alpha);

    this.applyCameraTransform();
  }

  public getTelemetry(): CameraTelemetry {
    const tile = worldToTileCoords(this.target.x, this.target.z);
    const normalizedYaw = (((THREE.MathUtils.radToDeg(this.yawRad) % 360) + 360) % 360);
    return {
      targetX: this.target.x,
      targetZ: this.target.z,
      distance: this.distance,
      altitude: this.camera.position.y,
      yawDeg: normalizedYaw,
      pitchDeg: THREE.MathUtils.radToDeg(this.pitchRad),
      activeTileX: tile.tx,
      activeTileZ: tile.tz,
      insidePlayable: isInsidePlayableMap(this.target.x, this.target.z),
    };
  }

  private applyKeyboardInput(dt: number): void {
    if (this.pressedKeys.size === 0 || dt <= 0) return;

    let forwardInput = 0;
    let rightInput = 0;
    let orbitInput = 0;
    let pitchInput = 0;

    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) forwardInput += 1;
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) forwardInput -= 1;
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) rightInput += 1;
    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) rightInput -= 1;
    if (this.pressedKeys.has('KeyQ')) orbitInput -= 1;
    if (this.pressedKeys.has('KeyE')) orbitInput += 1;
    if (this.pressedKeys.has('KeyR')) pitchInput += 1;
    if (this.pressedKeys.has('KeyF')) pitchInput -= 1;

    if (forwardInput !== 0 || rightInput !== 0) {
      this.onUserPanCallback?.();
      const length = Math.hypot(forwardInput, rightInput);
      const normForward = forwardInput / length;
      const normRight = rightInput / length;

      // Horizontal camera basis vectors
      this.forwardVec.set(-Math.sin(this.yawRad), 0, -Math.cos(this.yawRad));
      this.rightVec.set(Math.cos(this.yawRad), 0, -Math.sin(this.yawRad));

      const panSpeed = Math.max(this.distance * CAMERA_CONFIG.keyPanSpeedFactor, 24);
      const dx = (this.forwardVec.x * normForward + this.rightVec.x * normRight) * panSpeed * dt;
      const dz = (this.forwardVec.z * normForward + this.rightVec.z * normRight) * panSpeed * dt;
      this.panByWorld(dx, dz);
    }

    if (orbitInput !== 0 || pitchInput !== 0) {
      this.orbitBy(
        orbitInput * CAMERA_CONFIG.keyOrbitSpeedRad * dt,
        pitchInput * CAMERA_CONFIG.keyOrbitSpeedRad * 0.75 * dt,
      );
    }
  }

  private applyCameraTransform(): void {
    const horizDist = this.distance * Math.cos(this.pitchRad);
    const vertDist = this.distance * Math.sin(this.pitchRad);

    const camX = this.target.x + Math.sin(this.yawRad) * horizDist;
    const camZ = this.target.z + Math.cos(this.yawRad) * horizDist;
    const rawCamY = this.target.y + vertDist;

    const terrainUnderCamera = this.heightSampler(camX, camZ);
    const clampedCamY = Math.max(rawCamY, terrainUnderCamera + CAMERA_CONFIG.minGroundClearance);

    this.camera.position.set(camX, clampedCamY, camZ);
    this.camera.lookAt(this.target);

    // Dynamic near-plane keeps depth precision crisp across 18km far plane
    const nextNear = THREE.MathUtils.clamp(
      this.distance * 0.0025,
      CAMERA_CONFIG.nearMin,
      CAMERA_CONFIG.nearMax,
    );
    if (Math.abs(this.camera.near - nextNear) > 0.05) {
      this.camera.near = nextNear;
      this.camera.updateProjectionMatrix();
    }
  }

  private readonly onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button === 2) {
      this.drag.mode = 'orbit';
    } else if (event.button === 1 || (event.button === 0 && event.shiftKey)) {
      this.drag.mode = 'pan';
    } else {
      return;
    }

    this.drag.lastX = event.clientX;
    this.drag.lastY = event.clientY;
    this.domElement?.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.drag.mode === 'none') return;

    const dx = event.clientX - this.drag.lastX;
    const dy = event.clientY - this.drag.lastY;
    this.drag.lastX = event.clientX;
    this.drag.lastY = event.clientY;

    if (this.drag.mode === 'orbit') {
      this.orbitBy(-dx * CAMERA_CONFIG.orbitSensitivity, dy * CAMERA_CONFIG.orbitSensitivity);
    } else if (this.drag.mode === 'pan') {
      this.onUserPanCallback?.();
      const worldPerPixel = (this.distance * 0.00145);
      this.forwardVec.set(-Math.sin(this.yawRad), 0, -Math.cos(this.yawRad));
      this.rightVec.set(Math.cos(this.yawRad), 0, -Math.sin(this.yawRad));

      const moveX = (-dx * this.rightVec.x + dy * this.forwardVec.x) * worldPerPixel;
      const moveZ = (-dx * this.rightVec.z + dy * this.forwardVec.z) * worldPerPixel;
      this.panByWorld(moveX, moveZ);
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.drag.mode !== 'none') {
      this.drag.mode = 'none';
      if (this.domElement?.hasPointerCapture?.(event.pointerId)) {
        this.domElement.releasePointerCapture(event.pointerId);
      }
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const clampedDelta = THREE.MathUtils.clamp(event.deltaY, -240, 240);
    const zoomFactor = Math.exp(clampedDelta * CAMERA_CONFIG.zoomSensitivity);

    const prevDesired = this.desiredDistance;
    this.zoomByFactor(zoomFactor);

    // Zoom slightly toward cursor raycast intersection on ground plane when zooming in
    if (this.domElement && clampedDelta < 0 && this.desiredDistance < prevDesired) {
      const rect = this.domElement.getBoundingClientRect();
      this.ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(this.ndc, this.camera);
      this.groundPlane.constant = -this.target.y;

      if (this.raycaster.ray.intersectPlane(this.groundPlane, this.hitPoint)) {
        const pullRatio = (1 - this.desiredDistance / prevDesired) * 0.45;
        this.panByWorld(
          (this.hitPoint.x - this.desiredTarget.x) * pullRatio,
          (this.hitPoint.z - this.desiredTarget.z) * pullRatio,
        );
      }
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
      return;
    }
    if (event.code === 'Home') {
      this.reset();
      return;
    }
    this.pressedKeys.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly onWindowBlur = (): void => {
    this.pressedKeys.clear();
    this.drag.mode = 'none';
  };
}
