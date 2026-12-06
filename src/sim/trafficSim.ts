import { createRng, type SeededRng } from '../core/prng';
import {
  sampleLanePose,
  type DirectedLane,
  type LaneGraph,
  type LaneSamplePose,
  type TrafficSignalNode,
} from './laneGraph';

export type VehicleTypeId = 0 | 1 | 2 | 3; // 0 = Sedan, 1 = Van/SUV, 2 = Bus/Truck, 3 = Train
export type SignalLightState = 'green' | 'amber' | 'red';

export interface VehicleAgent {
  id: number;
  type: VehicleTypeId;
  colorIdx: number;
  lengthMeters: number;
  laneId: number;
  s: number;
  speed: number; // m/s
  maxSpeedFactor: number;
  braking: boolean;
  route: number[];
  routeCursor: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export interface TrafficTelemetry {
  activeVehicles: number;
  activeTrains: number;
  trafficFlowPct: number;
  averageSpeedKmh: number;
}

const MAX_ROAD_VEHICLES = 900;
const MAX_TRAINS = 24;
const SIGNAL_CYCLE_SEC = 18.0;
const SIGNAL_HALF_SEC = 9.0;
const SIGNAL_GREEN_SEC = 7.4;

const VEHICLE_LENGTHS: Record<VehicleTypeId, number> = {
  0: 4.5, // Sedan
  1: 5.3, // Van / SUV
  2: 9.4, // City Bus / Cargo Truck
  3: 20.0, // Commuter Train
};

/**
 * Evaluates a 2-phase orthogonal intersection signal light at simTimeSec.
 */
export function evaluateSignalLight(
  signal: TrafficSignalNode,
  group: 0 | 1,
  simTimeSec: number,
): SignalLightState {
  const t = (((simTimeSec + signal.phaseOffsetSec) % SIGNAL_CYCLE_SEC) + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC;
  const localT = group === 0 ? t : (t + SIGNAL_HALF_SEC) % SIGNAL_CYCLE_SEC;
  if (localT < SIGNAL_GREEN_SEC) return 'green';
  if (localT < SIGNAL_HALF_SEC) return 'amber';
  return 'red';
}

/**
 * Real-time car-following (IDM-lite) multi-lane vehicle & commuter train simulation
 * with signalized intersections, A* route following, braking states, and per-segment congestion telemetry.
 */
export class TrafficSim {
  public readonly vehicles: VehicleAgent[] = [];
  public readonly segmentCongestion = new Map<number, number>(); // segmentId -> [0..1] congestion

  private readonly laneOccupancy = new Map<number, VehicleAgent[]>();
  private readonly poseScratch: LaneSamplePose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private rng: SeededRng = createRng('traffic-sim-01');
  private nextVehicleId = 1;
  private simTimeSec = 0;
  private spawnAccumSec = 0;
  private trafficFlowPct = 100;
  private averageSpeedKmh = 55;

  public reset(seed = 'traffic-sim-01'): void {
    this.vehicles.length = 0;
    this.segmentCongestion.clear();
    this.laneOccupancy.clear();
    this.rng = createRng(`${seed}:traffic`);
    this.nextVehicleId = 1;
    this.simTimeSec = 0;
    this.spawnAccumSec = 0;
    this.trafficFlowPct = 100;
    this.averageSpeedKmh = 55;
  }

  public getSimTimeSec(): number {
    return this.simTimeSec;
  }

  public getVehicleById(id: number): VehicleAgent | undefined {
    return this.vehicles.find((v) => v.id === id);
  }

  public pickRandomRoadVehicle(): VehicleAgent | null {
    const roadVehicles = this.vehicles.filter((v) => v.type !== 3);
    if (roadVehicles.length === 0) return this.vehicles[0] ?? null;
    return roadVehicles[Math.floor(this.rng.nextFloat() * roadVehicles.length)] ?? null;
  }

  /**
   * Re-validates all vehicles after a road graph edit (pruning vehicles whose lane disappeared)
   * and pre-populates initial highway/city traffic so the map immediately feels alive.
   */
  public syncWithLaneGraph(laneGraph: LaneGraph, estimatedPopulation: number): void {
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i]!;
      const lane = laneGraph.lanesById.get(v.laneId);
      if (!lane) {
        this.vehicles.splice(i, 1);
      } else {
        v.s = Math.min(v.s, Math.max(0, lane.length - 2));
        v.route = [lane.id];
        v.routeCursor = 0;
        sampleLanePose(lane, v.s, this.poseScratch);
        v.x = this.poseScratch.x;
        v.y = this.poseScratch.y;
        v.z = this.poseScratch.z;
        v.yaw = this.poseScratch.yaw;
        v.pitch = this.poseScratch.pitch;
      }
    }

    const desiredRoad = this.computeTargetRoadVehicleCount(laneGraph, estimatedPopulation);
    const currentRoad = this.vehicles.filter((v) => v.type !== 3).length;
    const initialBurst = Math.min(desiredRoad - currentRoad, 260);
    for (let i = 0; i < initialBurst; i++) {
      this.spawnVehicle(laneGraph, false, true);
    }

    const desiredTrains = Math.min(MAX_TRAINS, Math.floor(laneGraph.railLaneIds.length / 2));
    const currentTrains = this.vehicles.filter((v) => v.type === 3).length;
    for (let i = 0; i < desiredTrains - currentTrains; i++) {
      this.spawnVehicle(laneGraph, true, true);
    }
  }

