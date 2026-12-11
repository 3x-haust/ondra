import appDarkEn from "./assets/app-dark-en.webp";
import appDarkKo from "./assets/app-dark-ko.webp";
import appLightEn from "./assets/app-light-en.webp";
import appLightKo from "./assets/app-light-ko.webp";
import threeDEn from "./assets/3d-en.webp";
import threeDKo from "./assets/3d-ko.webp";
import boardEn from "./assets/board-en.webp";
import boardKo from "./assets/board-ko.webp";
import browserEn from "./assets/browser-en.webp";
import browserKo from "./assets/browser-ko.webp";
import devicesEn from "./assets/devices-en.webp";
import devicesKo from "./assets/devices-ko.webp";
import memoryEn from "./assets/memory-en.webp";
import memoryKo from "./assets/memory-ko.webp";
import researchEn from "./assets/research-en.webp";
import researchKo from "./assets/research-ko.webp";

export const shots = {
  browser: { ko: browserKo, en: browserEn },
  research: { ko: researchKo, en: researchEn },
  board: { ko: boardKo, en: boardEn },
  "3d": { ko: threeDKo, en: threeDEn },
  devices: { ko: devicesKo, en: devicesEn },
  memory: { ko: memoryKo, en: memoryEn },
};

export type ShotName = keyof typeof shots;

export const app = {
  light: { ko: appLightKo, en: appLightEn },
  dark: { ko: appDarkKo, en: appDarkEn },
};
