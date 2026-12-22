import * as THREE from 'three';

/** Objects lying flat on the table live on this layer so they are not mirrored in it. */
export const TABLE_LAYER = 1;

/**
 * Planar reflection for the table top (the plane y = 0). Renders the scene from below
 * the table into a mipmapped target that the wood shader samples with a satin blur.
 */
export class TableMirror {
  readonly target: THREE.WebGLRenderTarget;
  readonly matrix = new THREE.Matrix4();
  readonly strength = { value: 1 };
  enabled = true;
  private readonly eye = new THREE.PerspectiveCamera();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly pos = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly rot = new THREE.Matrix4();

  constructor() {
    this.target = new THREE.WebGLRenderTarget(512, 512, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
  }

  setSize(w: number, h: number) {
    this.target.setSize(Math.max(64, Math.round(w)), Math.max(64, Math.round(h)));
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.strength.value = this.enabled ? 1 : 0;
    if (!this.enabled) return;
    const { eye, pos, aim, rot } = this;
    pos.setFromMatrixPosition(camera.matrixWorld);
    if (pos.y <= 0) return;
    rot.extractRotation(camera.matrixWorld);
    aim.set(0, 0, -1).applyMatrix4(rot).add(pos);
    eye.position.set(pos.x, -pos.y, pos.z);
    eye.up.set(0, 1, 0).applyMatrix4(rot);
    eye.up.y *= -1;
    eye.lookAt(aim.x, -aim.y, aim.z);
    eye.updateMatrixWorld();
    const p = eye.projectionMatrix.copy(camera.projectionMatrix);
    p.elements[8] *= -1; // the mirrored view flips left and right, so an off-centre frustum must flip too

    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(p).multiply(eye.matrixWorldInverse);

    // clip everything below the table (Lengyel's oblique near plane)
    this.plane.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(eye.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const e = p.elements;
    this.q.set((Math.sign(this.clip.x) + e[8]) / e[0], (Math.sign(this.clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    e[2] = this.clip.x;
    e[6] = this.clip.y;
    e[10] = this.clip.z + 1;
    e[14] = this.clip.w;

    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, eye);
    renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = auto;
  }

  dispose() {
    this.target.dispose();
  }
}
