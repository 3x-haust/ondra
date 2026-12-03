import { lang } from "../../i18n";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS_KO = ["월", "화", "수", "목", "금", "토", "일"];
const DAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const monthWord = (m: number) => (lang() === "en" ? MONTHS[(m - 1 + 12) % 12] : `${m}월`);
export const yearWord = (y: number) => (lang() === "en" ? `${y}` : `${y}년`);
export const dayWord = (dow: number) => (lang() === "en" ? DAYS_EN : DAYS_KO)[dow];
export const yearMonth = (y: number, m: number) => (lang() === "en" ? `${MONTHS[(m - 1 + 12) % 12]} ${y}` : `${y}.${m}`);
