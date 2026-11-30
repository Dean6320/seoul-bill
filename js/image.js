export function calcFitSize(width, height, maxEdge) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const limit = Math.max(1, Number(maxEdge) || 1200);
  const maxSide = Math.max(w, h);
  if (maxSide <= limit) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  const scale = limit / maxSide;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

function loadImageFromBlob(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function renderCanvasToJpegBlob(source, width, height, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片压缩失败'));
      },
      'image/jpeg',
      quality
    );
  });
}

function renderCanvasToDataUrl(source, width, height, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressReceiptImage(
  file,
  { maxEdge = 1200, quality = 0.82, thumbEdge = 240 } = {}
) {
  let source;
  let closeBitmap = false;
  if (typeof globalThis.createImageBitmap === 'function') {
    try {
      source = await globalThis.createImageBitmap(file);
      closeBitmap = true;
    } catch {
      source = await loadImageFromBlob(file);
    }
  } else {
    source = await loadImageFromBlob(file);
  }

  try {
    const origW = source.width || source.naturalWidth || 1;
    const origH = source.height || source.naturalHeight || 1;
    const mainSize = calcFitSize(origW, origH, maxEdge);
    const thumbSize = calcFitSize(origW, origH, thumbEdge);

    const blob = await renderCanvasToJpegBlob(source, mainSize.width, mainSize.height, quality);
    const thumbDataUrl = renderCanvasToDataUrl(source, thumbSize.width, thumbSize.height, 0.72);

    return {
      blob,
      thumbDataUrl,
      width: mainSize.width,
      height: mainSize.height,
    };
  } finally {
    if (closeBitmap && typeof source?.close === 'function') {
      source.close();
    }
  }
}
