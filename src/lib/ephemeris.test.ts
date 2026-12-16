import { describe, expect, it } from 'vitest';
import {
  buildAspectTooltipIntel,
  buildBodyTooltipIntel,
} from './astroTooltipIntel';
import {
  computeDailyAngularVelocity,
  computeEphemerisSnapshot,
  computeMeanLunarNodes,
  computeUpcoming90DayRadar,
  getMacroInflectionBookmarks,
  shortestAngularSeparation,
} from './ephemeris';
import { createDeepSpaceStarfieldAssets } from './proceduralCelestialAssets';

describe('Astronomical & Ephemeris Engine Checkpoints', () => {
  it('Checkpoint 1 — Nov 12, 2026: Jupiter (~25° Leo) conjunct Mean South Node (~25° Leo), Venus Rx ending Nov 13–14, 2026', () => {
    const d = new Date('2026-11-12T12:00:00Z');
    const snap = computeEphemerisSnapshot(d);

    // Jupiter ~25° Leo
    expect(snap.bodies.Jupiter.signName).toBe('Leo');
    expect(snap.bodies.Jupiter.deg).toBeGreaterThanOrEqual(24);
    expect(snap.bodies.Jupiter.deg).toBeLessThanOrEqual(26);

    // Mean South Node ~25° Leo (North Node ~25° Aquarius)
    const nodes = computeMeanLunarNodes(d);
    expect(snap.bodies.SouthNode.signName).toBe('Leo');
    expect(snap.bodies.SouthNode.deg).toBe(25);
    expect(shortestAngularSeparation(nodes.northNode, nodes.southNode)).toBeCloseTo(180, 5);

    // Tight conjunction (< 0.5°) between Jupiter and Mean South Node
    const jupSnAspect = snap.aspects.find(
      (a) =>
        ((a.bodyA === 'Jupiter' && a.bodyB === 'SouthNode') ||
          (a.bodyA === 'SouthNode' && a.bodyB === 'Jupiter')) &&
        a.type === 'CONJUNCTION',
    );
    expect(jupSnAspect).toBeDefined();
    expect(jupSnAspect!.orb).toBeLessThan(0.5);
    expect(jupSnAspect!.isCriticalConjunction).toBe(true);

    // Venus Retrograde on Nov 12, stationing direct (`ST-D`) and turning positive velocity by Nov 14–15, 2026
    expect(snap.bodies.Venus.isRetrograde).toBe(true);
    expect(snap.bodies.Venus.stationState).toBe('ST-D');
    expect(snap.bodies.Venus.shadowZone).not.toBeNull();
    expect(snap.bodies.Venus.shadowZone!.phase).toBe('RETROGRADE');

    const velNov12 = computeDailyAngularVelocity('Venus', new Date('2026-11-12T12:00:00Z'));
    const velNov15 = computeDailyAngularVelocity('Venus', new Date('2026-11-15T00:00:00Z'));
    expect(velNov12).toBeLessThan(0);
    expect(velNov15).toBeGreaterThan(0);
  });

  it('Checkpoint 2 — Nov 25, 2026: Mars at anaretic 29° Leo crossing into 0° Virgo in late UTC; Sun in early Sagittarius opposite Uranus in early Gemini (~3°)', () => {
    const snapAfternoon = computeEphemerisSnapshot(new Date('2026-11-25T16:00:00Z'));
    expect(snapAfternoon.bodies.Mars.signName).toBe('Leo');
    expect(snapAfternoon.bodies.Mars.deg).toBe(29);
    expect(snapAfternoon.bodies.Mars.isAnaretic).toBe(true);
    expect(snapAfternoon.occupiedAnareticSigns).toContain(4); // Leo = index 4

    // Late UTC / after midnight crossing into 0° Virgo
    const snapAfterIngress = computeEphemerisSnapshot(new Date('2026-11-26T01:00:00Z'));
    expect(snapAfterIngress.bodies.Mars.signName).toBe('Virgo');
    expect(snapAfterIngress.bodies.Mars.deg).toBe(0);

    // Sun in early Sagittarius (~3°) opposite Uranus in early Gemini (~3°)
    expect(snapAfternoon.bodies.Sun.signName).toBe('Sagittarius');
    expect(snapAfternoon.bodies.Sun.deg).toBe(3);
    expect(snapAfternoon.bodies.Uranus.signName).toBe('Gemini');
    expect(snapAfternoon.bodies.Uranus.deg).toBe(3);
    expect(snapAfternoon.bodies.Uranus.isRetrograde).toBe(true);

    const sunUraOpp = snapAfternoon.aspects.find(
      (a) =>
        ((a.bodyA === 'Sun' && a.bodyB === 'Uranus') ||
          (a.bodyA === 'Uranus' && a.bodyB === 'Sun')) &&
        a.type === 'OPPOSITION',
    );
    expect(sunUraOpp).toBeDefined();
    expect(sunUraOpp!.orb).toBeLessThan(1.0);
    expect(sunUraOpp!.state).toBe('APPLYING');
  });

  it('Checkpoint 3 — Jan–Apr 2027: Jupiter and Mars retrograde simultaneously in Q1 2027, turning direct in April 2027 alongside Jupiter–Saturn fire trine (~17° Leo / Aries)', () => {
    const q1Snap = computeEphemerisSnapshot(new Date('2027-02-15T12:00:00Z'));
    expect(q1Snap.bodies.Jupiter.isRetrograde).toBe(true);
    expect(q1Snap.bodies.Mars.isRetrograde).toBe(true);
    expect(q1Snap.bodies.Jupiter.shadowZone?.phase).toBe('RETROGRADE');
    expect(q1Snap.bodies.Mars.shadowZone?.phase).toBe('RETROGRADE');

    // Early April 2027: Jupiter (~17° Leo) trine Saturn (~17° Aries)
    const aprEarlySnap = computeEphemerisSnapshot(new Date('2027-04-03T12:00:00Z'));
    expect(aprEarlySnap.bodies.Jupiter.signName).toBe('Leo');
    expect(aprEarlySnap.bodies.Jupiter.deg).toBe(17);
    expect(aprEarlySnap.bodies.Saturn.signName).toBe('Aries');
    expect(aprEarlySnap.bodies.Saturn.deg).toBe(17);

    const jupSatTrine = aprEarlySnap.aspects.find(
      (a) =>
        ((a.bodyA === 'Jupiter' && a.bodyB === 'Saturn') ||
          (a.bodyA === 'Saturn' && a.bodyB === 'Jupiter')) &&
        a.type === 'TRINE',
    );
    expect(jupSatTrine).toBeDefined();
    expect(jupSatTrine!.orb).toBeLessThan(1.0);

    // By late April 2027, both Mars and Jupiter have turned Direct
    const aprLateSnap = computeEphemerisSnapshot(new Date('2027-04-20T12:00:00Z'));
    expect(aprLateSnap.bodies.Mars.isRetrograde).toBe(false);
    expect(aprLateSnap.bodies.Jupiter.isRetrograde).toBe(false);
  });

  it('Checkpoint 4 — May–Jun 2028: Venus Retrograde in Gemini overlapping Uranus–Pluto trine and leading into Saturn square Pluto (~8° Taurus / Aquarius)', () => {
    const maySnap = computeEphemerisSnapshot(new Date('2028-05-24T12:00:00Z'));
    expect(maySnap.bodies.Venus.signName).toBe('Gemini');
    expect(maySnap.bodies.Venus.isRetrograde).toBe(true);

    // Uranus in Gemini trine Pluto in Aquarius
    expect(maySnap.bodies.Uranus.signName).toBe('Gemini');
    expect(maySnap.bodies.Pluto.signName).toBe('Aquarius');
    const uraPluTrine = maySnap.aspects.find(
      (a) =>
        ((a.bodyA === 'Uranus' && a.bodyB === 'Pluto') ||
          (a.bodyA === 'Pluto' && a.bodyB === 'Uranus')) &&
        a.type === 'TRINE',
    );
    expect(uraPluTrine).toBeDefined();
    expect(uraPluTrine!.orb).toBeLessThan(2.5);

    // Late June 2028: Saturn (~8° Taurus) square Pluto (~8° Aquarius)
    const junSnap = computeEphemerisSnapshot(new Date('2028-06-25T12:00:00Z'));
    expect(junSnap.bodies.Saturn.signName).toBe('Taurus');
    expect(junSnap.bodies.Saturn.deg).toBeGreaterThanOrEqual(7);
    expect(junSnap.bodies.Saturn.deg).toBeLessThanOrEqual(9);
    expect(junSnap.bodies.Pluto.signName).toBe('Aquarius');
    expect(junSnap.bodies.Pluto.deg).toBe(8);

    const satPluSquare = junSnap.aspects.find(
      (a) =>
        ((a.bodyA === 'Saturn' && a.bodyB === 'Pluto') ||
          (a.bodyA === 'Pluto' && a.bodyB === 'Saturn')) &&
        a.type === 'SQUARE',
    );
    expect(satPluSquare).toBeDefined();
    expect(satPluSquare!.orb).toBeLessThan(1.0);
  });

  it('Detects Solar Eclipses, 90-day Inflection Radar events, and +-5-year Macro Bookmarks cleanly', () => {
    // Aug 12, 2026 Total Solar Eclipse in Leo near South Node
    const eclipseSnap = computeEphemerisSnapshot(new Date('2026-08-12T17:46:00Z'));
    expect(eclipseSnap.lunar.eclipse).not.toBeNull();
    expect(eclipseSnap.lunar.eclipse?.type).toBe('SOLAR_ECLIPSE');

    // 90-day radar from Nov 25, 2026 captures Mars ingress into Virgo and Jupiter/Mars stations
    const radar = computeUpcoming90DayRadar(new Date('2026-11-25T12:00:00Z'), 90);
    expect(radar.length).toBeGreaterThan(5);
    expect(radar.some((e) => e.category === 'SIGN_INGRESS' && e.bodies.includes('Mars'))).toBe(true);
    expect(radar.some((e) => e.category === 'STATION')).toBe(true);

    // +-5y bookmarks around Nov 25, 2026
    const bookmarks = getMacroInflectionBookmarks(new Date('2026-11-25T16:00:00Z'));
    expect(bookmarks.length).toBeGreaterThanOrEqual(10);
  });

  it('Stratifies 4-tier InfluenceScale (Grand > Cyclical/Nodal/Eclipse > Swing > Daily) and detects Void-of-Course Moon', () => {
    // Aug 12, 2026 Solar Eclipse in Leo upgrades Sun-Moon conjunction to CYCLICAL (3–6M Eclipse)
    const eclipseSnap = computeEphemerisSnapshot(new Date('2026-08-12T17:46:00Z'));
    const eclipseConj = eclipseSnap.aspects.find(
      (a) =>
        ((a.bodyA === 'Sun' && a.bodyB === 'Moon') ||
          (a.bodyA === 'Moon' && a.bodyB === 'Sun')) &&
        a.type === 'CONJUNCTION',
    );
    expect(eclipseConj).toBeDefined();
    expect(eclipseConj!.influenceScale).toBe('CYCLICAL');
    expect(eclipseConj!.hierarchyWeight).toBeGreaterThanOrEqual(90);

    // Nov 12, 2026: Grand (Uranus-Pluto) & Cyclical (Jupiter-SouthNode) strictly outweigh Daily lunar aspects
    const novSnap = computeEphemerisSnapshot(new Date('2026-11-12T12:00:00Z'));
    const uraPlu = novSnap.aspects.find(
      (a) =>
        (a.bodyA === 'Uranus' && a.bodyB === 'Pluto') ||
        (a.bodyA === 'Pluto' && a.bodyB === 'Uranus'),
    );
    const jupSn = novSnap.aspects.find(
      (a) =>
        (a.bodyA === 'Jupiter' && a.bodyB === 'SouthNode') ||
        (a.bodyA === 'SouthNode' && a.bodyB === 'Jupiter'),
    );
    const dailyMoon = novSnap.aspects.filter((a) => a.influenceScale === 'DAILY');

    expect(uraPlu?.influenceScale).toBe('GRAND');
    expect(jupSn?.influenceScale).toBe('CYCLICAL');
    if (uraPlu && jupSn && dailyMoon.length > 0) {
      expect(uraPlu.hierarchyWeight).toBeGreaterThan(dailyMoon[0].hierarchyWeight);
      expect(jupSn.hierarchyWeight).toBeGreaterThan(dailyMoon[0].hierarchyWeight);
    }

    // Scan 72 hours in 1-hour steps to verify Void-of-Course Moon transitions cleanly near sign boundaries
    let sawVoc = false;
    let sawActive = false;
    const startMs = new Date('2026-11-25T00:00:00Z').getTime();
    for (let h = 0; h <= 72; h++) {
      const s = computeEphemerisSnapshot(new Date(startMs + h * 3_600_000), {
        includeRibbons: false,
      });
      if (s.lunar.isVoidOfCourse) {
        sawVoc = true;
        expect(s.lunar.vocHoursRemaining).not.toBeNull();
      } else {
        sawActive = true;
      }
    }
    expect(sawVoc).toBe(true);
    expect(sawActive).toBe(true);
  });

  it('Builds institutional hover tooltip intelligence for Aspect Chords and Celestial Bodies', () => {
    // 1. Nov 12, 2026: Jupiter conjunct South Node in Leo + Uranus trine Pluto + Stationing Venus
    const novSnap = computeEphemerisSnapshot(new Date('2026-11-12T12:00:00Z'));
    const jupSn = novSnap.aspects.find(
      (a) =>
        (a.bodyA === 'Jupiter' && a.bodyB === 'SouthNode') ||
        (a.bodyA === 'SouthNode' && a.bodyB === 'Jupiter'),
    );
    expect(jupSn).toBeDefined();
    const jupSnIntel = buildAspectTooltipIntel(jupSn!, novSnap);
    expect(jupSnIntel.directionTone).toBe('BEARISH');
    expect(jupSnIntel.directionBadge).toContain('VALUATION DRAIN');
    expect(jupSnIntel.sectors.length).toBeGreaterThanOrEqual(3);
    expect(jupSnIntel.actors.length).toBeGreaterThanOrEqual(3);

    const uraPlu = novSnap.aspects.find(
      (a) =>
        (a.bodyA === 'Uranus' && a.bodyB === 'Pluto') ||
        (a.bodyA === 'Pluto' && a.bodyB === 'Uranus'),
    );
    expect(uraPlu).toBeDefined();
    const uraPluIntel = buildAspectTooltipIntel(uraPlu!, novSnap);
    expect(uraPluIntel.directionTone).toBe('BULLISH');
    expect(uraPluIntel.sectors).toContain('AI / Compute & Semis');

    // Body tooltips: South Node in Leo, Stationing Venus, and all 12 bodies
    const snIntel = buildBodyTooltipIntel(novSnap.bodies.SouthNode, novSnap);
    expect(snIntel.directionTone).toBe('BEARISH');
    expect(snIntel.signRegimeRead).toContain('Leo');
    expect(snIntel.sectors.length).toBeGreaterThanOrEqual(3);
    expect(snIntel.actors.length).toBeGreaterThanOrEqual(3);
    expect(snIntel.topAspects.length).toBeGreaterThanOrEqual(1);

    const venusIntel = buildBodyTooltipIntel(novSnap.bodies.Venus, novSnap);
    expect(venusIntel.directionTone).toBe('VOLATILE');
    expect(venusIntel.directionBadge).toContain('ST-D');

    for (const body of novSnap.bodyList) {
      const bIntel = buildBodyTooltipIntel(body, novSnap);
      expect(bIntel.sectors.length).toBeGreaterThan(0);
      expect(bIntel.actors.length).toBeGreaterThan(0);
      expect(bIntel.archetypeRole.length).toBeGreaterThan(10);
    }

    // 2. Aug 12, 2026 Solar Eclipse in Leo: Eclipse aspect & Sun/Moon tooltip state
    const eclipseSnap = computeEphemerisSnapshot(new Date('2026-08-12T17:46:00Z'));
    const eclipseConj = eclipseSnap.aspects.find(
      (a) =>
        (a.bodyA === 'Sun' && a.bodyB === 'Moon') ||
        (a.bodyA === 'Moon' && a.bodyB === 'Sun'),
    );
    expect(eclipseConj).toBeDefined();
    const eclipseIntel = buildAspectTooltipIntel(eclipseConj!, eclipseSnap);
    expect(eclipseIntel.directionTone).toBe('VOLATILE');
    expect(eclipseIntel.directionBadge).toContain('ECLIPSE');
  });

  it('Checkpoint 8 — 4-Layer Dimensional 3D Starfield, Volumetric Nebula Quads, Star Clusters & Bokeh Space Dust integrity', () => {
    const assets = createDeepSpaceStarfieldAssets();

    // Layer 1: Deep Galactic Starbed (8,200 stars in r=[215..395])
    const deepPos = assets.deepStarsGeometry.getAttribute('position');
    expect(deepPos.count).toBe(8200);
    for (let i = 0; i < deepPos.count; i += 97) {
      const r = Math.hypot(deepPos.getX(i), deepPos.getY(i), deepPos.getZ(i));
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(214.5);
      expect(r).toBeLessThanOrEqual(395.5);
    }

    // Layer 2: 3D Volumetric Dust & Nebula Cloud Quads (dark Bok globules + emission + Pleiades cocoons)
    const nebPos = assets.volumetricNebulaGeometry.getAttribute('position');
    const nebIdx = assets.volumetricNebulaGeometry.getIndex();
    expect(nebPos.count).toBe(480); // 120 quad billboards * 4 vertices
    expect(nebIdx).not.toBeNull();
    expect(nebIdx!.count).toBe((nebPos.count / 4) * 6);
    for (let i = 0; i < nebIdx!.count; i++) {
      expect(nebIdx!.getX(i)).toBeLessThan(nebPos.count);
    }

    // Layer 3: Foreground Parallax Stars, 14 Open Clusters & Diffraction Beacons
    const fgPos = assets.foregroundStarsGeometry.getAttribute('position');
    const fgSpike = assets.foregroundStarsGeometry.getAttribute('aSpike');
    expect(fgPos.count).toBeGreaterThan(3700);
    let spikedCount = 0;
    for (let i = 0; i < fgSpike.count; i++) {
      if (fgSpike.getX(i) > 0.5) spikedCount++;
    }
    expect(spikedCount).toBeGreaterThan(70);

    // Layer 4: 3D Cosmic & Zodiacal Space-Dust Simulation with Bokeh Discs (1,280 motes)
    const dustPos = assets.cosmicDustGeometry.getAttribute('position');
    const dustBokeh = assets.cosmicDustGeometry.getAttribute('aBokeh');
    expect(dustPos.count).toBe(1280);
    let bokehCount = 0;
    for (let i = 0; i < dustBokeh.count; i++) {
      if (dustBokeh.getX(i) > 0.5) bokehCount++;
    }
    expect(bokehCount).toBeGreaterThan(120);
    for (let i = 0; i < dustPos.count; i += 31) {
      const r = Math.hypot(dustPos.getX(i), dustPos.getY(i), dustPos.getZ(i));
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(25);
    }

    // Uniform synchronization & disposal
    assets.update(42.5, 2);
    expect(assets.deepStarsMaterial.uniforms.uTime.value).toBe(42.5);
    expect(assets.volumetricNebulaMaterial.uniforms.uTime.value).toBe(42.5);
    expect(assets.foregroundStarsMaterial.uniforms.uTime.value).toBe(42.5);
    expect(assets.cosmicDustMaterial.uniforms.uTime.value).toBe(42.5);
    expect(assets.cosmicDustMaterial.uniforms.uPixelRatio.value).toBe(2);

    assets.dispose();
  });
});
