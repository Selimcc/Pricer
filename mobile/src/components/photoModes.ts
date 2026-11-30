/** Les trois sortes de photos de l'app, et ce qu'on dit à l'utilisateur pour chacune. */
export const PHOTO_MODES = {
  price: {
    title: "Étiquette de prix",
    hint: "Cadre l'étiquette entière : prix, nom du produit, prix au kilo.",
    permission: "La photo prouve le prix affiché. Elle est rattachée à ton relevé et visible par la communauté.",
    maxSide: 1600,
    compress: 0.7,
  },
  receipt: {
    title: "Ticket de caisse",
    hint: "Ticket bien à plat, entier dans l'image et bien éclairé. Pour un long ticket, recule un peu.",
    permission: "La photo du ticket sert à lire les prix. Elle n'est pas publiée : seuls les prix sont partagés.",
    // Plus grand et moins compressé : les petits caractères du ticket doivent rester lisibles
    maxSide: 2200,
    compress: 0.8,
  },
  product: {
    title: "Photo du produit",
    hint: "Face avant de l'emballage, bien droite et lisible.",
    permission: "La photo complète la fiche du produit pour toute la communauté.",
    maxSide: 1200,
    compress: 0.7,
  },
};

export type PhotoMode = keyof typeof PHOTO_MODES;
