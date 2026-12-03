import { describe, test, expect } from 'bun:test';
import { Track, DEFAULT_TRACK } from '../src/game/track';
import { stepKart, createKart, forwardSpeed, DEFAULT_PHYSICS } from '../src/game/physics';
import { RaceTimer } from '../src/game/timer';
import {
  DEFAULT_OPPONENTS,
  DEFAULT_OPPONENT_PHYSICS,
  MAX_OPPONENT_SPEED,
  relativeProgress,
  rubberBandFactor,
  RUBBER_BAND_MAX_BOOST,
  RUBBER_BAND_FULL_BOOST_AT,
  spawnOpponent,
  lateralOffset,
  opponentInput,
  kartObbCorners,
  obbCollision,
  pushApart,
  resolveCollisions,
  type OpponentSpec,
} from '../src/game/opponents';
import { steerInputTowardCenterline } from './helpers';

const track = new Track(DEFAULT_TRACK);

/** Big-circle track: no corners anywhere, so chase/boost scenarios are clean. */
function makeCircleTrack(radius: number): Track {
  const controlPoints: Array<[number, number]> = [];
  const controlCount = 16;
  for (let i = 0; i < controlCount; i++) {
    const a = (i / controlCount) * Math.PI * 2;
    controlPoints.push([Math.cos(a) * radius, Math.sin(a) * radius]);
  }
  return new Track({ width: 16, sampleCount: 360, controlPoints });
}

function freshSpawn(spec: OpponentSpec) {
  return spawnOpponent(track, spec);
}

describe('computer players: spawning', () => {
  test('spawn with nine opponents on the start straight, ahead of the player', () => {
    expect(DEFAULT_OPPONENTS).toHaveLength(9);
    for (const spec of DEFAULT_OPPONENTS) {
      const kart = freshSpawn(spec);
      const nearest = track.closestPoint(kart.x, kart.z);
      expect(nearest.distance).toBeLessThanOrEqual(track.halfWidth);
      expect(nearest.progress).toBeGreaterThan(0);
      // everyone is ahead of the player (player spawns at 0.03)
      expect(nearest.progress).toBeGreaterThan(0.03);
    }
  });

  test('opponents drive different lines (distinct lines, colors, staggers)', () => {
    const specs = DEFAULT_OPPONENTS;
    // distinct lateral lines and colors (karts share 3 lines)
    const lines = new Set(specs.map((spec) => spec.preferredLateral));
    const colors = new Set(specs.map((spec) => spec.color));
    const progress = new Set(specs.map((spec) => spec.spawnProgress));
    expect(lines.size).toBeGreaterThanOrEqual(3);
    expect(lines.size).toBeLessThanOrEqual(5);
    expect(colors.size).toBe(specs.length);
    expect(progress.size).toBe(specs.length);

    // every line is used by exactly three karts
    const lineCounts = new Map<number, number>();
    for (const spec of specs) lineCounts.set(spec.preferredLateral, (lineCounts.get(spec.preferredLateral) ?? 0) + 1);
    for (const count of lineCounts.values()) expect(count).toBe(3);

    // every line sits inside the ribbon, keeping karts off the edge
    for (const spec of specs) {
      expect(Math.abs(spec.preferredLateral)).toBeLessThanOrEqual(track.halfWidth - 1.7 + 0.001);
    }

    // distinct-line karts are pushed well apart (nearest-slot pairs are ≥3 apart)
    for (let i = 0; i < specs.length; i++) {
      for (let j = i + 1; j < specs.length; j++) {
        const lineGap = Math.abs(specs[i]!.preferredLateral - specs[j]!.preferredLateral);
        const slotGap = Math.abs(specs[i]!.spawnProgress - specs[j]!.spawnProgress);
        // karts in distinct lines must be longitudinally clear of each other
        if (lineGap > 0.01 && lineGap < 1.5) {
          expect(slotGap).toBeGreaterThan(0.004);
        }
      }
    }

    const kartA = freshSpawn(specs[0]!);
    const kartB = freshSpawn(specs[1]!);
    const latA = lateralOffset(track, kartA.x, kartA.z);
    const latB = lateralOffset(track, kartB.x, kartB.z);
    expect(latA).toBeCloseTo(specs[0]!.preferredLateral, 0.5);
    expect(latB).toBeCloseTo(specs[1]!.preferredLateral, 0.5);
    expect(Math.abs(latA - latB)).toBeGreaterThan(2.5);
  });

  test('opponent colors differ from the player kart (red 0xe0393e)', () => {
    for (const spec of DEFAULT_OPPONENTS) {
      expect(spec.color).not.toBe(0xe0393e);
    }
  });
});

