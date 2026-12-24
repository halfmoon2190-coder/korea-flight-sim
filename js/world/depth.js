/** 로그 깊이를 화소가 아니라 정점에서 계산: gl_FragDepth를 쓰지 않아야 가려진 화소를 그래픽 칩이 미리 거름.
 *  삼각형 안에서는 직선 보간이라 오차 ≈ (삼각형 길이)² / (8 × 거리) → 작은 물체나 먼 땅에만 쓸 것 */
export function vertexDepth(s) {
  s.vertexShader = s.vertexShader.replace('#include <logdepthbuf_pars_vertex>', 'uniform float logDepthBufFC;').replace('#include <logdepthbuf_vertex>', 'gl_Position.z = (log2(max(1e-6, gl_Position.w + 1.0)) * logDepthBufFC - 1.0) * gl_Position.w;');
  s.fragmentShader = s.fragmentShader.replace('#include <logdepthbuf_pars_fragment>', '').replace('#include <logdepthbuf_fragment>', '');
}
/** 이미 만든 재질의 '정점 깊이' 버전 */
export function farVersion(mat) {
  const m = mat.clone(), key = mat.customProgramCacheKey(), obc = mat.onBeforeCompile;
  m.onBeforeCompile = (s, r) => { obc.call(mat, s, r); vertexDepth(s); }; m.customProgramCacheKey = () => key + 'far'; return m;
}