  public step(
    deltaSec: number,
    laneGraph: LaneGraph,
    estimatedPopulation: number,
  ): TrafficTelemetry {
    const dt = Math.min(Math.max(deltaSec, 0), 0.1);
    if (dt <= 0 || laneGraph.lanes.length === 0) {
      return this.getTelemetry();
    }

    this.simTimeSec += dt;

    // 1. Gradual spawning up to dynamic road/population budget
    this.spawnAccumSec += dt;
    if (this.spawnAccumSec >= 0.25) {
      this.spawnAccumSec = 0;
      const targetRoad = this.computeTargetRoadVehicleCount(laneGraph, estimatedPopulation);
      let roadCount = 0;
      let trainCount = 0;
      for (let i = 0; i < this.vehicles.length; i++) {
        if (this.vehicles[i]!.type === 3) trainCount += 1;
        else roadCount += 1;
      }

      const toSpawn = Math.min(6, targetRoad - roadCount);
      for (let i = 0; i < toSpawn; i++) {
        this.spawnVehicle(laneGraph, false, false);
      }

      const targetTrains = Math.min(MAX_TRAINS, Math.floor(laneGraph.railLaneIds.length / 2));
      if (trainCount < targetTrains) {
        this.spawnVehicle(laneGraph, true, false);
      }
    }

    // 2. Bucket vehicles by lane and sort front-to-back (descending s) for O(1) leader lookup
    this.laneOccupancy.clear();
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i]!;
      let list = this.laneOccupancy.get(v.laneId);
      if (!list) {
        list = [];
        this.laneOccupancy.set(v.laneId, list);
      }
      list.push(v);
    }

    for (const list of this.laneOccupancy.values()) {
      if (list.length > 1) {
        list.sort((a, b) => b.s - a.s);
      }
    }

    // 3. Integrate car-following acceleration, signal stops, and lane transitions
    const segSpeedRatioSum = new Map<number, number>();
    const segVehicleCount = new Map<number, number>();
    let totalSpeedRatio = 0;
    let totalSpeedMps = 0;
    let roadActive = 0;

    for (const [laneId, list] of this.laneOccupancy.entries()) {
      const lane = laneGraph.lanesById.get(laneId);
      if (!lane) continue;

      const signal =
        lane.signalGroup >= 0 ? laneGraph.signals.get(lane.toNodeId) ?? null : null;
      const lightState: SignalLightState =
        signal && (lane.signalGroup === 0 || lane.signalGroup === 1)
          ? evaluateSignalLight(signal, lane.signalGroup, this.simTimeSec)
          : 'green';

      for (let idx = 0; idx < list.length; idx++) {
        const v = list[idx]!;
        const desiredSpeed = lane.speedLimitMps * v.maxSpeedFactor;
        let targetSpeed = desiredSpeed;

        // Check distance to leading vehicle on the same lane
        if (idx > 0) {
          const lead = list[idx - 1]!;
          const bumperGap = lead.s - v.s - 0.5 * (lead.lengthMeters + v.lengthMeters);
          const safeGap = 3.8 + v.speed * 0.85;
          if (bumperGap < safeGap) {
            const ratio = Math.max(0, (bumperGap - 2.2) / Math.max(1, safeGap - 2.2));
            targetSpeed = Math.min(targetSpeed, Math.min(lead.speed, desiredSpeed) * ratio);
          }
        }

        // Obey red/amber traffic lights before crossing the stop line
        if (lightState !== 'green') {
          const stopLineS = Math.max(4, lane.length - 8.5);
          const distToStop = stopLineS - v.s;
          if (distToStop > -0.5 && distToStop < 28) {
            if (distToStop <= 2.2) {
              targetSpeed = 0;
            } else {
              const brakeRatio = Math.max(0, (distToStop - 1.5) / 26.5);
              targetSpeed = Math.min(targetSpeed, desiredSpeed * brakeRatio * brakeRatio);
            }
          }
        }

        // Smooth acceleration / braking kinematics
        const prevSpeed = v.speed;
        if (targetSpeed < v.speed) {
          const decel = v.type === 3 ? 6.5 : 15.0;
          v.speed = Math.max(targetSpeed, v.speed - decel * dt);
        } else {
          const accel = v.type === 3 ? 4.2 : v.type === 2 ? 4.8 : 7.2;
          v.speed = Math.min(targetSpeed, v.speed + accel * dt);
        }

        v.braking = v.type !== 3 && (v.speed < prevSpeed - 0.08 || (v.speed < 1.2 && targetSpeed < 1.0));
        v.s += v.speed * dt;

        // Advance onto next lane when crossing lane end
        if (v.s >= lane.length) {
          const overflow = v.s - lane.length;
          const nextLane = this.advanceToNextLane(v, lane, laneGraph);
          if (nextLane) {
            v.laneId = nextLane.id;
            v.s = Math.min(overflow, Math.max(0, nextLane.length - 1));
            sampleLanePose(nextLane, v.s, this.poseScratch);
          } else {
            // Reached outside map exit: recycle seamlessly to a fresh route!
            v.s = -1;
            continue;
          }
        } else {
          sampleLanePose(lane, v.s, this.poseScratch);
        }

        v.x = this.poseScratch.x;
        v.y = this.poseScratch.y;
        v.z = this.poseScratch.z;
        v.yaw = this.poseScratch.yaw;
        v.pitch = this.poseScratch.pitch;

        if (v.type !== 3) {
          const speedRatio = Math.min(1, v.speed / Math.max(1, lane.speedLimitMps));
          totalSpeedRatio += speedRatio;
          totalSpeedMps += v.speed;
          roadActive += 1;
          segSpeedRatioSum.set(
            lane.segmentId,
            (segSpeedRatioSum.get(lane.segmentId) ?? 0) + speedRatio,
          );
          segVehicleCount.set(
            lane.segmentId,
            (segVehicleCount.get(lane.segmentId) ?? 0) + 1,
          );
        }
      }
    }

    // Prune recycled vehicles that exited map borders
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      if (this.vehicles[i]!.s < 0) {
        this.vehicles.splice(i, 1);
      }
    }

    // 4. Smoothly update per-segment congestion ratios [0 = free, 1 = congested]
    for (const [segId, prev] of this.segmentCongestion.entries()) {
      if (!segVehicleCount.has(segId)) {
        const decayed = prev * Math.max(0, 1 - dt * 0.45);
        if (decayed < 0.01) this.segmentCongestion.delete(segId);
        else this.segmentCongestion.set(segId, decayed);
      }
    }

    for (const [segId, count] of segVehicleCount.entries()) {
      const avgRatio = (segSpeedRatioSum.get(segId) ?? 1) / count;
      const instantCongestion = Math.max(0, Math.min(1, 1 - avgRatio));
      const prev = this.segmentCongestion.get(segId) ?? instantCongestion;
      this.segmentCongestion.set(segId, prev + (instantCongestion - prev) * Math.min(1, dt * 1.4));
    }

    if (roadActive > 0) {
      const instFlow = (totalSpeedRatio / roadActive) * 100;
      const instKmh = (totalSpeedMps / roadActive) * 3.6;
      this.trafficFlowPct = this.trafficFlowPct + (instFlow - this.trafficFlowPct) * Math.min(1, dt * 1.8);
      this.averageSpeedKmh = this.averageSpeedKmh + (instKmh - this.averageSpeedKmh) * Math.min(1, dt * 1.8);
    } else {
      this.trafficFlowPct = 100;
      this.averageSpeedKmh = 0;
    }

    return this.getTelemetry();
  }

  public getTelemetry(): TrafficTelemetry {
    let trains = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i]!.type === 3) trains += 1;
    }
    return {
      activeVehicles: this.vehicles.length - trains,
      activeTrains: trains,
      trafficFlowPct: Math.round(this.trafficFlowPct),
      averageSpeedKmh: Math.round(this.averageSpeedKmh),
    };
  }

  private computeTargetRoadVehicleCount(
    laneGraph: LaneGraph,
    estimatedPopulation: number,
  ): number {
    if (laneGraph.roadLaneIds.length === 0) return 0;
    const roadBase = Math.floor(laneGraph.totalRoadLaneMeters / 92);
    const cityBonus = Math.floor(estimatedPopulation / 70);
    return Math.max(12, Math.min(MAX_ROAD_VEHICLES, roadBase + cityBonus));
  }

  private advanceToNextLane(
    v: VehicleAgent,
    currentLane: DirectedLane,
    laneGraph: LaneGraph,
  ): DirectedLane | null {
    // Follow pre-planned A* route if available
    if (v.routeCursor + 1 < v.route.length) {
      const nextId = v.route[v.routeCursor + 1]!;
      const next = laneGraph.lanesById.get(nextId);
      if (next && next.fromNodeId === currentLane.toNodeId) {
        v.routeCursor += 1;
        return next;
      }
    }

    // Otherwise pick a valid continuing lane (or despawn cleanly at outside map edge)
    if (currentLane.nextLaneIds.length > 0) {
      const pick =
        currentLane.nextLaneIds[Math.floor(this.rng.nextFloat() * currentLane.nextLaneIds.length)]!;
      const next = laneGraph.lanesById.get(pick) ?? null;
      if (next) {
        v.route = [next.id];
        v.routeCursor = 0;
        return next;
      }
    }

    // Dead-end road: U-turn unless at map border outside connection
    if (currentLane.uTurnLaneId !== null && !currentLane.isOutsideEntry) {
      const uLane = laneGraph.lanesById.get(currentLane.uTurnLaneId) ?? null;
      if (uLane) {
        v.route = [uLane.id];
        v.routeCursor = 0;
        return uLane;
      }
    }

    return null;
  }

  private spawnVehicle(
    laneGraph: LaneGraph,
    isTrain: boolean,
    randomOffsetAlongLane: boolean,
  ): void {
    const pool = isTrain ? laneGraph.railLaneIds : laneGraph.roadLaneIds;
    if (pool.length === 0) return;

    const startLaneId = pool[Math.floor(this.rng.nextFloat() * pool.length)]!;
    const startLane = laneGraph.lanesById.get(startLaneId);
    if (!startLane || startLane.length < 14) return;

    // Pick a random distant goal node and compute an A* route
    const goalLaneId = pool[Math.floor(this.rng.nextFloat() * pool.length)]!;
    const goalLane = laneGraph.lanesById.get(goalLaneId);
    const route =
      goalLane && goalLane.toNodeId !== startLane.fromNodeId
        ? laneGraph.findPath(startLane.id, goalLane.toNodeId, 120) ?? [startLane.id]
        : [startLane.id];

    const startS = randomOffsetAlongLane
      ? this.rng.nextRange(4, Math.max(5, startLane.length - 8))
      : 2;

    // Avoid spawning directly on top of another vehicle on that lane
    const existing = this.laneOccupancy.get(startLane.id);
    if (existing) {
      for (let i = 0; i < existing.length; i++) {
        if (Math.abs(existing[i]!.s - startS) < 14) return;
      }
    }

    let type: VehicleTypeId = 0;
    if (isTrain) {
      type = 3;
    } else {
      const r = this.rng.nextFloat();
      type = r < 0.66 ? 0 : r < 0.88 ? 1 : 2;
    }

    sampleLanePose(startLane, startS, this.poseScratch);

    this.vehicles.push({
      id: this.nextVehicleId++,
      type,
      colorIdx: Math.floor(this.rng.nextFloat() * 10),
      lengthMeters: VEHICLE_LENGTHS[type],
      laneId: startLane.id,
      s: startS,
      speed: startLane.speedLimitMps * (randomOffsetAlongLane ? 0.72 : 0.45),
      maxSpeedFactor: this.rng.nextRange(0.86, 1.14),
      braking: false,
      route,
      routeCursor: 0,
      x: this.poseScratch.x,
      y: this.poseScratch.y,
      z: this.poseScratch.z,
      yaw: this.poseScratch.yaw,
      pitch: this.poseScratch.pitch,
    });
  }
}