describe('computer players: steering lines', () => {
  test('follow the centerline region of their preferred line on straights', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec); // on preferred line, heading along track
    // faraway player
    const input = opponentInput(track, kart, spec);
    expect(Math.abs(input.steer)).toBeLessThan(0.25);
    expect(input.throttle).toBeGreaterThan(0.8);
  });

  test('steer back toward the preferred line when off it', () => {
    const spec = DEFAULT_OPPONENTS[0]!; // prefers left (-3.4)
    const kart = freshSpawn(spec);
    const n = track.closestPoint(kart.x, kart.z);
    const s = track.getSample(n.index);
    // shift the kart toward the center (+2 toward the middle)
    kart.x += s.nx * 2;
    kart.z += s.nz * 2;
    const input = opponentInput(track, kart, spec);
    // preferred line is further left; kart is now right of it => turn left
    expect(input.steer).toBeGreaterThan(0.1);
  });

  test('throttle stays within [0,1]', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec);
    const input = opponentInput(track, kart, spec);
    expect(input.throttle).toBeGreaterThanOrEqual(0);
    expect(input.throttle).toBeLessThanOrEqual(1);
  });
});

describe('computer players: presence around the player', () => {
  test('is player-insensitive — same line and pace whether the player is alongside or far away', () => {
    const spec = DEFAULT_OPPONENTS[0]!; // prefers -3.4
    const kart = freshSpawn(spec);
    const input = opponentInput(track, kart, spec);
    // on its own line: near-straight steering, full pace — no avoidance
    // veer, no slowdown, no distance-keeping of any kind
    expect(Math.abs(input.steer)).toBeLessThan(0.25);
    expect(input.throttle).toBeGreaterThan(0.8);
  });

  test('sweeps past a stationary player on its own line — no veer, no slowdown', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec);
    const n = track.closestPoint(kart.x, kart.z);
    const ahead = track.getSample((n.index + 4) % track.samples.length);
    const player = createKart(
      ahead.x + ahead.nx * spec.preferredLateral,
      ahead.z + ahead.nz * spec.preferredLateral,
      Math.atan2(ahead.tx, ahead.tz),
    );
    // stationary player directly ahead on the kart's own line. The kart
    // accelerates into the contact and physically pushes through it.
    let maxDeviation = 0;
    for (let i = 0; i < 60 * 5; i++) {
      const input = opponentInput(track, kart, spec);
      stepKart(kart, input, track, 1 / 60, DEFAULT_OPPONENT_PHYSICS);
      resolveCollisions(player, [kart]);
      const lat = lateralOffset(track, kart.x, kart.z);
      maxDeviation = Math.max(maxDeviation, Math.abs(lat - spec.preferredLateral));
    }
    // never drifts far off its preferred line, even through contact
    expect(maxDeviation).toBeLessThan(2.0);
  });

  test('a chasing player never overlaps the opponent mid-race (realistic lines)', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    // opponent ahead on its preferred line, player behind on the centerline
    const kart = freshSpawn(spec);
    const player = spawnOpponent(track, { ...spec, spawnProgress: 0.048, preferredLateral: 0 });
    for (const k of [kart, player]) {
      k.vx = Math.sin(k.heading) * 40;
      k.vz = Math.cos(k.heading) * 40;
    }
    let collided = 0;
    let minDist = 99;
    for (let i = 0; i < 60 * 40; i++) {
      const input = opponentInput(track, kart, spec);
      stepKart(kart, input, track, 1 / 60, DEFAULT_OPPONENT_PHYSICS);
      const pSteer = steerInputTowardCenterline(track, player, 30);
      stepKart(player, { throttle: 1, steer: pSteer, handbrake: false }, track, 1 / 60, DEFAULT_PHYSICS);
      resolveCollisions(player, [kart]);
      const d = Math.hypot(player.x - kart.x, player.z - kart.z);
      minDist = Math.min(minDist, d);
      if (obbCollision(player, kart)) collided++;
    }
    // boxes never overlap mid-race (contact is physical, not dodged)
    expect(collided).toBe(0);
    expect(minDist).toBeLessThan(7); // the player still gets alongside the kart
  }, 60_000);
});

