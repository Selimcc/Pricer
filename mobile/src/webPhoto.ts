/**
 * Photo choisie ou prise dans le navigateur, réduite et recompressée en JPEG avant l'envoi.
 *
 * Le navigateur décode la photo lui-même, dans le bon sens (orientation EXIF). On la réduit
 * par moitiés successives, puis à la taille finale : l'image reste nette (texte d'une étiquette,
 * d'un ticket) et on ne crée jamais de toile géante. Safari refuse les toiles de plus de
 * 16,7 mégapixels, alors qu'un iPhone récent photographie en 24.
 *
 * Réécrire l'image efface aussi ses métadonnées, position GPS comprise.
 */
export async function downscalePhoto(file: Blob, maxSide: number, quality: number): Promise<string> {
  const source = URL.createObjectURL(file);
  try {
    const image = await loadImage(source);
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight) throw new Error("Photo vide");

    const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));

    let current: CanvasImageSource = image;
    let w = naturalWidth;
    let h = naturalHeight;
    while (w / 2 >= width && h / 2 >= height) {
      w = Math.round(w / 2);
      h = Math.round(h / 2);
      current = draw(current, w, h);
    }
    const blob = await toBlob(draw(current, width, height), quality);
    return URL.createObjectURL(blob);
  } finally {
    URL.revokeObjectURL(source);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Photo illisible"));
    image.src = url;
  });
}

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Pas assez de mémoire pour préparer la photo");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob && blob.size > 0 ? resolve(blob) : reject(new Error("Photo impossible à enregistrer"))),
      "image/jpeg",
      quality,
    );
  });
}
