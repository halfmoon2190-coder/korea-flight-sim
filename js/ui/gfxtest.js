// 그래픽 측정: 화면을 부분별로 꺼 보며 한 장 그리는 시간을 재서 무엇이 무거운지 표로 보여줌 (사용자 PC에서만 알 수 있는 값)
/** render(): 지금 시점을 한 번 그림. cases: [이름, 끄기 함수 → 되돌리기 함수] */
export async function measureGfx(renderer, render, cases, n = 14) {
  const gl = renderer.getContext(), px = new Uint8Array(4), sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const time = async () => {
    for (let i = 0; i < 3; i++) render(); sync(); await new Promise(requestAnimationFrame);
    const a = []; for (let i = 0; i < n; i++) { sync(); const t = performance.now(); render(); sync(); a.push(performance.now() - t); }
    return a.sort((x, y) => x - y)[n >> 1];
  };
  await time(); const all = await time(), i = renderer.info.render, rows = [['전체', all, `${Math.round(i.triangles / 1000)}천 개 · ${i.calls}회`]];
  for (const [name, off] of cases) { const undo = off(); if (!undo) continue; try { rows.push([name, all - await time(), '']); } finally { undo(); } }
  const ext = gl.getExtension('WEBGL_debug_renderer_info'), gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '알 수 없음';
  return { rows, gpu, px: `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}` };
}
