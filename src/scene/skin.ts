import * as THREE from 'three';
import type { HandAsset } from './handAsset';

export interface SkinTone {
  skin: string;
  palm: string;
  blush: string;
  nail: string;
}

/** Light to deep. Palms stay lighter than the back of the hand, as they do in life. */
export const SKIN_TONES: SkinTone[] = [
  { skin: '#e3b096', palm: '#eec0a8', blush: '#c25a45', nail: '#e6ab9b' },
  { skin: '#cf9670', palm: '#e2b08f', blush: '#ab4a30', nail: '#dda48c' },
  { skin: '#b07a52', palm: '#d6a07a', blush: '#8f3b22', nail: '#cf9478' },
  { skin: '#7f4e31', palm: '#b98362', blush: '#612313', nail: '#b47f68' },
  { skin: '#4d2f1f', palm: '#93654c', blush: '#3a150c', nail: '#90634f' },
];

export interface SkinUniforms {
  uSkin: { value: THREE.Color };
  uPalm: { value: THREE.Color };
  uBlush: { value: THREE.Color };
  uNail: { value: THREE.Color };
}

export const makeSkinUniforms = (tone: number): SkinUniforms => {
  const u = {
    uSkin: { value: new THREE.Color() },
    uPalm: { value: new THREE.Color() },
    uBlush: { value: new THREE.Color() },
    uNail: { value: new THREE.Color() },
  };
  applyTone(u, tone);
  return u;
};

export function applyTone(u: SkinUniforms, tone: number) {
  const t = SKIN_TONES[tone] ?? SKIN_TONES[1];
  u.uSkin.value.set(t.skin);
  u.uPalm.value.set(t.palm);
  u.uBlush.value.set(t.blush);
  u.uNail.value.set(t.nail);
}

export interface HandUniforms {
  /** Curl of [palm, thumb, index, middle, ring, pinky]; darkens the folds of a fist. */
  uCurl: { value: number[] };
  uGlow: { value: THREE.Color };
  /** 0 alive, 1 knocked out. */
  uOut: { value: number };
}

export const makeHandUniforms = (): HandUniforms => ({
  uCurl: { value: [0, 0, 0, 0, 0, 0] },
  uGlow: { value: new THREE.Color(0, 0, 0) },
  uOut: { value: 0 },
});

const LIGHTS = THREE.ShaderChunk.lights_physical_pars_fragment
  // Light bleeds past the shadow line on skin, and it bleeds red first.
  .replace(
    'vec3 irradiance = dotNL * directLight.color;',
    /* glsl */ `vec3 irradiance = dotNL * directLight.color;
	vec3 sssWrap = vec3( 0.38, 0.15, 0.09 ) * ( 1.0 - vSkinOnly );
	vec3 sssLight = clamp( ( vec3( dot( geometryNormal, directLight.direction ) ) + sssWrap ) / ( ( 1.0 + sssWrap ) * ( 1.0 + sssWrap ) ), 0.0, 1.0 );
	vec3 sssIrradiance = sssLight * directLight.color;`,
  )
  .replace('reflectedLight.directDiffuse += irradiance *', 'reflectedLight.directDiffuse += sssIrradiance *');

export function makeSkinMaterial(asset: HandAsset, skin: SkinUniforms, hand: HandUniforms) {
  const m = new THREE.MeshStandardMaterial({ map: asset.masks, normalMap: asset.normal, roughness: 0.56, metalness: 0, envMapIntensity: 0.9 });
  m.normalScale.set(1.15, 1.15);
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, skin, hand);
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        attribute vec2 aHand;
        uniform float uCurl[6];
        varying float vPalm;
        varying float vFold;`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vPalm = aHand.y;
        vFold = uCurl[ int( aHand.x + 0.5 ) ] * smoothstep( 0.05, 0.75, aHand.y );`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform vec3 uSkin, uPalm, uBlush, uNail, uGlow;
        uniform float uOut;
        varying float vPalm;
        varying float vFold;
        float vSkinOnly = 0.0;
        float gRough = 0.0;`,
      )
      .replace('#include <lights_physical_pars_fragment>', LIGHTS)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec3 hm = texture2D( map, vMapUv ).rgb; // pigment, blood, nail
        float nailM = smoothstep( 0.18, 0.5, hm.b );
        float nailW = smoothstep( 0.66, 0.98, hm.b );
        vec3 skinC = mix( uSkin, uPalm, vPalm );
        skinC = mix( skinC, uBlush, clamp( hm.g * 0.62 - 0.04, 0.0, 1.0 ) );
        skinC *= clamp( 1.0 + ( hm.r - 0.49 ) * 1.75, 0.3, 1.4 );
        vec3 nailC = mix( uNail, vec3( 0.80, 0.70, 0.62 ), nailW * 0.7 ) * clamp( 1.0 + ( hm.r - 0.5 ) * 1.6, 0.3, 1.2 );
        diffuseColor.rgb = mix( skinC, nailC, nailM );
        float grey = dot( diffuseColor.rgb, vec3( 0.3, 0.55, 0.15 ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( grey ) * vec3( 0.52, 0.5, 0.62 ), uOut * 0.72 );
        diffuseColor.rgb *= 1.0 - 0.45 * vFold;
        vSkinOnly = nailM;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        roughnessFactor = mix( roughnessFactor + ( 0.5 - hm.r ) * 0.4 + uOut * 0.12, 0.24, nailM );`,
      )
      .replace(
        '#include <aomap_fragment>',
        /* glsl */ `#include <aomap_fragment>
        float fold = 1.0 - 0.86 * vFold;
        reflectedLight.indirectDiffuse *= fold;
        reflectedLight.indirectSpecular *= fold * fold;
        reflectedLight.directSpecular *= fold;
        reflectedLight.directDiffuse *= mix( 1.0, fold, 0.45 );
        float edge = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 2.6 );
        totalEmissiveRadiance += uGlow * ( edge + 0.035 );`,
      );
  };
  return m;
}

/** Inflated back-faces around the hand: the glowing outline on anything you can pick. */
export function makeOutlineMaterial(color: { value: THREE.Color }, width: { value: number }) {
  const m = new THREE.MeshBasicMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false });
  m.onBeforeCompile = (s) => {
    s.uniforms.uLine = color;
    s.uniforms.uWidth = width;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWidth;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize( objectNormal ) * uWidth;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uLine;')
      .replace('#include <opaque_fragment>', 'outgoingLight = uLine;\n#include <opaque_fragment>');
  };
  return m;
}
