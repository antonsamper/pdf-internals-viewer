/** Decodes and scales an image away from the page, which WebKit would otherwise freeze for as long as a large one takes. */
self.addEventListener('message', async ({ data }: MessageEvent<{ blob: Blob; height: number; width: number }>) => {
  try {
    // Firefox tells the type from the blob's first part, and a JPEG's can be too short for that, so the parts are joined.
    const file = new Blob([await data.blob.arrayBuffer()], { type: data.blob.type });
    const bitmap = await createImageBitmap(file, { resizeHeight: data.height, resizeQuality: 'high', resizeWidth: data.width });

    self.postMessage(bitmap, { transfer: [bitmap] });
  } catch {
    self.postMessage(undefined);
  }
});