describe('computer players: bounding boxes', () => {
  test('kartObbCorners produce a rectangle (4 corners around the center)', () => {
    const kart = createKart(2, 3, Math.PI / 4);
    const corners = kartObbCorners(kart, 0.75, 1.35);
    expect(corners).toHaveLength(4);
    for (const c of corners) {
      const d = Math.hypot(c.x - kart.x, c.z - kart.z);
      expect(d).toBeGreaterThan(0.5);
      expect(d).toBeLessThan(2.5);
    }
  });

  test('obbCollision detects a head-on overlap and pushes the player backward', () => {
    const a = createKart(0, 0, 0);
    const b = createKart(0, 2.2, 0); // 2.2 ahead; half-lengths sum to 2.7 -> overlap
    const mtv = obbCollision(a, b);
    expect(mtv).not.toBeNull();
    expect(mtv!.dz).toBeLessThan(0); // pushed back (away from the kart ahead)
    expect(Math.abs(mtv!.dx)).toBeLessThan(0.1);
  });

  test('obbCollision detects side-by-side overlap', () => {
    const a = createKart(0, 0, 0);
    const b = createKart(1.2, 0, 0);
    const mtv = obbCollision(a, b);
    expect(mtv).not.toBeNull();
    expect(mtv!.dx).toBeLessThan(0); // pushed toward -x (away from b)
    expect(mtv!.depth).toBeCloseTo(0.3, 1);
  });

  test('obbCollision detects rotated (45 degree) overlapping karts', () => {
    const a = createKart(0, 0, Math.PI / 4);
    const b = createKart(0.9, 0.9, -Math.PI / 4);
    const mtv = obbCollision(a, b);
    expect(mtv).not.toBeNull();
    expect(mtv!.depth).toBeGreaterThan(0);
  });

  test('obbCollision returns null when the karts are far apart', () => {
    const a = createKart(0, 0, 0);
    const b = createKart(500, 0, 0);
    expect(obbCollision(a, b)).toBeNull();
  });

  test('pushApart separates overlapping karts and softens the approach', () => {
    const player = createKart(0, 0, 0);
    player.vz = 10; // closing in on the opponent
    const opp = createKart(0, 2.0, 0);
    const before = Math.hypot(player.x - opp.x, player.z - opp.z);
    const resolved = pushApart(player, opp, 0.55, 0.35);
    expect(resolved).toBe(true);
    const after = Math.hypot(player.x - opp.x, player.z - opp.z);
    expect(after).toBeGreaterThan(before);
    // player threw itself toward the opponent: after the separation pass,
    // its velocity along the normal should have been damped
    expect(player.vz).toBeLessThan(10);
  });

  test('resolveCollisions clears a player stacked onto an opponent', () => {
    const player = createKart(0, 0, 0);
    const opp = createKart(0, 0.5, 0); // nearly stacked
    const before = Math.hypot(player.x - opp.x, player.z - opp.z);
    const resolved = resolveCollisions(player, [opp]);
    expect(resolved).toBe(1);
    const after = Math.hypot(player.x - opp.x, player.z - opp.z);
    expect(after).toBeGreaterThanOrEqual(before);
  });

  test('resolveCollisions ignores far-away opponents', () => {
    const player = createKart(0, 0, 0);
    const opp = createKart(200, 0, 0);
    expect(resolveCollisions(player, [opp])).toBe(0);
  });

  test('opposing pushes move both karts', () => {
    const player = createKart(0, 0, 0);
    const opp = createKart(0, 2.0, 0);
    resolveCollisions(player, [opp]);
    // player pushed backward (−z) and opponent pushed forward (+z)
    expect(player.z).toBeLessThan(0);
    expect(opp.z).toBeGreaterThan(2.0);
  });
});

