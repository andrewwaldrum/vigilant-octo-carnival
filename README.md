# Inflatable structure simulator

Simulates pressurized membrane structures: how gas pressure and the
membrane's stress and strain interact as a rigid body loads the structure. The first
scenario is a **bending test**: an inflated tube spans two supports and a rigid
indenter pushes it down while the tool records the load path.

- 3D browser UI (three.js): the deformed membrane is colored by stress, strain,
  displacement or wrinkling state, with a live force-displacement chart.
- Simulations are described by **JSON config files** that you can open, edit in the
  UI and save back.
- A headless **CLI** runs the same configs for batch work and regression checks.

## Quick start

```sh
npm install
npm run dev            # open the printed URL (default http://localhost:5173)
npm test               # unit + integration tests
npm run sim -- configs/three-point-bending.json --csv out.csv --out out.json
```

Load a specific config at startup with `?config=/configs/<file>.json`.

### UI

| Control | What it does |
|---|---|
| **Open… / Save / Save as…** | Read or write a JSON config. Chromium browsers (Chrome, Edge, Brave, Arc) write back to the file you opened. Safari and Firefox upload on open and download on save. You can also drag and drop a `.json` file onto the window. |
| **Examples** | Bundled configs from [`configs/`](configs/) |
| **Run / Step / Reset** | Run or pause (Space), advance one load step, or rebuild the model (R). Changing a model parameter in the panel rebuilds it automatically. |
| **Results CSV / JSON** | Download the load-step table, or the config, model info, beam-theory references and records together |
| Panel, *Display* | Choose the color field, mesh lines, a fixed color range and simulation speed |

The chart plots one measure against indenter displacement. Dashed reference lines come
from inflated-beam theory (see *Validation*). Hollow markers are load steps that
did not converge.

## Physics model

| Part | Model |
|---|---|
| Membrane | Constant-strain triangles, plane-stress St. Venant–Kirchhoff (Green strain, 2nd Piola–Kirchhoff stress), geometrically nonlinear |
| Wrinkling | Tension-only, mixed criterion: **taut** if the minor principal stress is > 0, **slack** if the major principal strain is ≤ 0, otherwise **wrinkled** with uniaxial tension along the major strain direction |
| Bending | Discrete hinge bending (Bridson et al. 2003), stiffness `bendingFactor · E t³ / 12(1-ν²)` |
| Gas | Volume from the divergence theorem. The pressure is ramped with the valve open, then the chamber is sealed: **isothermal** `pV = const`, **adiabatic** `pV^γ = const`, or `constantPressure` (regulated) |
| Contact | Penalty contact against rigid signed-distance shapes (cylinder, sphere, rounded box), with normal damping and elastic stick / Coulomb slip friction |
| Supports | Rollers (contact cylinders) or clamped ends (all nodes beyond the span are fixed) |

**Solvers**

- `quasistatic` (default): inflate in increments, seal, then move the indenter in
  load steps. Each step is relaxed to static equilibrium with FIRE (`relaxation:
  "fire"`) or damped dynamic relaxation (`"viscous"`). A step has converged when
  **both** of these hold:
  - every nodal residual is below `tolerance` × the nodal pressure load;
  - the **net** force on the membrane is below `tolerance` × the carried load. This
    global check catches slow beam modes whose residual is spread thinly over many nodes.
- `dynamic`: explicit time integration in real time. `massScaling` trades inertia
  accuracy for a larger time step; gravity always uses the real mass.

**Displacement or force control:** `indenter.control = "force"` ramps the applied
load to `maxForce`. Above the collapse load no equilibrium exists. The indenter then
passes through the tube and the run reports a collapse.

The time step comes from the CFL limit of the nominal element size. Smaller
elements, such as those near the end-cap poles, get selective mass scaling so that
they don't shrink the time step.

## Config reference

All units are SI. Keys you leave out take their defaults, unknown keys produce a
warning, and invalid values are reported with their path. See
[`src/sim/config.js`](src/sim/config.js) for defaults and ranges.

