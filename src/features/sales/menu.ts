// Public menu facts supplied by SoCane; never customer records or balances.
export const menuSource = "https://socanejuicegh.lovable.app/#menu";
export const menuFlavours = [
  "Plain Kane",
  "Citron",
  "Limone",
  "Gingero",
  "Lemint",
  "Hello Passion",
  "Linger Magic",
  "Zingy Cane",
  "Beetcane",
  "Leminger",
  "Citrus Rise",
  "Mango Muse",
  "Pine Burst",
  "Melon Wave",
];
export const menuSizes = [250, 350, 500, 1000, 2000, 4500];
export const menuPrices = ["20", "25", "35", "60", "120", "240"];
export const passionPrices = ["25", "30", "40", "70", "140", "250"];
export const sizeLabel = (ml: number) =>
  ml >= 1000 ? `${ml / 1000} litre${ml === 1000 ? "" : "s"}` : `${ml} ml`;