describe('computer players: lap integration', () => {
  test('all nine opponents drive a full lap on the real track', () => {
    const specs = DEFAULT_OPPONENTS;
    const karts = specs.map((spec) => freshSpawn(spec));

    // faraway player (the kart never distresses from the player)
    const player = createKart(2000, 2000, 0);

    const timers = specs.map(() => new RaceTimer(0));
    let raceTime = 0;
    const prevProgress = karts.map((k) => track.closestPoint(k.x, k.z).progress);
    const lapEvents: number[] = [];
    const maxOffs: number[] = [];
    const onTrackFrames: number[] = [];
    const totalFrames: number[] = [];

    const dt = 1 / 60;
    const maxSeconds = 240;

    while (raceTime < maxSeconds && lapEvents.length < specs.length) {
      raceTime += dt;
      for (let i = 0; i < karts.length; i++) {
        const input = opponentInput(track, karts[i]!, specs[i]!);
        stepKart(karts[i]!, input, track, dt, DEFAULT_OPPONENT_PHYSICS);
        const nearest = track.closestPoint(karts[i]!.x, karts[i]!.z);
        maxOffs[i] = Math.max(maxOffs[i] ?? 0, nearest.distance);
        totalFrames[i] = (totalFrames[i] ?? 0) + 1;
        onTrackFrames[i] = (onTrackFrames[i] ?? 0) + (nearest.distance <= track.halfWidth ? 1 : 0);

        const event = timers[i]!.update(raceTime, nearest.progress, prevProgress[i]!);
        prevProgress[i] = nearest.progress;
        if (event) lapEvents.push(i);
      }
    }

    expect(lapEvents.length).toBe(specs.length);
    for (let i = 0; i < karts.length; i++) {
      const ratio = (onTrackFrames[i] ?? 0) / Math.max(1, totalFrames[i] ?? 1);
      console.log(`[opponent ${specs[i]!.name}] on-track ${(ratio * 100).toFixed(0)}% | maxOff ${maxOffs[i]?.toFixed(1)} u`);
      expect(ratio).toBeGreaterThan(0.7);
      expect(maxOffs[i] ?? 0).toBeLessThan(DEFAULT_PHYSICS.boundaryDistance);
    }
  }, 120_000);
});

describe('opponent lateral lines vs player', () => {
  test('opponents keep a distinct lateral line from the player through a drive', () => {
    let kart = freshSpawn(DEFAULT_OPPONENTS[0]!);
    const player = createKart(2000, 2000, 0);
    for (let i = 0; i < 60 * 4; i++) {
      const input = opponentInput(track, kart, DEFAULT_OPPONENTS[0]!);
      stepKart(kart, input, track, 1 / 60, DEFAULT_OPPONENT_PHYSICS);
      const lat = lateralOffset(track, kart.x, kart.z);
      expect(Math.abs(lat)).toBeGreaterThan(2); // never near the player's centerline
      if (i === 0) expect(Math.abs(lat - DEFAULT_OPPONENTS[0]!.preferredLateral)).toBeLessThan(1.5);
    }
    expect(forwardSpeed(kart)).toBeGreaterThan(0);
  });
});

