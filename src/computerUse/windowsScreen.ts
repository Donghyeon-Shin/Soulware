import koffi from 'koffi';
import type { Rectangle } from 'electron';

export function createScreenReader() {
  const user = koffi.load('user32.dll');
  const gdi = koffi.load('gdi32.dll');
  const getDC = user.func('uintptr_t __stdcall GetDC(uintptr_t)');
  const releaseDC = user.func('int __stdcall ReleaseDC(uintptr_t, uintptr_t)');
  const createDC = gdi.func('uintptr_t __stdcall CreateCompatibleDC(uintptr_t)');
  const deleteDC = gdi.func('int __stdcall DeleteDC(uintptr_t)');
  const createBitmap = gdi.func('uintptr_t __stdcall CreateCompatibleBitmap(uintptr_t, int, int)');
  const select = gdi.func('uintptr_t __stdcall SelectObject(uintptr_t, uintptr_t)');
  const remove = gdi.func('int __stdcall DeleteObject(uintptr_t)');
  const copy = gdi.func(
    'int __stdcall BitBlt(uintptr_t, int, int, int, int, uintptr_t, int, int, uint32_t)',
  );
  const read = gdi.func(
    'int __stdcall GetDIBits(uintptr_t, uintptr_t, uint32_t, uint32_t, void *, void *, uint32_t)',
  );

  // 입력 후에는 다른 창이 포커스를 가짐. 원래 모니터 영역만 한 번 복사
  return function readScreen({ x, y, width, height }: Rectangle) {
    const desktop = getDC(0);
    if (!desktop) return;
    let memory = 0;
    let bitmap = 0;
    try {
      memory = createDC(desktop);
      bitmap = createBitmap(desktop, width, height);
      if (!memory || !bitmap) return;
      const previous = select(memory, bitmap);
      if (!previous) return;
      // SRCCOPY | CAPTUREBLT로 반투명 창도 포함
      const copied = copy(memory, 0, 0, width, height, desktop, x, y, 0x40cc0020);
      select(memory, previous);
      if (!copied) return;

      // BITMAPINFOHEADER의 음수 높이는 맨 위 행부터 읽도록
      const header = new Int32Array([40, width, -height, (32 << 16) | 1, 0, 0, 0, 0, 0, 0]);
      const rgba = new Uint8Array(width * height * 4);
      if (read(memory, bitmap, 0, height, rgba, header, 0) !== height) return;
      // Windows BGRX → Canvas RGBA
      for (let i = 0; i < rgba.length; i += 4) {
        const blue = rgba[i];
        rgba[i] = rgba[i + 2];
        rgba[i + 2] = blue;
        rgba[i + 3] = 255;
      }
      return rgba.buffer;
    } finally {
      if (memory) deleteDC(memory);
      if (bitmap) remove(bitmap);
      releaseDC(0, desktop);
    }
  };
}
