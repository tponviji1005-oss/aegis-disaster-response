import { describe, expect, it } from 'vitest';
import {
  clamp,
  haversineKm,
  haversineMetres,
  mean,
  offsetLatLon,
  percentile,
  round,
  toDegrees,
  toRadians,
} from '@/lib/geo';

describe('geo helpers', () => {
  it('converts between degrees and radians without drift', () => {
    expect(toRadians(180)).toBeCloseTo(Math.PI, 12);
    expect(toDegrees(Math.PI / 2)).toBeCloseTo(90, 12);
    expect(toDegrees(toRadians(37.25))).toBeCloseTo(37.25, 12);
  });

  it('measures one degree of latitude as about 111.2 km', () => {
    expect(haversineMetres(0, 0, 1, 0)).toBeCloseTo(111_195, -1);
    expect(haversineKm(0, 0, 1, 0)).toBe(round(haversineMetres(0, 0, 1, 0) / 1000, 3));
  });

  it('returns zero distance for identical points and is symmetric', () => {
    expect(haversineMetres(13.04, 80.21, 13.04, 80.21)).toBe(0);
    expect(haversineMetres(13, 80, 13.1, 80.2)).toBeCloseTo(haversineMetres(13.1, 80.2, 13, 80), 9);
  });

  it('offsets a point by an east/north displacement that measures back to the same distance', () => {
    const moved = offsetLatLon(13, 80, 300, 400);
    expect(haversineMetres(13, 80, moved.latitude, moved.longitude)).toBeCloseTo(500, -1);
    expect(moved.latitude).toBeGreaterThan(13);
    expect(moved.longitude).toBeGreaterThan(80);
  });

  it('leaves longitude unchanged at the pole instead of dividing by zero', () => {
    const moved = offsetLatLon(90, 45, 1000, 0);
    expect(moved.longitude).toBe(45);
    expect(Number.isFinite(moved.latitude)).toBe(true);
  });

  it('clamps values into an inclusive range', () => {
    expect(clamp(-1, 0, 1)).toBe(0);
    expect(clamp(2, 0, 1)).toBe(1);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
  });

  it('rounds to a fixed number of decimals', () => {
    expect(round(1.23456, 2)).toBe(1.23);
    expect(round(2.5, 0)).toBe(3);
  });

  it('returns 0 for the mean and percentile of an empty list', () => {
    expect(mean([])).toBe(0);
    expect(percentile([], 0.5)).toBe(0);
  });

  it('interpolates percentiles and clamps p into [0, 1]', () => {
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(percentile([1, 2, 3], 2)).toBe(3);
    expect(percentile([1, 2, 3], -1)).toBe(1);
  });
});
