import {
  bboxContains,
  haversineKm,
  pointInGeometry,
} from "../../src/destinations/geo";

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(53.6304, 9.9882, 53.6304, 9.9882)).toBeCloseTo(0, 5);
  });

  it("matches the known great-circle distance between Hamburg and Lisbon airports", () => {
    // HAM (53.6313, 10.0064) -> LIS (38.7700, -9.1282); published great-circle
    // distance is ~2,150km. Loose tolerance — this pins the formula, not a
    // particular airport-coordinate source.
    const km = haversineKm(53.6313, 10.0064, 38.77, -9.1282);
    expect(km).toBeGreaterThan(2100);
    expect(km).toBeLessThan(2200);
  });

  it("is symmetric", () => {
    const a = haversineKm(53.6304, 9.9882, 38.7, -9.1);
    const b = haversineKm(38.7, -9.1, 53.6304, 9.9882);
    expect(a).toBeCloseTo(b, 9);
  });
});

describe("bboxContains", () => {
  const bbox: [number, number, number, number] = [-10, 30, 20, 60];

  it("accepts a point inside", () => {
    expect(bboxContains(bbox, 0, 45)).toBe(true);
  });

  it("accepts a point exactly on the boundary", () => {
    expect(bboxContains(bbox, -10, 30)).toBe(true);
  });

  it("rejects a point outside", () => {
    expect(bboxContains(bbox, 25, 45)).toBe(false);
    expect(bboxContains(bbox, 0, 65)).toBe(false);
  });
});

describe("pointInGeometry", () => {
  // A 10x10 square centred on the origin, [-5,-5] to [5,5].
  const square: number[][] = [
    [-5, -5],
    [5, -5],
    [5, 5],
    [-5, 5],
    [-5, -5],
  ];

  it("accepts a point inside a simple Polygon", () => {
    expect(pointInGeometry(0, 0, "Polygon", [square])).toBe(true);
  });

  it("rejects a point outside a simple Polygon", () => {
    expect(pointInGeometry(100, 100, "Polygon", [square])).toBe(false);
  });

  it("excludes a hole", () => {
    // A 2x2 hole cut out of the centre of the square.
    const hole: number[][] = [
      [-1, -1],
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ];
    const withHole = [square, hole];

    expect(pointInGeometry(0, 0, "Polygon", withHole)).toBe(false); // inside the hole
    expect(pointInGeometry(3, 3, "Polygon", withHole)).toBe(true); // inside the ring, outside the hole
  });

  it("treats MultiPolygon parts as an OR, not an XOR", () => {
    const farAwaySquare: number[][] = [
      [100, 100],
      [110, 100],
      [110, 110],
      [100, 110],
      [100, 100],
    ];
    const multi = [[square], [farAwaySquare]];

    expect(pointInGeometry(0, 0, "MultiPolygon", multi)).toBe(true);
    expect(pointInGeometry(105, 105, "MultiPolygon", multi)).toBe(true);
    expect(pointInGeometry(50, 50, "MultiPolygon", multi)).toBe(false);
  });

  it("returns false for an unrecognised geometry type", () => {
    expect(pointInGeometry(0, 0, "Point", [0, 0])).toBe(false);
  });
});
