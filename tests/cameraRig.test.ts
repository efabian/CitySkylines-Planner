import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CAMERA_CONFIG, MAP_HALF_SIZE_METERS } from '../src/core/constants';
import { CameraRig } from '../src/render/cameraRig';

function createCamera(): THREE.PerspectiveCamera {
  return new THREE.PerspectiveCamera(
    CAMERA_CONFIG.fovDeg,
    16 / 9,
    CAMERA_CONFIG.nearMin,
    CAMERA_CONFIG.far,
  );
}

describe('CameraRig', () => {
  it('clamps pitch angles strictly within [minPitchDeg, maxPitchDeg]', () => {
    const rig = new CameraRig(createCamera());

    rig.orbitBy(0, 10);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    expect(rig.getTelemetry().pitchDeg).toBeCloseTo(CAMERA_CONFIG.maxPitchDeg, 1);

    rig.orbitBy(0, -10);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    expect(rig.getTelemetry().pitchDeg).toBeCloseTo(CAMERA_CONFIG.minPitchDeg, 1);
  });

  it('clamps zoom distance within [minDistance, maxDistance]', () => {
    const rig = new CameraRig(createCamera());

    rig.zoomByFactor(0.0001);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    expect(rig.getTelemetry().distance).toBeCloseTo(CAMERA_CONFIG.minDistance, 1);

    rig.zoomByFactor(10000);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    expect(rig.getTelemetry().distance).toBeCloseTo(CAMERA_CONFIG.maxDistance, 1);
  });

  it('clamps world pan target within playable map bounds + pan margin', () => {
    const rig = new CameraRig(createCamera());
    const limit = MAP_HALF_SIZE_METERS + CAMERA_CONFIG.panMarginMeters;

    rig.panByWorld(999999, -999999);
    for (let i = 0; i < 60; i++) rig.update(0.05);

    const telemetry = rig.getTelemetry();
    expect(telemetry.targetX).toBeCloseTo(limit, 1);
    expect(telemetry.targetZ).toBeCloseTo(-limit, 1);
  });

  it('keeps camera safely above sampled terrain elevation', () => {
    const highMountainSampler = () => 300;
    const rig = new CameraRig(createCamera(), highMountainSampler);

    rig.zoomByFactor(0.01);
    rig.orbitBy(0, -5);
    for (let i = 0; i < 60; i++) rig.update(0.05);

    expect(rig.camera.position.y).toBeGreaterThanOrEqual(
      300 + CAMERA_CONFIG.minGroundClearance - 0.01,
    );
  });

  it('scales camera near plane upward when zoomed far out for depth precision', () => {
    const cam = createCamera();
    const rig = new CameraRig(cam);

    rig.zoomByFactor(0.01);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    const closeNear = cam.near;

    rig.zoomByFactor(500);
    for (let i = 0; i < 60; i++) rig.update(0.05);
    const farNear = cam.near;

    expect(farNear).toBeGreaterThan(closeNear);
    expect(closeNear).toBeGreaterThanOrEqual(CAMERA_CONFIG.nearMin);
    expect(farNear).toBeLessThanOrEqual(CAMERA_CONFIG.nearMax);
  });
});
