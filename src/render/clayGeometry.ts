// Display geometry for one block of the clay's surface, from the mesh the sculpt engine built
// (geometry/clayChunks.ts). Display only: exports are rebuilt from the clay in src/geometry.

import * as THREE from 'three';
import type { ChunkMesh } from '../geometry';

export function chunkGeometry(m: ChunkMesh): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  // the material multiplies by vertex colors: white, except the overhang tint
  geo.setAttribute('color', new THREE.BufferAttribute(m.colors ?? new Float32Array(m.positions.length).fill(1), 3));
  const count = m.positions.length / 3;
  geo.setIndex(new THREE.BufferAttribute(count <= 65535 ? Uint16Array.from(m.indices) : m.indices, 1));
  geo.computeBoundingSphere();
  return geo;
}
