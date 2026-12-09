# Softbody Studio

A 3D playground for experimenting with inflatable soft bodies.

## Getting started

Install dependencies with `npm install`, then start the development server with
`npm run dev`. Open the local URL printed by Vite in a WebGL-enabled browser.
Run `npm run build` to create a production build, and `npm run preview` to serve it locally.

Choose a shape and adjust air pressure, material stiffness, and gravity while
the simulation runs. Left-drag the object to pull or squish it, right-drag to
orbit, and scroll to zoom. Reset creates a fresh object with the current shape
and settings; the grid button toggles wireframe.

The simulation approximates an inflatable using a triangular mass-spring shell,
volume-dependent internal pressure, damping, gravity, and ground collisions.
It is intended for interactive exploration rather than engineering calculations.
