import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

import { isWeb } from "./platform";

/**
 * Photo prête à envoyer : réduite et compressée en JPEG.
 * Une photo de téléphone pèse 3 à 6 Mo ; le serveur en ligne refuse plus de 4,5 Mo,
 * et en magasin, en 4G, une photo légère part en une seconde au lieu de dix.
 */
export async function shrinkPhoto(uri: string, width: number, height: number, maxSide: number, compress: number) {
  try {
    const context = ImageManipulator.manipulate(uri);
    if (Math.max(width, height) > maxSide) {
      context.resize(width >= height ? { width: maxSide } : { height: maxSide });
    }
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress, format: SaveFormat.JPEG });
    return saved.uri;
  } catch {
    return uri; // en cas d'échec, la photo d'origine (le serveur dira si elle est trop lourde)
  }
}

/**
 * Photo gardée pour un envoi ultérieur (relevé fait hors ligne). Dans le navigateur, une
 * adresse blob: disparaît au rechargement de la page : on garde l'image elle-même (data:).
 * Sur téléphone, le fichier reste dans le cache de l'app.
 */
export async function persistablePhoto(uri: string): Promise<string> {
  if (!isWeb || uri.startsWith("data:")) return uri;
  const blob = await (await fetch(uri)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Photo illisible"));
    reader.readAsDataURL(blob);
  });
}
