/** Decodes and scales an image away from the page, which WebKit would otherwise freeze for as long as a large one takes. */
self.addEventListener('message', async ({ data }: MessageEvent<{ blob: Blob; height: number; width: number }>) => {
  try {
    const bitmap = await createImageBitmap(data.blob, { resizeHeight: data.height, resizeQuality: 'high', resizeWidth: data.width });

    self.postMessage(bitmap, { transfer: [bitmap] });
  } catch {
    self.postMessage(undefined);
  }
});
