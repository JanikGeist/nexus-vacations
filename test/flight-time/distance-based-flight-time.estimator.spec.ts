import { DistanceBasedFlightTimeEstimator } from "../../src/flight-time/distance-based-flight-time.estimator";

describe("DistanceBasedFlightTimeEstimator", () => {
  const estimator = new DistanceBasedFlightTimeEstimator();

  it("returns just the ground overhead for the origin itself", async () => {
    const result = await estimator.estimate(53.6304, 9.9882);

    expect(result.distanceKm).toBe(0);
    expect(result.minutes).toBe(30); // 0.5h ground overhead, no cruise time
  });

  it("reports Hamburg as the origin and flags the result as an estimate", async () => {
    const result = await estimator.estimate(41.9, 12.5); // roughly Rome

    expect(result.origin).toEqual({
      code: "HAM",
      name: "Hamburg Airport",
      lat: 53.6304,
      lng: 9.9882,
    });
    expect(result.estimated).toBe(true);
    expect(result.method).toBe("distance-estimate");
    expect(result.note).toContain("Hamburg");
    expect(result.note).toContain("HAM");
  });

  it("increases duration and distance monotonically with distance", async () => {
    const near = await estimator.estimate(48.1, 11.6); // roughly Munich
    const far = await estimator.estimate(-33.9, 151.2); // roughly Sydney

    expect(far.distanceKm).toBeGreaterThan(near.distanceKm);
    expect(far.minutes).toBeGreaterThan(near.minutes);
  });
});