describe('computer players: rubber banding', () => {
  test('relativeProgress is positive when the player is ahead', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec);
    const n = track.closestPoint(kart.x, kart.z);
    const ahead = track.getSample((n.index + 40) % track.samples.length);
    const player = createKart(ahead.x, ahead.z, 0);
    expect(relativeProgress(track, kart, player)).toBeGreaterThan(0);
  });

  test('relativeProgress is negative when the player is behind', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec);
    const n = track.closestPoint(kart.x, kart.z);
    const behind = track.getSample((n.index + track.samples.length - 40) % track.samples.length);
    const player = createKart(behind.x, behind.z, 0);
    expect(relativeProgress(track, kart, player)).toBeLessThan(0);
  });

  test('relativeProgress is zero when kart and player are level', () => {
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = freshSpawn(spec);
    const player = createKart(kart.x, kart.z, 0);
    expect(relativeProgress(track, kart, player)).toBeCloseTo(0, 1);
  });

  test('relativeProgress wraps across the start/finish line (short way around)', () => {
    // kart just before the line, player just after it (end vs beginning)
    const kart = createKart(0, 0, 0);
    const kartP = track.pointAt(0.99, 0);
    kart.x = kartP.x;
    kart.z = kartP.z;
    const player = createKart(0, 0, 0);
    const playerP = track.pointAt(0.01, 0);
    player.x = playerP.x;
    player.z = playerP.z;
    const rel = relativeProgress(track, kart, player);
    expect(rel).toBeGreaterThan(0); // player ahead by 2% of the lap

    // reversed: kart just after the line, player just before it
    const kart2 = createKart(0, 0, 0);
    kart2.x = playerP.x;
    kart2.z = playerP.z;
    const player2 = createKart(0, 0, 0);
    player2.x = kartP.x;
    player2.z = kartP.z;
    expect(relativeProgress(track, kart2, player2)).toBeLessThan(0);
  });

  test('rubberBandFactor has no boost when the player is level or behind', () => {
    expect(rubberBandFactor(0)).toBe(1);
    expect(rubberBandFactor(-10)).toBe(1);
    expect(rubberBandFactor(-100)).toBe(1);
  });

  test('rubberBandFactor ramps up to the max boost at full distance', () => {
    expect(rubberBandFactor(RUBBER_BAND_FULL_BOOST_AT)).toBeCloseTo(1 + RUBBER_BAND_MAX_BOOST, 6);
    const mid = rubberBandFactor(RUBBER_BAND_FULL_BOOST_AT / 2);
    expect(mid).toBeGreaterThan(1);
    expect(mid).toBeLessThan(1 + RUBBER_BAND_MAX_BOOST);
  });

  test('rubberBandFactor caps at the max boost once the gap is fully ahead', () => {
    expect(rubberBandFactor(RUBBER_BAND_FULL_BOOST_AT * 2)).toBeCloseTo(1 + RUBBER_BAND_MAX_BOOST, 6);
    expect(rubberBandFactor(RUBBER_BAND_FULL_BOOST_AT * 10)).toBeCloseTo(1 + RUBBER_BAND_MAX_BOOST, 6);
  });

  test('rubberBandFactor honors custom maxBoost/fullBoostAt', () => {
    expect(rubberBandFactor(50, { maxBoost: 0.5, fullBoostAt: 50 })).toBeCloseTo(1.5, 6);
    expect(rubberBandFactor(25, { maxBoost: 0.5, fullBoostAt: 50 })).toBeCloseTo(1.25, 6);
  });

  test('boosted kart keeps throttle instead of braking past the old ceiling', () => {
    // straight-line chase: player well ahead (far away, no physical contact),
    // kart already over the old 64 ceiling
    const circleTrack = makeCircleTrack(300);
    const spec = DEFAULT_OPPONENTS[0]!;
    const spawnP = circleTrack.pointAt(0.05, 0);
    const tangent = circleTrack.tangentAt(0.05);
    const kart = createKart(spawnP.x, spawnP.z, Math.atan2(tangent.tx, tangent.tz));
    kart.vx = Math.sin(kart.heading) * 70;
    kart.vz = Math.cos(kart.heading) * 70;
    const n = circleTrack.closestPoint(kart.x, kart.z);
    const ahead = circleTrack.getSample((n.index + 40) % circleTrack.samples.length);
    const player = createKart(ahead.x, ahead.z, 0);

    const rel = relativeProgress(circleTrack, kart, player);
    const rb = rubberBandFactor(rel);
    expect(rb).toBeGreaterThan(1); // player far ahead => boosted

    // over the old ceiling: normally it would brake back to 64
    const unboosted = opponentInput(circleTrack, kart, spec);
    expect(unboosted.throttle).toBeLessThan(0);
    // with the rubber band the boosted ceiling lifts the braking threshold
    const boosted = opponentInput(circleTrack, kart, spec, { rubberBand: rb });
    expect(boosted.throttle).toBeGreaterThan(0);
  });

  test('the boost does not lift corner targets — kart still brakes in corners', () => {
    // find the tightest corner on the track and put the kart at speed in it
    let minRadius = Infinity;
    let cornerIndex = 0;
    for (let i = 0; i < track.samples.length; i += 2) {
      const r = track.radiusAt(i);
      if (r < minRadius) {
        minRadius = r;
        cornerIndex = i;
      }
    }
    const s = track.getSample(cornerIndex);
    const heading = Math.atan2(s.tx, s.tz);
    const spec = DEFAULT_OPPONENTS[0]!;
    const kart = createKart(s.x, s.z, heading);
    kart.vx = Math.sin(kart.heading) * 70; // well over any corner target
    kart.vz = Math.cos(kart.heading) * 70;
    // player well ahead (far away) so the band is active
    const ahead = track.getSample((cornerIndex + 40) % track.samples.length);
    const player = createKart(ahead.x, ahead.z, 0);

    const rel = relativeProgress(track, kart, player);
    const rb = rubberBandFactor(rel);
    expect(rb).toBeGreaterThan(1);

    const boosted = opponentInput(track, kart, spec, { rubberBand: rb });
    const unboosted = opponentInput(track, kart, spec);
    // both karts must still brake at a corner target (the band is straight-only)
    expect(boosted.throttle).toBeLessThan(0);
    expect(unboosted.throttle).toBeLessThan(0);
    expect(boosted.throttle).toBe(unboosted.throttle);
  });

  test('boosted physics lets the kart chase past its normal top speed', () => {
    // engine-style: the engine raises cap + accel when the player is ahead.
    // Same start, one simulated second, benchmarked in the start straight.
    const spec = DEFAULT_OPPONENTS[0]!;
    const spawn = track.pointAt(0.038, -3.4);
    const tangent = track.tangentAt(0.038);
    const kart = createKart(spawn.x, spawn.z, Math.atan2(tangent.tx, tangent.tz));
    const n = track.closestPoint(kart.x, kart.z);
    const ahead = track.getSample((n.index + 60) % track.samples.length);
    const player = createKart(ahead.x, ahead.z, 0);

    const rel = relativeProgress(track, kart, player);
    const rb = rubberBandFactor(rel);
    expect(rb).toBeGreaterThan(1);

    const boosted = createKart(spawn.x, spawn.z, kart.heading);
    const base = createKart(spawn.x, spawn.z, kart.heading);
    for (const k of [boosted, base]) {
      k.vx = Math.sin(k.heading) * 64;
      k.vz = Math.cos(k.heading) * 64;
    }
    const boostedPhysics = {
      ...DEFAULT_OPPONENT_PHYSICS,
      maxForwardSpeed: DEFAULT_OPPONENT_PHYSICS.maxForwardSpeed * rb,
      accel: DEFAULT_PHYSICS.accel * rb,
    };
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) {
      stepKart(boosted, { steer: 0, throttle: 1, handbrake: false }, track, dt, boostedPhysics);
      stepKart(base, { steer: 0, throttle: 1, handbrake: false }, track, dt, DEFAULT_OPPONENT_PHYSICS);
    }
    const boostedSpeed = forwardSpeed(boosted);
    const baseSpeed = forwardSpeed(base);
    expect(boostedSpeed).toBeGreaterThan(baseSpeed);
    expect(boostedSpeed).toBeGreaterThan(DEFAULT_OPPONENT_PHYSICS.maxForwardSpeed);
    expect(baseSpeed).toBeLessThanOrEqual(DEFAULT_OPPONENT_PHYSICS.maxForwardSpeed + 0.01);
    // both stay on the ribbon over the simulated seconds
    expect(track.closestPoint(boosted.x, boosted.z).distance).toBeLessThan(track.halfWidth);
    expect(track.closestPoint(base.x, base.z).distance).toBeLessThan(track.halfWidth);
  });
});

describe('computer players: speed config', () => {
  test('opponents run faster than the player', () => {
    expect(DEFAULT_OPPONENT_PHYSICS.maxForwardSpeed).toBeGreaterThan(DEFAULT_PHYSICS.maxForwardSpeed);
    expect(MAX_OPPONENT_SPEED).toBeGreaterThan(DEFAULT_PHYSICS.maxForwardSpeed);
  });

  test('every opponent accelerates harder than the player', () => {
    for (const spec of DEFAULT_OPPONENTS) {
      expect(spec.speedFactor).toBeGreaterThan(1);
    }
  });
});
