import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Inflatable } from './physics.js';
import './style.css';

const viewport = document.querySelector('#viewport');
const scene = new THREE.Scene();
scene.background = new THREE.Color('#e9e9e1');
scene.fog = new THREE.Fog('#e9e9e1', 9, 24);

const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
camera.position.set(4.5, 3.4, 6);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
viewport.prepend(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1, 0);
controls.enableDamping = true;
controls.minDistance = 3;
controls.maxDistance = 12;
controls.maxPolarAngle = Math.PI / 2 - 0.03;
controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.update();

scene.add(new THREE.HemisphereLight('#fff8ed', '#aaa99a', 2.2));
const light = new THREE.DirectionalLight('#fff4e8', 3);
light.position.set(-3, 7, 5);
light.castShadow = true;
light.shadow.mapSize.set(1024, 1024);
light.shadow.camera.left = -5;
light.shadow.camera.right = 5;
light.shadow.camera.top = 5;
light.shadow.camera.bottom = -5;
light.shadow.normalBias = 0.03;
scene.add(light);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(200, 200),
  new THREE.MeshStandardMaterial({ color: '#e5e5dc', roughness: 1 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(16, 32, '#c6c8bc', '#d2d3c8');
grid.position.y = 0.01;
grid.material.transparent = true;
grid.material.opacity = 0.52;
scene.add(grid);

const material = new THREE.MeshPhysicalMaterial({
  color: '#f1a589', roughness: 0.3, metalness: 0, clearcoat: 0.45, clearcoatRoughness: 0.28,
  side: THREE.DoubleSide,
});
let inflatable;
let mesh;
let currentShape = 'orb';
let drag = null;
const settings = { pressure: 1, stiffness: 0.6, gravity: 9.8 };

function reset() {
  drag = null;
  controls.enabled = true;
  if (mesh) {
    scene.remove(mesh);
    mesh.geometry.dispose();
  }
  inflatable = new Inflatable(currentShape);
  mesh = new THREE.Mesh(inflatable.geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
}
reset();

for (const name of Object.keys(settings)) {
  const input = document.querySelector(`#${name}`);
  const output = document.querySelector(`#${name}-value`);
  input.addEventListener('input', () => {
    settings[name] = Number(input.value);
    output.value = settings[name].toFixed(1);
    input.style.setProperty('--progress', `${(input.value - input.min) / (input.max - input.min) * 100}%`);
  });
  input.dispatchEvent(new Event('input'));
}
document.querySelectorAll('[data-shape]').forEach((button) => {
  button.addEventListener('click', () => {
    currentShape = button.dataset.shape;
    document.querySelectorAll('[data-shape]').forEach((option) => {
      const active = option === button;
      option.classList.toggle('active', active);
      option.setAttribute('aria-pressed', String(active));
    });
    reset();
  });
});
document.querySelector('#reset').addEventListener('click', reset);
document.querySelector('#wireframe').addEventListener('click', (event) => {
  material.wireframe = !material.wireframe;
  event.currentTarget.classList.toggle('active', material.wireframe);
  event.currentTarget.setAttribute('aria-pressed', String(material.wireframe));
});

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane();
const intersection = new THREE.Vector3();
function setPointer(event) {
  const bounds = renderer.domElement.getBoundingClientRect();
  pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
}
renderer.domElement.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  setPointer(event);
  const hit = raycaster.intersectObject(mesh)[0];
  if (!hit) return;
  let index = hit.face.a;
  for (const candidate of [hit.face.b, hit.face.c]) {
    if (inflatable.positions[candidate].distanceToSquared(hit.point) < inflatable.positions[index].distanceToSquared(hit.point)) index = candidate;
  }
  dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point);
  drag = { index, target: hit.point.clone() };
  controls.enabled = false;
  renderer.domElement.setPointerCapture(event.pointerId);
  renderer.domElement.classList.add('dragging');
});
renderer.domElement.addEventListener('pointermove', (event) => {
  if (!drag) return;
  setPointer(event);
  if (raycaster.ray.intersectPlane(dragPlane, intersection)) {
    drag.target.copy(intersection);
    drag.target.y = Math.max(0.1, drag.target.y);
  }
});
function endDrag() {
  drag = null;
  controls.enabled = true;
  renderer.domElement.classList.remove('dragging');
}
renderer.domElement.addEventListener('pointerup', endDrag);
renderer.domElement.addEventListener('pointercancel', endDrag);
renderer.domElement.addEventListener('lostpointercapture', endDrag);

function resize() {
  const { clientWidth, clientHeight } = viewport;
  camera.aspect = clientWidth / clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(clientWidth, clientHeight);
}
new ResizeObserver(resize).observe(viewport);
resize();

const timer = new THREE.Timer();
timer.connect(document);
let accumulator = 0;
const timestep = 1 / 120;
function animate() {
  requestAnimationFrame(animate);
  timer.update();
  accumulator += Math.min(timer.getDelta(), 0.05);
  while (accumulator >= timestep) {
    inflatable.step(timestep, settings, drag);
    accumulator -= timestep;
  }
  inflatable.updateGeometry();
  controls.update();
  renderer.render(scene, camera);
}
animate();