```jsonc
{
  "version": 1,
  "name": "Three-point bending of an inflated tube",
  "geometry": { "type": "tube", "length": 2.0, "radius": 0.1, "caps": "hemisphere|flat", "circumferentialSegments": 32 },
  "material": { "youngsModulus": 5e8, "poissonRatio": 0.3, "thickness": 5e-4, "density": 1100,
                "tensionOnly": true, "bendingFactor": 1 },
  "gas": { "model": "isothermal|adiabatic|constantPressure", "gaugePressure": 20000,
           "ambientPressure": 101325, "gamma": 1.4 },
  "supports": { "type": "rollers|clamped", "span": 1.6, "radius": 0.03, "friction": 0.3 },
  "indenter": { "shape": "cylinder|sphere|box", "radius": 0.05, "length": 0.4, "size": [0.1, 0.05, 0.4],
                "edgeRadius": 0.01, "x": 0, "friction": 0.3, "control": "displacement|force",
                "maxDisplacement": 0.1, "maxForce": 150, "unload": false,
                "mass": 2, "speed": 0.05 },          // mass, speed: dynamic mode
  "solver": { "mode": "quasistatic|dynamic", "relaxation": "fire|viscous",
              "inflationSteps": 2, "loadSteps": 20, "tolerance": 0.01,
              "maxIterationsPerStep": 8000, "minIterationsPerStep": 50,
              "gravity": [0, -9.81, 0], "damping": "auto", "stiffnessDampingRatio": 0.1,
              "massScaling": 1, "timeStepSafety": 0.5, "contactStiffness": 0.1,
              "inflationTime": 0.2, "settleTime": 0.3 }  // last two: dynamic mode
}
```

Coordinates: the tube axis runs along x, y points up, and cylinders (rollers and
indenter) run along z.

## Validation

`npm test` checks the following:
- the mesh is closed and consistently oriented, its volume is within 2% of analytic, and the net pressure force is zero;
- rigid motion produces no force, and equibiaxial stretch gives the exact St. Venant–Kirchhoff stress;
- compression goes slack and shear-compression wrinkles;
- bending forces restore a dent and sum to zero;
- sealed gas follows the gas laws.

It also runs two simulations:
- **Inflation:** mid-span hoop stress `pR/t` within 3% and axial stress `pR/2t` within 6%.
- **Bending:** force increases with displacement, and the support reaction equals the
  indenter force plus the tube weight.

Results for the default bending test: the tube follows a softening load path,
reaching 144 N at 100 mm of indentation. Inflated-beam theory predicts first
wrinkling at `M = πpR³/2`, which is 79 N here, and collapse at `M = πpR³`, which is
157 N. The simulated initial stiffness is about 3× lower than the beam-theory line
because a narrow indenter also dents and ovalizes the tube locally, which beam
theory ignores.

## Limitations

- Only tube geometry so far. The mesh generator is a general surface of revolution,
  so other inflatable shapes slot in at `src/sim/mesh.js`.
- The membrane is isotropic and linear-elastic in Green strain. Woven fabrics are
  orthotropic and have nonlinear crimp interchange, which is not modeled.
- Wrinkles are captured by the tension-field model, not resolved as geometry.
- The solver is explicit, so very stiff or very finely meshed models take
  proportionally longer. The default model has about 3.8k nodes and runs in about
  40 s in the browser.
- Contour colors are area-averaged at the nodes, so the legend maximum can be slightly
  below the element maximum shown in the HUD.

## Layout

```
src/sim/      physics core (no DOM; shared by browser and CLI)
  config.js     defaults + validation        mesh.js     tube mesher
  simulation.js membrane, gas, contact, solvers   rigid.js  SDF rigid bodies
  results.js    CSV / JSON export
src/ui/       three.js viewer, chart, colormaps, file I/O
src/main.js   app wiring and parameter panel (lil-gui)
cli/run.js    headless runner
configs/      example configs
test/         node:test suites
```
